import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { applySupplementFeedback } from "../src/explain/supplement.ts";
import { parseExplainFeedback } from "../src/explain/feedback.ts";
import { buildExplainHistoryMessages } from "../src/explain/explainHistory.ts";
import { canonicalSession, validateConversation } from "../shared/conversationCloud.ts";
import { validatedComparisons } from "../src/explain/comparison.ts";
import { toCloudRecord } from "../src/cloudStudySync.ts";
import { wrapDurableStudyFetch, persistFixtureExplainHistory } from "./support-durable-study.ts";
import { clearReplyRecoveries } from "../src/ai/replyRecoveryStorage.ts";

const vite = await createServer({ cacheDir: "node_modules/.vite-paper-explain", server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: useExplain } = await vite.ssrLoadModule("/src/explain/useExplainSession.ts");
const { annotatedSegments } = await vite.ssrLoadModule("/src/explain/ExplainAnnotationPanel.tsx");
test.after(() => vite.close());
const original = "我先配方，加了4，最小值是1。";
const initialFeedback = JSON.stringify({ verdict: "需要再减回4", correct: ["先配方"], missed: ["没有减回4"], next: "再试一次", takeaway: "配方时加上的数还要减回去", score: { earned: 2, total: 4 }, annotations: [
  { quote: "先配方", start: 1, end: 4, comment: "先配方是对的", kind: "strength" },
  { quote: "加了4", start: 5, end: 8, comment: "还要减回4", kind: "correction" },
] });

async function harness() {
  await clearReplyRecoveries("paper-explain-owner");
  let api: any; const saved: any[] = []; let failSave = false;
  const Probe = () => { api = useExplain({ historyOwnerId: "paper-explain-owner", accessToken: "test", subject: "math", refreshSession: async () => ({ access_token: "test" }), clearSession() {}, authSessionMessage: "expired", applyUsageResult() {},
    canPersistHistory: () => true, persistExplainHistory: async (payload: any) => {
      saved.push(JSON.parse(JSON.stringify(payload)));
      // Admission must first persist the pending revision; fail only its final save.
      if (failSave && payload.generationStatus !== "incomplete") return false;
      return persistFixtureExplainHistory("paper-explain-owner", payload);
    }, makeSessionId: () => "explain-session-paper", confirmStop: (run: () => void) => run(), maxImagesThisTurn: 4 }); return React.createElement("div", null, api.feedback); };
  const view = await mount(() => React.createElement(Probe));
  await act(async () => { api.setProblem("求最小值"); api.setText(original); });
  return { get api() { return api; }, saved, view, failSave: (value: boolean) => { failSave = value; } };
}
function records(payload: any) {
  return buildExplainHistoryMessages({ question: payload.question, explanation: payload.explanation, feedback: payload.feedback, baseMessageIds: payload.session.baseMessageIds, revisionId: payload.revisionId, revisions: payload.revisions, generationStatus: payload.generationStatus, followUps: payload.followUps });
}

test("supplement preserves original, patches identity in place, retries save without AI and restores interrupted work", async () => {
  const previousFetch = globalThis.fetch; let response = initialFeedback; const requests: any[] = [];
  globalThis.fetch = wrapDurableStudyFetch(async (_url, init) => { requests.push(JSON.parse(String(init?.body))); return Response.json({ text: response }); });
  const h = await harness();
  try {
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(h.api.annotations.length, 2);
    const identities = h.api.annotations.map((item: any) => item.annotationId);
    await act(async () => { await h.api.beginRevision(); });
    assert.equal(h.api.text, original); assert.equal(h.api.feedback, initialFeedback); assert.equal(h.api.supplement, ""); assert.equal(h.api.supplementing, true);
    assert.deepEqual(h.api.annotations.map((item: any) => item.annotationId), identities);
    await act(async () => h.api.setSupplement("加4后要减4，值不变"));
    response = JSON.stringify({ updates: [{ annotationId: identities[1], resolved: true, comment: "现在补上了减4" }] });
    h.failSave(true);
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(h.api.revisionHistory.length, 2); assert.equal(h.api.annotations[1].kind, "strength"); assert.equal(h.api.retryable, true);
    assert.deepEqual(h.api.annotations.map((item: any) => item.annotationId), identities);
    assert.equal(h.api.revisionHistory[0].annotations[1].kind, "correction");
    h.failSave(false);
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(requests.length, 2); assert.equal(h.api.supplementing, false);
    const saved = h.saved.at(-1); const messages = records(saved);
    validateConversation({ schemaVersion: 1, imageMode: "text", assets: [], session: canonicalSession({ ...saved.session, explanation: original, messages, revisions: saved.revisions }) });
    assert.match(JSON.stringify(requests[1]), /加4后要减4/); assert.match(JSON.stringify(requests[1]), /我先配方/);
    await act(async () => { await h.api.beginRevision(); h.api.setSupplement("继续补充这一步的理由"); });
    response = '{"updates":[{"annotationId":"foreign","resolved":true,"comment":"wrong"}]}';
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(h.api.revisionHistory.at(-1).status, "incomplete");
    const interrupted = h.saved.at(-1);
    await act(async () => { await h.api.resume({ ...interrupted.session, explanation: original, feedbackRaw: interrupted.rawFeedback, revisions: interrupted.revisions }, records(interrupted)); });
    assert.equal(h.api.supplementing, true); assert.equal(h.api.supplement, "继续补充这一步的理由"); assert.ok(h.api.feedback); assert.equal(h.api.messages.length, 0);
    response = '{"updates":[]}';
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(h.api.revisionHistory.length, 3); assert.equal(h.api.revisionHistory.at(-1).status, undefined);
    assert.equal(h.api.supplementing, false);
    await act(async () => h.api.setProblem("改题")); assert.equal(h.api.problemChanged, true);
    await act(async () => h.api.setProblem("求最小值")); assert.equal(h.api.problemChanged, false);
  } finally { h.view.unmount(); globalThis.fetch = previousFetch; }
});

test("unbound annotation changes and unsupported comparisons never acquire evidence", () => {
  const annotation: any = { annotationId: "a", kind: "correction", quote: "加4", start: 0, end: 2, comment: "减回" };
  assert.throws(() => applySupplementFeedback('{"updates":[{"annotationId":"x","resolved":true,"comment":"yes"}]}', initialFeedback, [annotation]));
  const nodes: any[] = [{ id: "old", state: "stuck" }];
  const candidate = { previousNodeId: "old", currentQuote: "加4", currentStart: 0, currentEnd: 2, point: "配方" };
  assert.equal(validatedComparisons([candidate], nodes, [annotation])[0].improved, false);
  assert.equal(validatedComparisons([candidate], nodes, [{ ...annotation, kind: "strength" }])[0].improved, true);
  // 批注可能已按引文重新定位，所以引文唯一时范围偏了也认；引文对不上任何批注才不认。
  assert.equal(validatedComparisons([{ ...candidate, currentEnd: 3 }], nodes, [annotation]).length, 1);
  assert.deepEqual(validatedComparisons([{ ...candidate, currentQuote: "减4" }], nodes, [annotation]), []);
  assert.deepEqual(validatedComparisons([{ ...candidate, currentEnd: 3 }], nodes, [annotation, { ...annotation, annotationId: "b", start: 5, end: 7 }]), []);
  assert.deepEqual(validatedComparisons([candidate], [{ ...nodes[0], state: "got_it" }], [annotation]), []);
  assert.equal(parseExplainFeedback('{"verdict":"ok","next":"不能拿我顶替"}').takeaway, undefined);
  assert.equal(parseExplainFeedback(JSON.stringify({ verdict: "ok", takeaway: "字".repeat(31) })).takeaway, undefined);
  const cloud = toCloudRecord("mistake", { id: "e", problem: "题目", takeaway: "方法", explainProcess: { original: "private full process" } });
  assert.equal(cloud?.payload.takeaway, "方法"); assert.equal(cloud?.payload.explainProcess, undefined);
});

test("annotation offsets stay exact while formula atoms render whole", () => {
  const source = "配方 $x^2-4x=(x-2)^2-4$ 后";
  const start = source.indexOf("4x");
  const segments = annotatedSegments(source, [{ start, end: start + 2 }]);
  assert.equal(segments.map((item: any) => source.slice(item.start, item.end)).join(""), source);
  assert.equal(segments.filter((item: any) => item.annotations.length)[0].start, source.indexOf("$"));
});

test("failed supplement can be retried in place or edited without replacing the original session", async () => {
  const previousFetch = globalThis.fetch; let response = initialFeedback; const requests: any[] = [];
  globalThis.fetch = wrapDurableStudyFetch(async (_url, init) => { requests.push(JSON.parse(String(init?.body))); return Response.json({ text: response }); });
  const h = await harness();
  try {
    await act(async () => { await h.api.checkExplain(); });
    const sessionId = h.api.sessionId;
    await act(async () => { await h.api.beginRevision(); });
    await act(async () => h.api.setSupplement("第一次补充"));
    response = "{bad json}";
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(h.api.retryable, true); assert.equal(h.api.text, original);
    response = '{"updates":[]}';
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(requests.length, 3); assert.equal(h.api.sessionId, sessionId); assert.equal(h.api.supplementing, false);
    await act(async () => { await h.api.beginRevision(); });
    await act(async () => h.api.setSupplement("第二次补充"));
    response = "{bad json}";
    await act(async () => { await h.api.checkExplain(); });
    await act(async () => h.api.setSupplement("编辑后的补充只解释等式不变"));
    response = '{"updates":[]}';
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(h.api.sessionId, sessionId); assert.equal(h.api.revisionHistory[0].text, original);
    assert.equal(h.api.revisionHistory.at(-1).supplement, "编辑后的补充只解释等式不变");
    assert.match(JSON.stringify(requests.at(-1)), /编辑后的补充只解释等式不变/);
  } finally { h.view.unmount(); globalThis.fetch = previousFetch; }
});

test("a new supplement revision re-enables book saving even when feedback is unchanged", async () => {
  const { default: Page } = await vite.ssrLoadModule("/src/explain/ExplainPage.tsx");
  let revisions: any[] = []; let cleared = 0; let saves = 0;
  const noop = () => {};
  const props = { SUBJECTS: { math: { label: "数学" } }, subject: "math", entitlement: {}, handleTabChange: noop, explainProblem: "题目", setExplainProblem: noop,
    explainImages: [], setExplainImages: noop, handleExplainImageSelect: noop, maxImagesThisTurn: 4, explainText: original, setExplainText: noop, explainFeedback: initialFeedback,
    explainFollowUpInput: "", setExplainFollowUpInput: noop, handleExplainFollowUp: noop, handleCheckExplain: noop, onStopExplain: noop, onToggleExplainSessionCompleted: noop,
    UsageBlockedNotice: () => null, VoiceInputButton: () => null, MathText: ({ text }: { text: string }) => text,
    saveExplainToBook: async () => { saves += 1; return "entry"; }, onNewExplainQuestion: async () => { cleared += 1; } };
  const view = await mount(() => React.createElement(Page, { ...props, explainRevisionHistory: revisions }));
  try {
    await view.click(".paper-explain-save");
    assert.equal((view.find(".paper-explain-save") as HTMLButtonElement).disabled, true);
    revisions = [{ id: "revision-new", text: original, feedback: initialFeedback, supplement: "还要保持等式相等", annotations: [] }];
    await view.rerender();
    assert.equal((view.find(".paper-explain-save") as HTMLButtonElement).disabled, false);
    await view.click(".paper-explain-actions .msc-btn-ghost");
    assert.match(view.find(".paper-explain-confirm").textContent || "", /要先存进书本吗/); assert.equal(cleared, 0); assert.equal(saves, 1);
  } finally { view.unmount(); }
});
