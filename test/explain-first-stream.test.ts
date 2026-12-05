import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { projectExplainStream } from "../src/explain/streamingFeedback.ts";
import { visibleStudyAnswer } from "../shared/studyAnswerText.ts";
import { parseExplainFeedback } from "../src/explain/feedback.ts";
import { buildExplainHistoryMessages } from "../src/explain/explainHistory.ts";
import { projectDiagramMessage } from "../shared/diagramMessage.ts";
import { wrapDurableStudyFetch, persistFixtureExplainHistory } from "./support-durable-study.ts";
import { listReplyRecoveries } from "../src/ai/replyRecoveryStorage.ts";
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: useExplain } = await vite.ssrLoadModule("/src/explain/useExplainSession.ts");
test.after(() => vite.close());
const raw = '{"verdict":"先区分速度和加速度。","correct":["能列出已知量"],"missed":["需要说明方向"],"next":"画出受力图。","score":{"earned":2,"total":4},"annotations":[]}\n标题：内部历史标题';
const image = { mediaType: "image/png", base64: "AQID", dataUrl: "data:image/png;base64,AQID" };

test("E10 incremental JSON projection exposes only readable values across every split", () => {
  for (let i = 1; i <= raw.length; i++) {
    const preview = projectExplainStream(raw.slice(0, i));
    assert.doesNotMatch(preview, /verdict|correct|missed|next|score|annotations|标题|内部历史|[{}]/);
  }
  assert.equal(projectExplainStream('{"verdict":"先区分'), "先区分");
  assert.equal(projectExplainStream('{"verdict":"\\u4f60\\u597'), "你");
  assert.equal(projectExplainStream('{"verdict":"a\\"b\\\\c"'), 'a"b\\c');
  assert.equal(projectExplainStream('```json\n{"verdict":"结论","annotations":[{"comment":"秘密","start":9}]}\n```\n标题：不能显示'), "结论");
  assert.equal(projectExplainStream('标题：内部标题\n普通反馈\n<node-evaluation>秘密</node-evaluation>'), "普通反馈");
  assert.equal(projectExplainStream('```js'), "");
});

let harnessCount = 0;
async function harness(save?: (p: any) => Promise<boolean>, ownerId = `first-stream-owner-${++harnessCount}`, seed = true) {
  let api: any; const saved: any[] = [];
  const Probe = () => {
    api = useExplain({ historyOwnerId: ownerId, accessToken: "test-token", subject: "physics", refreshSession: async () => ({ access_token: "test-token" }), clearSession() {},
      authSessionMessage: "expired", applyUsageResult() {}, canPersistHistory: () => true,
      persistExplainHistory: async (p: any) => {
        saved.push(JSON.parse(JSON.stringify(p)));
        const admission = p.generationStatus === "incomplete" && !p.feedback && !p.rawFeedback;
        if (!admission && save && !await save(p)) return false;
        return persistFixtureExplainHistory(ownerId, p);
      }, makeSessionId: () => "local-session",
      confirmStop: (run: () => void) => run(), maxImagesThisTurn: 4 });
    return React.createElement("div", null, api.checkPreview?.text || api.feedback);
  };
  const view = await mount(() => React.createElement(Probe));
  if (seed) await act(async () => { api.setProblem("原题"); api.setText("我的推导"); });
  return { get api() { return api; }, view, saved, ownerId };
}
async function waitFor(testCondition: () => boolean) {
  for (let i = 0; i < 750 && !testCondition(); i++) await act(async () => { await new Promise(r => setTimeout(r, 4)); });
  assert.ok(testCondition(), "observable condition within 3s");
}
function mockServer(images = false) {
  const original = globalThis.fetch;
  const requests: any[] = []; let channel: ReadableStreamDefaultController<Uint8Array> | undefined;
  let jobId = "";
  const transport = wrapDurableStudyFetch(async (url, init = {}) => {
    assert.equal(String(url), "/api/ask-claude");
    const data = JSON.parse(String(init.body)); requests.push(data);
    assert.equal(data.stream, true); jobId = data.jobId;
    return new Response(new ReadableStream<Uint8Array>({ start(c) {
      channel = c; c.enqueue(new TextEncoder().encode(encodeSseEvent("start", { requestId: jobId || "direct" })));
    } }), { headers: { "Content-Type": "text/event-stream" } });
  });
  globalThis.fetch = transport;
  const emit = (event: string, data: unknown) => channel!.enqueue(new TextEncoder().encode(encodeSseEvent(event, data)));
  return { requests, ready: () => !!channel, restore: () => { globalThis.fetch = original; },
    delta: (text: string) => emit("delta", { text }),
    finish: () => { emit("done", { finishReason: "stop", result: { text: raw } }); channel!.close(); },
    disconnect: () => { for (const job of transport.jobs.values()) { for (const observer of job.observers) observer.close(); job.observers.clear(); } },
    transport,
  };
}

test("E10 direct first check visibly streams before done, hides title, preserves final JSON/title", async () => {
  const server = mockServer(); const h = await harness(); let running!: Promise<void>;
  try {
    await act(async () => { running = h.api.checkExplain(); }); await waitFor(server.ready);
    server.delta(raw.slice(0, 20)); await waitFor(() => !!h.api.checkPreview?.text);
    assert.equal(h.api.feedback, ""); assert.equal(h.saved.length, 1); assert.equal(h.saved[0].generationStatus, "incomplete"); assert.ok(h.api.busy);
    const initial = h.api.checkPreview.text;
    server.delta(raw.slice(20)); await waitFor(() => h.api.checkPreview.text.length > initial.length);
    assert.doesNotMatch(h.view.html(), /内部历史标题|verdict|annotations/);
    await act(async () => { server.finish(); await running; });
    assert.equal(h.api.checkPreview, null); assert.equal(h.api.busy, false);
    assert.equal(h.saved.at(-1).session.title, "内部历史标题");
    assert.deepEqual(parseExplainFeedback(h.api.feedback).score, { earned: 2, total: 4 });
    assert.equal(h.saved.at(-1).rawFeedback, raw.split("\n标题")[0]);
  } finally { server.restore(); h.view.unmount(); }
});

test("E10 explicit image Stop retains its checkpoint and permanently rejects the late completed task", async () => {
  const server = mockServer(true); const h = await harness(); let running!: Promise<void>;
  try {
    await act(async () => { await h.api.prepareContext({ problemText: "原题", studentExplanation: "我的推导", images: [image],
      historyReference: "恢复历史后不再带入的辅助上下文", source: "history", target: { type: "manual" } }, "context-original"); });
    await act(async () => { running = h.api.checkExplain(); }); await waitFor(server.ready);
    server.delta(visibleStudyAnswer(raw).slice(0, 25)); await waitFor(() => !!h.api.checkPreview?.text);
    const partial = h.api.checkPreview.text;
    await act(async () => { h.api.stop(); await running; });
    assert.equal(h.api.checkPreview.incomplete, true); assert.equal(h.api.checkPreview.text, partial);
    assert.equal(h.api.feedback, ""); assert.equal(h.api.errorRefunded, false);
    const saved = h.saved.at(-1); assert.equal(saved.generationStatus, "incomplete");
    const records = buildExplainHistoryMessages({ question: saved.question, explanation: saved.explanation, feedback: saved.feedback,
      images: saved.images, baseMessageIds: saved.session.baseMessageIds, generationStatus: saved.generationStatus });
    assert.equal(records[1].generationStatus, "incomplete");
    // A page/history restore must retain the canonical first-turn identity too.
    await act(async () => { await h.api.resume({ ...saved.session, explanation: saved.explanation, feedbackRaw: saved.rawFeedback },
      [{ ...records[0], imageObjects: [image] }, records[1]]); });
    await act(async () => { server.delta(visibleStudyAnswer(raw).slice(25)); server.finish(); });
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(server.requests.length, 1, "Stop cannot become a paid retry or accept the same late result");
    assert.equal(h.api.feedback, "");
    assert.equal(h.api.retryable, false);
    assert.equal((await listReplyRecoveries(h.ownerId))[0].state, "stopped");
  } finally { server.restore(); h.view.unmount(); }
});

test("E10 image observer disconnect reconnects to its original durable task", async () => {
  const server = mockServer(true); const h = await harness(); let running!: Promise<void>;
  try {
    await act(async () => { h.api.setImages([image]); });
    await act(async () => { running = h.api.checkExplain(); });
    await waitFor(server.ready);
    server.delta(visibleStudyAnswer(raw).slice(0, 25)); await waitFor(() => !!h.api.checkPreview?.text);
    const jobId = server.requests[0].jobId;
    await act(async () => { server.disconnect(); });
    await waitFor(() => server.transport.calls.filter(call => call.path.includes("study-reply-stream")).length >= 2);
    await act(async () => { server.delta(visibleStudyAnswer(raw).slice(25)); server.finish(); await running; });
    assert.equal(server.requests.length, 1);
    assert.equal(server.transport.jobs.get(jobId)!.providerCalls, 1);
    assert.equal(h.api.checkPreview, null); assert.match(h.api.feedback, /先区分/);
    assert.equal(h.saved.at(-1).generationStatus, undefined);
    assert.equal(h.saved.at(-1).session.title, "内部历史标题");
  } finally { server.restore(); h.view.unmount(); }
});

test("E10 completed check save failure retries persistence without calling provider again", async () => {
  const server = mockServer(); let attempts = 0;
  const h = await harness(async () => ++attempts > 1); let running!: Promise<void>;
  try {
    await act(async () => { running = h.api.checkExplain(); }); await waitFor(server.ready);
    await act(async () => { server.delta(raw); server.finish(); await running; });
    assert.match(h.api.error, /只保存/); assert.equal(h.api.retryable, true);
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(server.requests.length, 1); assert.equal(attempts, 2); assert.equal(h.api.error, "");
  } finally { server.restore(); h.view.unmount(); }
});

test("E10 partial save failure retries only the checkpoint; switching contexts rejects late work", async () => {
  const server = mockServer(); let saves = 0;
  const h = await harness(async () => ++saves > 1); let running!: Promise<void>;
  try {
    await act(async () => { running = h.api.checkExplain(); }); await waitFor(server.ready);
    server.delta(raw.slice(0, 20)); await waitFor(() => !!h.api.checkPreview?.text);
    await act(async () => { h.api.stop(); await running; });
    assert.match(h.api.error, /保存失败/);
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(server.requests.length, 1); assert.equal(saves, 1, "a stopped turn stays terminal even when its partial checkpoint save failed");
    assert.equal(h.api.checkPreview.incomplete, true);
    await act(async () => { await h.api.prepareContext({ problemText: "新题", studentExplanation: "新讲解", images: [], target: { type: "manual" } }, "new-context"); });
    assert.equal(h.api.problem, "新题"); assert.equal(h.api.checkPreview, null); assert.equal(h.api.feedback, "");
  } finally { server.restore(); h.view.unmount(); }
});

test("E10 departure during first stream saves incomplete before replacing the context", async () => {
  const server = mockServer(); const h = await harness(); let running!: Promise<void>;
  try {
    await act(async () => { running = h.api.checkExplain(); }); await waitFor(server.ready);
    server.delta(raw.slice(0, 20)); await waitFor(() => !!h.api.checkPreview?.text);
    await act(async () => {
      await h.api.prepareContext({ problemText: "另一题", studentExplanation: "", images: [], target: { type: "manual" } }, "next-context");
      await running;
    });
    assert.equal(h.saved.length, 2); assert.equal(h.saved.at(-1).generationStatus, "incomplete");
    assert.equal(h.saved.at(-1).explanation, "我的推导");
    assert.equal(h.api.problem, "另一题"); assert.equal(h.api.feedback, ""); assert.equal(h.api.checkPreview, null);
  } finally { server.restore(); h.view.unmount(); }
});

for (const supplementState of ["completed", "absent", "incomplete"] as const) {
  test(`follow-up saved diagrams use initial expression and ${supplementState} supplement evidence`, async () => {
    const initialExpression = "x^2-2x+3";
    const supplementExpression = "(x-1)^2+3";
    const unwrittenExpression = "2x+1";
    const initialText = `I rewrote ${initialExpression}.`;
    const initialFeedback = JSON.stringify({ verdict: "Check the constant term", correct: [], missed: [], next: "Explain your rewrite", annotations: [
      { quote: initialExpression, start: initialText.indexOf(initialExpression), end: initialText.indexOf(initialExpression) + initialExpression.length, comment: "Explain your rewrite", kind: "correction" },
    ] });
    const diagram = {
      schemaVersion: 1, type: "plot", title: "Compare expressions", alt: "Compare the student's expressions with another line.", x: [-2, 4],
      fns: [initialExpression, supplementExpression, unwrittenExpression].map(expr => ({ expr, label: expr, role: "student" })),
    };
    const followUpReply = `Compare these expressions.\n<diagram>${JSON.stringify(diagram)}</diagram>\nWhich constant changed?`;
    const previousFetch = globalThis.fetch;
    const requests: any[] = [];
    let response = initialFeedback;
    globalThis.fetch = wrapDurableStudyFetch(async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ text: response });
    });
    const h = await harness();
    try {
      await act(async () => { h.api.setText(initialText); });
      await act(async () => { await h.api.checkExplain(); });
      assert.equal(h.api.revisionHistory.length, 1);
      assert.equal(h.api.messages.length, 0, "initial explanation is held outside follow-up messages");

      if (supplementState !== "absent") {
        await act(async () => { await h.api.beginRevision(); });
        assert.equal(h.api.supplementing, true);
        await act(async () => { h.api.setSupplement(`My next rewrite is ${supplementExpression}.`); });
        response = supplementState === "completed" ? '{"updates":[]}' : '{"updates":[{"annotationId":"foreign","resolved":true,"comment":"not bound"}]}';
        await act(async () => { await h.api.checkExplain(); });
        assert.equal(h.api.revisionHistory.length, 2);
        assert.equal(h.api.revisionHistory.at(-1).supplement, `My next rewrite is ${supplementExpression}.`);
        assert.equal(h.api.revisionHistory.at(-1).status, supplementState === "completed" ? undefined : "incomplete");
      }

      response = followUpReply;
      await act(async () => { await h.api.followUp("Please compare the curves."); });
      assert.equal(h.api.busy, false);
      assert.equal(h.api.error, "");
      const saved = h.saved.at(-1);
      assert.equal(saved.session.id, h.saved[0].session.id, "follow-up persists in the original session");
      assert.equal(saved.explanation, initialText);
      assert.equal(saved.followUps.length, 2);
      const reply = saved.followUps.at(-1);
      assert.equal(reply.role, "assistant");
      assert.equal(reply.displayText, "Compare these expressions.\n\nWhich constant changed?");
      assert.doesNotMatch(reply.displayText, /diagram|schemaVersion/);
      assert.equal(reply.diagrams.length, 1);
      assert.equal(reply.diagrams[0].spec.type, "plot");
      const expected = [
        [initialExpression, "student"],
        [supplementExpression, supplementState === "completed" ? "student" : "given"],
        [unwrittenExpression, "given"],
      ];
      assert.deepEqual(reply.diagrams[0].spec.fns.map((fn: any) => [fn.expr, fn.role]), expected);

      const savedMessages = buildExplainHistoryMessages({
        question: saved.question, explanation: saved.explanation, feedback: saved.feedback,
        baseMessageIds: saved.session.baseMessageIds, revisions: saved.revisions, followUps: saved.followUps,
      });
      assert.deepEqual(savedMessages.at(-1)?.diagrams, reply.diagrams, "saved history retains the projected student roles");
      const sentContext = requests.at(-1).messages[0].content;
      assert.ok(sentContext.includes(initialExpression));
      assert.equal(sentContext.includes(supplementExpression), supplementState === "completed", "only completed supplement evidence enters the follow-up context");
    } finally { h.view.unmount(); globalThis.fetch = previousFetch; }
  });
}

test("completed explain follow-up diagrams survive resume and the next history save, including a diagram-only reply", async () => {
  const explanation = "I wrote x+1.";
  const feedback = JSON.stringify({ verdict: "Compare your expression", correct: [], missed: [], next: "Check the constant", annotations: [] });
  const marker = `<diagram>${JSON.stringify({
    schemaVersion: 1, type: "plot", title: "Your expression", alt: "The student's line rises from left to right.", x: [-2, 4],
    fns: [{ expr: "x+1", label: "Your expression", role: "student" }],
  })}</diagram>`;
  const textReply = { id: "msg-101-text-reply", role: "assistant", ...projectDiagramMessage(`Compare.\n${marker}\nWhat changed?`, { student: explanation }) };
  const diagramOnlyReply = { id: "msg-102-diagram-reply", role: "assistant", ...projectDiagramMessage(marker, { student: explanation }) };
  assert.equal(textReply.diagrams?.length, 1);
  assert.equal(diagramOnlyReply.displayText, "");
  assert.equal(diagramOnlyReply.diagrams?.length, 1);
  const restoredMessages = [
    { id: "msg-100-original", role: "user", displayText: explanation, apiContent: explanation, imageObjects: [] },
    { id: "msg-100-check", role: "assistant", displayText: "Compare your expression", apiContent: "Compare your expression" },
    { id: "msg-101-question", role: "user", displayText: "Can you show the line?", apiContent: "Can you show the line?" },
    textReply,
    { id: "msg-102-question", role: "user", displayText: "Show it once more.", apiContent: "Show it once more." },
    diagramOnlyReply,
  ];
  const previousFetch = globalThis.fetch;
  const requests: any[] = [];
  globalThis.fetch = wrapDurableStudyFetch(async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ text: "Compare the marked points." });
  });
  const h = await harness();
  try {
    await act(async () => { await h.api.resume({
      id: "restored-diagram-session", createdAt: "2026-10-07T12:00:00Z", problem: "Compare x+1 with x.",
      explanation, feedbackRaw: feedback,
    }, restoredMessages); });
    assert.equal(h.api.messages.length, 4);
    for (const expected of [textReply, diagramOnlyReply]) {
      const restored = h.api.messages.find((message: any) => message.id === expected.id);
      assert.equal(restored.displayText, expected.displayText, "resume retains canonical marker-free text");
      assert.deepEqual(restored.diagrams, expected.diagrams, "resume retains saved descriptors and placements");
    }

    await act(async () => { await h.api.followUp("What should I compare next?"); });
    assert.equal(h.api.error, "");
    assert.equal(requests.length, 1);
    const sentReplies = requests[0].messages.filter((message: any) => message.role === "assistant");
    assert.equal(sentReplies.filter((message: any) => message.content.includes("<diagram>")).length, 2, "both restored diagrams return to provider history");
    assert.equal(h.saved.length, 2);
    const saved = h.saved.at(-1);
    assert.equal(saved.session.id, "restored-diagram-session");
    assert.equal(saved.followUps.length, 6);
    const savedMessages = buildExplainHistoryMessages({
      question: saved.question, explanation: saved.explanation, feedback: saved.feedback,
      baseMessageIds: saved.session.baseMessageIds, revisions: saved.revisions, followUps: saved.followUps,
    });
    for (const expected of [textReply, diagramOnlyReply]) {
      assert.deepEqual(saved.followUps.find((message: any) => message.id === expected.id)?.diagrams, expected.diagrams);
      assert.deepEqual(savedMessages.find(message => message.id === expected.id)?.diagrams, expected.diagrams, "the next save retains each earlier diagram");
    }
  } finally { h.view.unmount(); globalThis.fetch = previousFetch; }
});
