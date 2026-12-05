import test from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mount, window } from "./support-dom.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { createDiagramStreamFilter } from "../shared/diagramMessage.ts";
import { canonicalSession, validateConversation } from "../shared/conversationCloud.ts";
import { validateStudyBackup } from "../src/studyBackup.ts";
import { normalizeExplainRevisions } from "../src/explain/annotationModel.ts";
import type ExplainPageType from "../src/explain/ExplainPage.tsx";
import type MathTextType from "../src/ui/MathText.tsx";
import type UseExplainType from "../src/explain/useExplainSession.ts";
import type { ExplainSessionDeps } from "../src/explain/useExplainSession.ts";
import { wrapDurableStudyFetch, persistFixtureExplainHistory } from "./support-durable-study.ts";
import { clearReplyRecoveries, listReplyRecoveries } from "../src/ai/replyRecoveryStorage.ts";
import { EXPLAIN_CHUNK_FEEDBACK_INSTRUCTION } from "../src/explain/prompts.ts";

const previousLocale = window.localStorage.getItem("studywam-locale");
window.localStorage.setItem("studywam-locale", "en");
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)), configFile: false,
  plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null },
  appType: "custom", logLevel: "silent", optimizeDeps: { noDiscovery: true, include: [] },
});
const { default: useExplain } = await vite.ssrLoadModule("/src/explain/useExplainSession.ts") as { default: typeof UseExplainType };
const { default: ExplainPage } = await vite.ssrLoadModule("/src/explain/ExplainPage.tsx") as { default: typeof ExplainPageType };
const { default: MathText } = await vite.ssrLoadModule("/src/ui/MathText.tsx") as { default: typeof MathTextType };
const { explainStreamCopy: copy } = await vite.ssrLoadModule("/src/copy/explainStream.ts");
const { replyRecoveryCopy: recoveryCopy } = await vite.ssrLoadModule("/src/copy/replyRecovery.ts");
const { parseExplainFeedback } = await vite.ssrLoadModule("/src/explain/feedback.ts");
const { buildExplainHistoryMessages } = await vite.ssrLoadModule("/src/explain/explainHistory.ts");
const { planExplainCheck } = await vite.ssrLoadModule("/src/explain/contextPlanner.ts");
const { explainFeedbackInstructionFor } = await vite.ssrLoadModule("/src/explain/prompts.ts");
const { HISTORY_TITLE_INSTRUCTION } = await vite.ssrLoadModule("/src/history.ts");

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
const originalScrollIntoView = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "scrollIntoView");
Object.defineProperty(window, "matchMedia", { configurable: true,
  value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
Object.defineProperty(window.HTMLElement.prototype, "scrollIntoView", { configurable: true, value() {} });
test.after(async () => {
  await vite.close();
  if (previousLocale === null) window.localStorage.removeItem("studywam-locale");
  else window.localStorage.setItem("studywam-locale", previousLocale);
  if (originalMatchMedia) Object.defineProperty(window, "matchMedia", originalMatchMedia);
  else Reflect.deleteProperty(window, "matchMedia");
  if (originalScrollIntoView) Object.defineProperty(window.HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
  else Reflect.deleteProperty(window.HTMLElement.prototype, "scrollIntoView");
});

type Api = ReturnType<typeof UseExplainType>;
type Saved = Parameters<ExplainSessionDeps["persistExplainHistory"]>[0];
const problem = "Compare the line with its value at zero.";
const explanation = "I wrote x+1.";
const diagram = `<diagram>${JSON.stringify({ schemaVersion: 1, type: "plot", title: "Your line",
  alt: "The student's line rises from left to right.", x: [-2, 4],
  fns: [{ expr: "x+1", label: "Your expression", role: "student" }] })}</diagram>`;
const valid = JSON.stringify({ verdict: "Check $x+1$ before comparing.", correct: ["You identified the constant."],
  missed: ["Explain the change in height."], next: `Compare at $x=0$.\n${diagram}`,
  score: { earned: 2, total: 4 }, annotations: [] });
// These are recognizable feedback fields, with a completed transport but no closing object.
const malformed = '{"verdict":"Check $x+1$ before comparing.","correct":["You identified the constant."],"missed":["Explain the change in height."],"next":"Compare at $x=0$."';
const protocol = /"(?:verdict|correct|missed|next|score|annotations)"\s*:|schemaVersion|<\/?diagram>/;
const retryButton = ".msc-session-footer .msc-session-primary";
const noop = () => {};

async function harness(save?: (payload: Saved) => Promise<boolean>) {
  await clearReplyRecoveries("owner-a");
  await clearReplyRecoveries("owner-b");
  let api!: Api;
  const saved: Saved[] = [];
  const savedOwners: string[] = [];
  let ownerId = "owner-a";
  let changeOwner!: React.Dispatch<React.SetStateAction<string>>;
  function Harness() {
    const [owner, setOwner] = React.useState("owner-a");
    ownerId = owner; changeOwner = setOwner;
    api = useExplain({ historyOwnerId: owner, accessToken: "synthetic-test-token", subject: "math", refreshSession: async () => ({ access_token: "synthetic-test-token" }),
      clearSession: noop, authSessionMessage: "expired", applyUsageResult: noop, canPersistHistory: () => true,
      persistExplainHistory: async payload => {
        if (owner !== ownerId || payload.isCurrent && !payload.isCurrent()) return false;
        // Real history writes serialize each checkpoint before the runtime reuses its session object.
        saved.push(JSON.parse(JSON.stringify(payload)) as Saved);
        savedOwners.push(owner);
        const accepted = save && payload.rawFeedback ? await save(payload) : true;
        if (accepted) await persistFixtureExplainHistory(owner, payload);
        return accepted;
      },
      makeSessionId: () => "format-recovery-session", confirmStop: run => run(), maxImagesThisTurn: 4 });
    return React.createElement("div", { className: "msc-app", "data-theme": "day" }, React.createElement(ExplainPage, {
      SUBJECTS: { math: { label: "Mathematics" } }, subject: "math", entitlement: {}, handleTabChange: noop,
      explainProblem: api.problem, setExplainProblem: api.setProblem, explainBusy: api.busy,
      explainThinkingPhase: api.thinkingPhase, explainChunkProgress: api.chunkProgress,
      explainImages: api.images, maxImagesThisTurn: 4, handleExplainImageSelect: noop, setExplainImages: api.setImages,
      explainText: api.text, setExplainText: api.setText, handleCheckExplain: api.checkExplain,
      explainFeedback: api.feedback, explainCheckPreview: api.checkPreview, explainMessages: api.messages,
      explainAnnotations: api.annotations, explainAnnotationNotice: api.annotationNotice, explainRevisionHistory: api.revisionHistory,
      explainError: api.error, explainErrorRefunded: api.errorRefunded, explainRetryable: api.retryable,
      onToggleExplainSessionCompleted: api.toggleSessionCompleted, explainFollowUpInput: api.followUpInput,
      setExplainFollowUpInput: api.setFollowUpInput, handleExplainFollowUp: api.followUp, onStopExplain: api.stop,
      UsageBlockedNotice: () => null, VoiceInputButton: () => null, MathText,
    }));
  }
  const view = await mount(() => React.createElement(Harness));
  await act(async () => { api.setProblem(problem); api.setText(explanation); });
  return { get api() { return api; }, view, saved, savedOwners,
    switchOwner: async (owner: string) => { await act(async () => { changeOwner(owner); }); } };
}
type Harness = Awaited<ReturnType<typeof harness>>;

async function waitFor(condition: () => boolean, timeoutMs = 1000) {
  for (let i = 0; i < timeoutMs / 4 && !condition(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 4)); });
  assert.ok(condition(), `observable condition within ${timeoutMs}ms`);
}

function directServer() {
  const original = globalThis.fetch;
  const requests: Record<string, unknown>[] = [];
  const channels: ReadableStreamDefaultController<Uint8Array>[] = [];
  globalThis.fetch = wrapDurableStudyFetch(async (url, init = {}) => {
    assert.match(String(url), /\/api\/ask-claude$/);
    assert.equal(init.method, "POST");
    const body = JSON.parse(String(init.body));
    assert.equal(body.stream, true);
    requests.push(body);
    return new Response(new ReadableStream<Uint8Array>({ start(channel) {
      channels.push(channel);
      channel.enqueue(new TextEncoder().encode(encodeSseEvent("start", { requestId: `text-${requests.length}` })));
    } }), { headers: { "Content-Type": "text/event-stream" } });
  });
  const emit = (event: string, data: unknown) => channels.at(-1)!.enqueue(new TextEncoder().encode(encodeSseEvent(event, data)));
  return { requests, ready: () => channels.length === requests.length && channels.length > 0,
    delta: (text: string) => emit("delta", { text }),
    finish: () => { emit("done", { finishReason: "stop" }); channels.at(-1)!.close(); },
    restore: () => { globalThis.fetch = original; } };
}

async function completed(h: Harness, server: ReturnType<typeof directServer>, raw: string, retry = false) {
  const before = server.requests.length;
  let running: Promise<void> | undefined;
  if (retry) await h.view.click(retryButton);
  else await act(async () => { running = h.api.checkExplain(); });
  await waitFor(() => server.requests.length === before + 1 && server.ready());
  await act(async () => { server.delta(raw); server.finish(); if (running) await running; });
  await waitFor(() => !h.api.busy);
}

function assertInvalid(h: Harness) {
  assert.equal(h.api.feedback, "", "a malformed completed response must not become ordinary feedback");
  assert.equal(h.api.error, copy.invalidFormat);
  assert.equal(h.api.retryable, true);
  assert.equal(h.api.errorRefunded, false);
  assert.equal(h.api.checkPreview?.incomplete, true);
  assert.match(h.api.checkPreview?.text || "", /before comparing/);
  assert.doesNotMatch(h.api.checkPreview?.text || "", protocol);
  assert.equal(h.api.annotations.length, 0);
  assert.equal(h.view.container.querySelector(".msc-feedback-score"), null);
  assert.equal(h.view.find(".msc-error-msg").textContent, copy.invalidFormat);
  assert.equal(h.view.find(retryButton).textContent, copy.retry);
  assert.doesNotMatch(h.view.container.textContent || "", protocol);
}

function assertComplete(h: Harness) {
  const parsed = parseExplainFeedback(h.api.feedback);
  assert.equal(parsed.structured, true);
  assert.deepEqual(parsed.score, { earned: 2, total: 4 });
  assert.deepEqual(parsed.correct, ["You identified the constant."]);
  assert.deepEqual(parsed.missed, ["Explain the change in height."]);
  assert.match(parsed.next, /^Compare at \$x=0\$\.\n<diagram>/);
  assert.equal(h.api.checkPreview, null);
  assert.equal(h.api.error, "");
  assert.equal(h.api.retryable, false);
  assert.match(h.view.find(".msc-feedback-score").textContent || "", /^2\/4Check/);
  assert.match(h.view.find(".msc-feedback-next").textContent || "", /Compare at/);
  assert.equal(h.view.container.querySelectorAll('figure.msc-diagram[data-state="done"]').length, 1);
  assert.ok(h.view.container.querySelector(".katex"), "actual MathText renders the feedback formulas");
  assert.doesNotMatch(h.view.container.textContent || "", protocol);
  const saved = h.saved.at(-1)!;
  assert.equal(saved.generationStatus, undefined);
  assert.deepEqual(parseExplainFeedback(saved.rawFeedback).score, { earned: 2, total: 4 });
  const records = buildExplainHistoryMessages({ question: saved.question, explanation: saved.explanation, feedback: saved.feedback,
    baseMessageIds: saved.session.baseMessageIds, revisions: saved.revisions, followUps: saved.followUps });
  assert.equal(records[1].diagrams?.length, 1);
  assert.equal(records[1].diagrams[0].spec.fns[0].role, "student");
  assert.doesNotMatch(records[1].displayText, protocol);
}

async function restoreCheckpoint(h: Harness, checkpoint: Saved, imageObjects: Api["images"] = []) {
  const records = buildExplainHistoryMessages({ question: checkpoint.question, explanation: checkpoint.explanation, feedback: checkpoint.feedback,
    images: checkpoint.images, baseMessageIds: checkpoint.session.baseMessageIds, generationStatus: checkpoint.generationStatus });
  assert.equal(records[1].generationStatus, "incomplete");
  assert.doesNotMatch(records[1].displayText, protocol);
  await act(async () => { await h.api.resume({ ...checkpoint.session, subject: checkpoint.subjectKey,
    explanation: checkpoint.explanation, feedbackRaw: checkpoint.rawFeedback }, [{ ...records[0], imageObjects }, records[1]]); });
}

test("prefixed feedback through the real diagram filter is complete or visibly rejected, and a canonical retry restores every field", async () => {
  const filter = createDiagramStreamFilter({ student: explanation });
  const source = 'Intro [0,1 "unpaired quote. ' + valid;
  const deltas = [...source].map(character => filter.push(character));
  deltas.push(filter.finish());
  const server = directServer(); const h = await harness(); let running!: Promise<void>;
  try {
    await act(async () => { running = h.api.checkExplain(); });
    await waitFor(server.ready);
    await act(async () => { for (const delta of deltas) if (delta) server.delta(delta); server.finish(); await running; });
    if (h.api.feedback) assertComplete(h);
    else {
      assertInvalid(h);
      assert.equal(h.saved.at(-1)!.generationStatus, "incomplete");
      await completed(h, server, valid, true);
      assert.equal(server.requests.length, 2);
      assertComplete(h);
    }
  } finally { h.view.unmount(); server.restore(); }
});

test("a completed truncated feedback object keeps a safe incomplete preview and Retry generates valid structured feedback", async () => {
  const server = directServer(); const h = await harness();
  try {
    await completed(h, server, malformed);
    assertInvalid(h);
    const checkpoint = h.saved.at(-1)!;
    assert.equal(checkpoint.generationStatus, "incomplete");
    assert.equal(checkpoint.rawFeedback, malformed, "the rejected source is hidden but retained for history recovery");
    assert.doesNotMatch(checkpoint.feedback, protocol);
    await completed(h, server, valid, true);
    assert.equal(server.requests.length, 2);
    assertComplete(h);
  } finally { h.view.unmount(); server.restore(); }
});

test("Stop during JSON feedback keeps the partial preview and incomplete checkpoint without claiming a format failure", async () => {
  const server = directServer(); const h = await harness(); let running!: Promise<void>;
  try {
    await act(async () => { running = h.api.checkExplain(); });
    await waitFor(server.ready);
    await act(async () => { server.delta('{"verdict":"Check $x+1$ before comparing.'); });
    await waitFor(() => !!h.api.checkPreview?.text);
    const partial = h.api.checkPreview!.text;
    await h.view.click(retryButton);
    await act(async () => { await running; });
    assert.equal(h.api.feedback, "");
    await waitFor(() => h.api.error === recoveryCopy.stoppedAfterStart);
    assert.equal(h.api.error, recoveryCopy.stoppedAfterStart);
    assert.equal(h.api.checkPreview?.text, partial);
    assert.equal(h.api.checkPreview?.incomplete, true);
    assert.equal(h.api.retryable, false, "explicit Stop cannot replay the cancelled generation");
    assert.equal(h.api.errorRefunded, false);
    assert.equal(h.saved.at(-1)!.generationStatus, "incomplete");
    assert.equal(h.saved.at(-1)!.feedback, partial);
    assert.equal(server.requests.length, 1);
    assert.doesNotMatch(h.view.container.textContent || "", protocol);
  } finally { h.view.unmount(); server.restore(); }
});

test("resuming a malformed incomplete checkpoint retains its format cause and Retry makes a new completed request", async () => {
  const server = directServer(); const h = await harness();
  try {
    await completed(h, server, malformed);
    const checkpoint = h.saved.at(-1)!;
    assertInvalid(h);
    await restoreCheckpoint(h, checkpoint);
    assertInvalid(h);
    await completed(h, server, valid, true);
    assert.equal(server.requests.length, 2);
    assertComplete(h);
  } finally { h.view.unmount(); server.restore(); }
});

test("a failed format-checkpoint save retries only persistence, retains the format cause, then generates on the second Retry", async () => {
  const server = directServer(); let saves = 0;
  const h = await harness(async () => ++saves > 1);
  try {
    await completed(h, server, malformed);
    assert.equal(h.api.error, copy.savePartialFailed);
    assert.equal(h.api.feedback, "");
    assert.equal(h.api.checkPreview?.incomplete, true);
    const firstAttempt = h.saved.find(saved => saved.rawFeedback === malformed)!;
    assert.ok(firstAttempt);
    await h.view.click(retryButton);
    await waitFor(() => !h.api.busy);
    assert.equal(saves, 2);
    assert.equal(server.requests.length, 1, "save-only Retry adds zero model requests");
    assert.equal(h.saved.at(-1)!.rawFeedback, malformed);
    assert.equal(h.saved.at(-1)!.generationStatus, "incomplete");
    assert.deepEqual(h.saved.at(-1)!.session.baseMessageIds, firstAttempt.session.baseMessageIds);
    assertInvalid(h);
    await completed(h, server, valid, true);
    assert.equal(server.requests.length, 2);
    assert.equal(saves, 4, "the new generation checkpoints its prior feedback before admission and then saves its final feedback");
    assertComplete(h);
  } finally { h.view.unmount(); server.restore(); }
});

function completedImageServer(outputs: string[]) {
  const original = globalThis.fetch;
  const requests: Record<string, any>[] = [];
  globalThis.fetch = wrapDurableStudyFetch(async (url, init = {}) => {
    assert.match(String(url), /\/api\/ask-claude$/);
    const body = JSON.parse(String(init.body));
    requests.push(body);
    return Response.json({ text: outputs.shift()! });
  });
  return { requests, restore: () => { globalThis.fetch = original; } };
}

test("a completed malformed image job uses fresh identities on Retry and after restoring the rejected checkpoint", async () => {
  const server = completedImageServer([malformed, valid, malformed, valid]);
  const h = await harness();
  const image = { mediaType: "image/png", base64: "AQID", dataUrl: "data:image/png;base64,AQID", blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }) };
  try {
    await act(async () => { h.api.setImages([image]); });
    await act(async () => { await h.api.checkExplain(); });
    assertInvalid(h);
    const checkpoint = h.saved.at(-1)!;
    assert.equal(checkpoint.rawFeedback, malformed);
    const firstJob = server.requests[0].jobId;
    await h.view.click(retryButton);
    await waitFor(() => !h.api.busy);
    assert.equal(server.requests.length, 2);
    assert.notEqual(server.requests[1].jobId, firstJob, "a known finished malformed job cannot be reused");
    assertComplete(h);

    await restoreCheckpoint(h, checkpoint, [image]);
    assertInvalid(h);
    await h.view.click(retryButton);
    await waitFor(() => !h.api.busy);
    assert.equal(server.requests.length, 3);
    assert.notEqual(server.requests[2].jobId, firstJob);
    assert.notEqual(server.requests[2].jobId, server.requests[1].jobId, "restoring an older checkpoint cannot hit an earlier retry result");
    assertInvalid(h);
    await h.view.click(retryButton);
    await waitFor(() => !h.api.busy);
    assert.equal(server.requests.length, 4);
    assert.equal(new Set(server.requests.map(request => request.jobId)).size, 4);
    assertComplete(h);
  } finally { h.view.unmount(); server.restore(); }
});

test("legacy completed malformed image feedback restores as a safe rejected preview and Retry replaces its old completed job", async () => {
  const server = completedImageServer([malformed, valid]); const h = await harness();
  const image = { mediaType: "image/png", base64: "AQID", dataUrl: "data:image/png;base64,AQID", blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }) };
  try {
    await act(async () => { h.api.setImages([image]); });
    await act(async () => { await h.api.checkExplain(); });
    const checkpoint = JSON.parse(JSON.stringify(h.saved.at(-1)!)) as Saved;
    const [userId, assistantId] = checkpoint.session.baseMessageIds!;
    const oldRevision = { schemaVersion: 1 as const, id: `revision-${userId}`, explanationMessageId: userId,
      text: explanation, feedback: malformed, annotations: [], createdAt: "2026-10-09T00:00:00Z" };
    // Old clients committed this malformed transport result without incomplete status.
    await act(async () => { await h.api.resume({ ...checkpoint.session, subject: "math", explanation,
      feedbackRaw: malformed, revisions: [oldRevision] }, [
      { id: userId, role: "user", displayText: explanation, imageObjects: [image] },
      { id: assistantId, role: "assistant", displayText: malformed },
    ]); });
    assertInvalid(h);
    assert.equal(h.api.sessionCompleted, false);
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(server.requests.length, 2);
    assert.notEqual(server.requests[1].jobId, server.requests[0].jobId);
    assertComplete(h);
    assert.equal(h.api.revisionHistory.length, 1, "the replaced legacy malformed revision is not treated as completed evidence");
    assert.notEqual(h.api.revisionHistory[0].id, oldRevision.id);
  } finally { h.view.unmount(); server.restore(); }
});

test("a completed malformed image supplement gets a fresh job after serializing and restoring its incomplete revision", async () => {
  const initial = JSON.stringify({ verdict: "Explain the constant", correct: [], missed: ["Explain the constant"], next: "Compare at zero", score: [2, 4],
    annotations: [{ quote: "x+1", start: 8, end: 11, kind: "correction", comment: "Explain the constant" }] });
  const server = completedImageServer([initial, '{"updates":[', '{"updates":[]}']); const h = await harness();
  const image = { mediaType: "image/png", base64: "AQID", dataUrl: "data:image/png;base64,AQID", blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }) };
  try {
    await act(async () => { h.api.setImages([image]); });
    await act(async () => { await h.api.checkExplain(); });
    await act(async () => { await h.api.beginRevision(); });
    await act(async () => { h.api.setSupplement("The constant is the value when x=0."); });
    await act(async () => { await h.api.checkExplain(); });
    const checkpoint = JSON.parse(JSON.stringify(h.saved.at(-1)!)) as Saved;
    assert.equal(checkpoint.generationStatus, "incomplete");
    assert.equal(checkpoint.revisions?.at(-1)?.status, "incomplete");
    const originalAnnotations = h.api.annotations.map(annotation => annotation.annotationId);
    const records = buildExplainHistoryMessages({ question: checkpoint.question, explanation: checkpoint.explanation, feedback: checkpoint.feedback,
      baseMessageIds: checkpoint.session.baseMessageIds, revisions: checkpoint.revisions, revisionId: checkpoint.revisionId, generationStatus: checkpoint.generationStatus });
    const document = { schemaVersion: 1, imageMode: "text", assets: [], session: canonicalSession({ ...checkpoint.session, subject: "math", historyType: "explain",
      updatedAt: "2026-10-09T00:00:00Z", explanation: checkpoint.explanation, feedbackRaw: checkpoint.rawFeedback, revisions: checkpoint.revisions, messages: records }) };
    validateConversation(document);
    const remoteSession = JSON.parse(JSON.stringify(document.session));
    assert.equal(normalizeExplainRevisions(remoteSession.revisions).at(-1)?.retryCause, "invalid_supplement");
    const backup = validateStudyBackup(JSON.parse(JSON.stringify({ format: "studywam-local-backup", version: 1,
      data: { entries: [], flashcards: [], customChaptersBySubject: {}, historySessions: [remoteSession], images: [] } })));
    assert.equal(normalizeExplainRevisions(backup.data.historySessions[0].revisions).at(-1)?.retryCause, "invalid_supplement");
    await act(async () => { await h.api.resume({ ...checkpoint.session, subject: "math", explanation: checkpoint.explanation,
      feedbackRaw: checkpoint.rawFeedback, revisions: remoteSession.revisions }, [{ ...records[0], imageObjects: [image] }, ...records.slice(1)]); });
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(server.requests.length, 3);
    assert.notEqual(server.requests[2].jobId, server.requests[1].jobId, "a completed invalid supplement cannot resume its failed job");
    assert.equal(h.api.retryable, false); assert.equal(h.api.error, ""); assert.equal(h.api.supplementing, false);
    assert.equal(h.api.text, explanation); assert.equal(h.api.revisionHistory.length, 2, "a replacement retry stays within the same supplement version");
    assert.deepEqual(h.api.annotations.map(annotation => annotation.annotationId), originalAnnotations);
    assert.equal(h.api.revisionHistory.at(-1)?.status, undefined);
    assert.equal(h.api.revisionHistory.at(-1)?.retryCause, undefined);
    const complete = h.saved.at(-1)!;
    const completeRecords = buildExplainHistoryMessages({ question: complete.question, explanation: complete.explanation, feedback: complete.feedback,
      baseMessageIds: complete.session.baseMessageIds, revisions: complete.revisions, revisionId: complete.revisionId, generationStatus: complete.generationStatus });
    validateConversation({ schemaVersion: 1, imageMode: "text", assets: [], session: canonicalSession({ ...complete.session, subject: "math", historyType: "explain",
      explanation: complete.explanation, feedbackRaw: complete.rawFeedback, revisions: complete.revisions, messages: completeRecords }) });
    for (const invalid of ["other", true, null]) {
      const invalidDocument = structuredClone(document);
      invalidDocument.session.revisions.at(-1).retryCause = invalid;
      assert.throws(() => validateConversation(invalidDocument), { message: "invalid_revision_retry_cause" });
    }
    const completeDocument = structuredClone(document);
    delete completeDocument.session.revisions.at(-1).status;
    assert.throws(() => validateConversation(completeDocument), { message: "invalid_revision_retry_cause" });
  } finally { h.view.unmount(); server.restore(); }
});

function streamingImageServer() {
  const original = globalThis.fetch;
  const requests: Record<string, any>[] = [];
  const jobs = new Map<string, { channel?: ReadableStreamDefaultController<Uint8Array>; text?: string }>();
  const current = () => jobs.get(requests.at(-1)!.jobId)!;
  const transport = wrapDurableStudyFetch(async (url, init = {}) => {
    assert.match(String(url), /\/api\/ask-claude$/);
    const body = JSON.parse(String(init.body)); requests.push(body);
    const job = { channel: undefined as ReadableStreamDefaultController<Uint8Array> | undefined };
    jobs.set(body.jobId, job);
    return new Response(new ReadableStream<Uint8Array>({ start(channel) {
      job.channel = channel;
      channel.enqueue(new TextEncoder().encode(encodeSseEvent("start", { requestId: body.jobId })));
    } }), { headers: { "Content-Type": "text/event-stream" } });
  });
  globalThis.fetch = transport;
  const emit = (event: string, data: unknown) => current().channel!.enqueue(new TextEncoder().encode(encodeSseEvent(event, data)));
  return { requests, transport, ready: () => requests.length > 0 && !!current().channel,
    delta: (text: string) => emit("delta", { text }),
    finish: (text: string) => { current().text = text; emit("done", { finishReason: "stop", result: { text } }); current().channel!.close(); },
    completePersistedJob: (text: string) => { current().text = text; emit("done", { finishReason: "stop", result: { text } }); current().channel!.close(); },
    restore: () => { globalThis.fetch = original; } };
}

test("stopping a replacement image check keeps its identity and refuses later delivery of that cancelled job", async () => {
  const server = streamingImageServer(); const h = await harness(); let running!: Promise<void>;
  const image = { mediaType: "image/png", base64: "AQID", dataUrl: "data:image/png;base64,AQID", blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }) };
  try {
    await act(async () => { h.api.setImages([image]); });
    await act(async () => { running = h.api.checkExplain(); });
    await waitFor(server.ready);
    await act(async () => { server.delta(malformed); server.finish(malformed); await running; });
    assertInvalid(h);
    const badCheckpoint = h.saved.at(-1)!;
    await h.view.click(retryButton);
    await waitFor(() => server.requests.length === 2 && server.ready());
    assert.notEqual(server.requests[1].jobId, server.requests[0].jobId);
    await act(async () => { server.delta('{"verdict":"Check $x+1$ before comparing.'); });
    await waitFor(() => !!h.api.checkPreview?.text);
    await h.view.click(retryButton);
    await waitFor(() => !h.api.busy);
    const replacement = h.saved.at(-1)!;
    assert.equal(replacement.generationStatus, "incomplete");
    assert.notEqual(replacement.session.baseMessageIds?.[0], badCheckpoint.session.baseMessageIds?.[0]);
    assert.notEqual(replacement.session.baseMessageIds?.[1], badCheckpoint.session.baseMessageIds?.[1]);
    await waitFor(() => h.api.error === recoveryCopy.stoppedAfterStart);
    assert.equal(h.api.error, recoveryCopy.stoppedAfterStart);
    await restoreCheckpoint(h, replacement, [image]);
    assert.equal(h.api.error, recoveryCopy.stopped);
    assert.equal(h.api.retryable, false);
    assert.equal(h.view.container.querySelectorAll(retryButton).length, 0, "stopped history keeps its partial text without offering model Retry");
    assert.equal(h.api.checkPreview?.incomplete, true);
    server.completePersistedJob(valid);
    await act(async () => { await h.api.checkExplain(); });
    await waitFor(() => !h.api.busy);
    assert.equal(server.requests.length, 2, "history retry cannot restart or deliver a stopped generation");
    assert.deepEqual(h.saved.at(-1)!.session.baseMessageIds, replacement.session.baseMessageIds);
    assert.equal(h.api.feedback, "");
    assert.equal(h.api.checkPreview?.incomplete, true);
    assert.equal(h.api.error, recoveryCopy.stopped);
  } finally { h.view.unmount(); server.restore(); }
});

test("a stopped image supplement restores without a rejection cause and cannot replay the cancelled queued job", async () => {
  const initial = JSON.stringify({ verdict: "Explain the constant", correct: [], missed: ["Explain the constant"], next: "Compare at zero", score: [2, 4],
    annotations: [{ quote: "x+1", start: 8, end: 11, kind: "correction", comment: "Explain the constant" }] });
  const server = streamingImageServer(); const h = await harness(); let running!: Promise<void>;
  const image = { mediaType: "image/png", base64: "AQID", dataUrl: "data:image/png;base64,AQID", blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }) };
  try {
    await act(async () => { h.api.setImages([image]); });
    await act(async () => { running = h.api.checkExplain(); });
    await waitFor(server.ready);
    await act(async () => { server.delta(initial); server.finish(initial); await running; });
    await act(async () => { await h.api.beginRevision(); });
    await act(async () => { h.api.setSupplement("The constant is the value when x=0."); });
    await act(async () => { running = h.api.checkExplain(); });
    await waitFor(() => server.requests.length === 2);
    await act(async () => { h.api.stop(); await running; });
    const checkpoint = h.saved.at(-1)!;
    assert.equal(checkpoint.generationStatus, "incomplete");
    assert.equal(checkpoint.revisions?.at(-1)?.retryCause, undefined);
    const records = buildExplainHistoryMessages({ question: checkpoint.question, explanation: checkpoint.explanation, feedback: checkpoint.feedback,
      baseMessageIds: checkpoint.session.baseMessageIds, revisions: checkpoint.revisions, revisionId: checkpoint.revisionId, generationStatus: checkpoint.generationStatus });
    await act(async () => { await h.api.resume({ ...checkpoint.session, subject: "math", explanation: checkpoint.explanation,
      feedbackRaw: checkpoint.rawFeedback, revisions: checkpoint.revisions }, [{ ...records[0], imageObjects: [image] }, ...records.slice(1)]); });
    assert.equal(h.api.error, recoveryCopy.stopped);
    assert.equal(h.api.retryable, false);
    server.completePersistedJob('{"updates":[]}');
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(server.requests.length, 2, "explicit cancellation prevents another provider call");
    assert.equal(h.api.error, recoveryCopy.stopped);
    assert.equal(h.api.revisionHistory.length, 2); assert.equal(h.api.revisionHistory.at(-1)?.retryCause, undefined);
  } finally { h.view.unmount(); server.restore(); }
});

test("restoring a pending supplement keeps its own identity when an older follow-up was explicitly stopped", async () => {
  const initial = JSON.stringify({ verdict: "Explain the constant", correct: [], missed: ["Explain the constant"], next: "Compare at zero", score: [2, 4],
    annotations: [{ quote: "x+1", start: 8, end: 11, kind: "correction", comment: "Explain the constant" }] });
  const server = streamingImageServer(), h = await harness();
  let checking!: Promise<void>, following!: Promise<void>;
  try {
    await act(async () => { checking = h.api.checkExplain(); });
    await waitFor(server.ready);
    await act(async () => { server.delta(initial); server.finish(initial); await checking; });
    assert.equal(h.api.annotations.length, 1);
    await act(async () => { following = h.api.followUp("An older follow-up question."); });
    await waitFor(() => server.requests.length === 2);
    await act(async () => { server.delta("An older stopped partial."); });
    await waitFor(() => h.api.messages.at(-1)?.displayText === "An older stopped partial.");
    const stoppedPair = h.api.messages.slice(-2).map(message => message.id);
    await act(async () => { h.api.stop(); await following; });
    assert.equal(h.api.followUpInput, "");
    await act(async () => { await h.api.beginRevision(); });
    await act(async () => { h.api.setSupplement("The constant is the value when x=0."); });
    await act(async () => { checking = h.api.checkExplain(); });
    await waitFor(() => server.requests.length === 3);
    const pendingCheckpoint = h.saved.at(-1)!;
    const nextPair = pendingCheckpoint.session.baseMessageIds!;
    assert.notDeepEqual(nextPair, stoppedPair, "the new revision has a separate student and reply identity");
    await act(async () => { await h.api.resume({ id: "temporary-destination", createdAt: "2026-10-13T00:00:00Z", problem, explanation, feedbackRaw: initial }, [
      { id: "destination-user", role: "user", displayText: explanation }, { id: "destination-answer", role: "assistant", displayText: initial },
    ]); await checking; });
    const checkpoint = h.saved.at(-1)!;
    const records = buildExplainHistoryMessages({ question: checkpoint.question, explanation: checkpoint.explanation, feedback: checkpoint.feedback,
      baseMessageIds: checkpoint.session.baseMessageIds, revisions: checkpoint.revisions, revisionId: checkpoint.revisionId,
      generationStatus: checkpoint.generationStatus, followUps: checkpoint.followUps });
    assert.equal(records[1].generationStatus, "incomplete");
    assert.deepEqual(records.slice(-2).map((message: { id: string }) => message.id), stoppedPair);
    const receipts = await listReplyRecoveries("owner-a", "explain");
    assert.ok(receipts.some(record => record.state === "stopped" && record.studentMessageId === stoppedPair[0] && record.replyMessageId === stoppedPair[1]));
    assert.ok(receipts.some(record => record.state === "pending" && record.studentMessageId === nextPair[0] && record.replyMessageId === nextPair[1]));
    await act(async () => { await h.api.resume({ ...checkpoint.session, subject: "math", explanation: checkpoint.explanation,
      feedbackRaw: checkpoint.rawFeedback, revisions: checkpoint.revisions }, records); });
    assert.equal(h.api.followUpInput, "", "the stopped older follow-up never becomes the current draft");
    assert.equal(h.api.retryable, true, "a stopped old follow-up cannot mark the separate pending check as stopped");
    assert.equal(server.requests.length, 3, "recovery observes the same pending revision without invoking another provider");
    await act(async () => { server.finish('{"updates":[]}'); });
    await waitFor(() => !h.api.busy && !h.api.supplementing);
    assert.equal(server.requests.length, 3);
    assert.equal(h.api.revisionHistory.length, 2);
    assert.equal(h.api.revisionHistory.at(-1)?.status, undefined);
    await act(async () => { await h.api.beginRevision(); });
    await act(async () => { h.api.setSupplement("Now compare another value."); });
    await act(async () => { checking = h.api.checkExplain(); });
    await waitFor(() => server.requests.length === 4);
    await act(async () => { h.api.stop(); await checking; });
    assert.equal(h.api.retryable, false, "Stop belongs to the new check even while the older stopped follow-up candidate remains");
    // Awaiting the check only means delivery ended; the Stop receipt is asynchronous.
    await waitFor(() => h.api.error === recoveryCopy.stoppedAfterStart);
    const cancelledRevision = h.saved.at(-1)!;
    const cancelledRecords = buildExplainHistoryMessages({ question: cancelledRevision.question, explanation: cancelledRevision.explanation,
      feedback: cancelledRevision.feedback, baseMessageIds: cancelledRevision.session.baseMessageIds, revisions: cancelledRevision.revisions,
      revisionId: cancelledRevision.revisionId, generationStatus: cancelledRevision.generationStatus, followUps: cancelledRevision.followUps });
    await act(async () => { await h.api.resume({ ...cancelledRevision.session, subject: "math", explanation: cancelledRevision.explanation,
      feedbackRaw: cancelledRevision.rawFeedback, revisions: cancelledRevision.revisions }, cancelledRecords); });
    assert.equal(h.api.retryable, false);
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(server.requests.length, 4, "neither restored stopped identity can invoke another provider");
  } finally { h.view.unmount(); server.restore(); }
});

test("a completed check cannot shield a new supplement from Stop while its canonical admission save is pending", async () => {
  const initial = JSON.stringify({ verdict: "Explain the constant", correct: [], missed: ["Explain the constant"], next: "Compare at zero", score: [2, 4],
    annotations: [{ quote: "x+1", start: 8, end: 11, kind: "correction", comment: "Explain the constant" }] });
  const server = streamingImageServer();
  let release!: () => void, saving = false;
  const held = new Promise<void>(resolve => { release = resolve; });
  const h = await harness(async payload => {
    if (payload.generationStatus === "incomplete" && payload.revisions?.at(-1)?.supplement === "The new supplement is pending.") {
      saving = true; await held;
    }
    return true;
  });
  let checking!: Promise<void>;
  try {
    await act(async () => { checking = h.api.checkExplain(); }); await waitFor(server.ready);
    await act(async () => { server.delta(initial); server.finish(initial); await checking; });
    await act(async () => { await h.api.beginRevision(); });
    await act(async () => { h.api.setSupplement("The new supplement is pending."); });
    await act(async () => { checking = h.api.checkExplain(); }); await waitFor(() => saving);
    assert.equal(h.api.busy, true); assert.equal(server.requests.length, 1);
    await act(async () => { h.api.stop(); release(); await checking; });
    assert.equal(h.api.busy, false);
    assert.equal(h.api.retryable, false, "the previous completed identity cannot block Stop of the new check");
    assert.equal(server.requests.length, 1, "releasing the real canonical save after Stop never admits a provider");
    const stoppedCheckpoint = h.saved.at(-1)!;
    assert.equal(stoppedCheckpoint.generationStatus, "incomplete");
    assert.equal(stoppedCheckpoint.revisions?.at(-1)?.supplement, "The new supplement is pending.");
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(server.requests.length, 1, "the stale Retry callback cannot restart the cancelled local run");
    const stopped = (await listReplyRecoveries("owner-a", "explain")).find(record => record.replyMessageId === stoppedCheckpoint.session.baseMessageIds?.[1]);
    assert.equal(stopped?.state, "stopped"); assert.equal(stopped?.notAdmitted, true);
    assert.equal(stopped?.cancelAck, undefined, "a never-submitted local checkpoint has no server cancellation receipt");
    const calls = server.transport.calls.length;
    const records = buildExplainHistoryMessages({ question: stoppedCheckpoint.question, explanation: stoppedCheckpoint.explanation,
      feedback: stoppedCheckpoint.feedback, baseMessageIds: stoppedCheckpoint.session.baseMessageIds, revisions: stoppedCheckpoint.revisions,
      revisionId: stoppedCheckpoint.revisionId, generationStatus: stoppedCheckpoint.generationStatus, followUps: stoppedCheckpoint.followUps });
    await act(async () => { await h.api.resume({ ...stoppedCheckpoint.session, subject: "math", explanation: stoppedCheckpoint.explanation,
      feedbackRaw: stoppedCheckpoint.rawFeedback, revisions: stoppedCheckpoint.revisions }, records); });
    assert.equal(h.api.retryable, false, "real canonical restoration still recognizes the never-admitted Stop");
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(server.transport.calls.length, calls, "restoration and stale Retry add no submit, observe or cancel request");
    assert.equal(server.requests.length, 1);
  } finally { release(); h.view.unmount(); server.restore(); }
});

test("Stop during a pending task's recovery save cancels its original job even when navigation finishes first", async () => {
  const initial = JSON.stringify({ verdict: "Explain the constant", correct: [], missed: ["Explain the constant"], next: "Compare at zero", score: [2, 4],
    annotations: [{ quote: "x+1", start: 8, end: 11, kind: "correction", comment: "Explain the constant" }] });
  const server = streamingImageServer();
  let holdSaves = false, saving = false, release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const h = await harness(async payload => {
    if (holdSaves && payload.generationStatus === "incomplete") { saving = true; await held; }
    return true;
  });
  let checking!: Promise<void>;
  const destination = { id: "after-pending-recovery-stop", createdAt: "2026-10-13T00:00:00Z", problem, explanation, feedbackRaw: initial };
  const destinationMessages = [{ id: "destination-user", role: "user", displayText: explanation }, { id: "destination-answer", role: "assistant", displayText: initial }];
  try {
    await act(async () => { checking = h.api.checkExplain(); }); await waitFor(server.ready);
    await act(async () => { server.delta(initial); server.finish(initial); await checking; });
    await act(async () => { await h.api.beginRevision(); });
    await act(async () => { h.api.setSupplement("The old task is still pending."); });
    await act(async () => { checking = h.api.checkExplain(); }); await waitFor(() => server.requests.length === 2);
    const originalJobId = server.requests[1].jobId;
    await act(async () => { await h.api.resume(destination, destinationMessages); await checking; });
    const checkpoint = h.saved.at(-1)!;
    const records = buildExplainHistoryMessages({ question: checkpoint.question, explanation: checkpoint.explanation, feedback: checkpoint.feedback,
      baseMessageIds: checkpoint.session.baseMessageIds, revisions: checkpoint.revisions, revisionId: checkpoint.revisionId,
      generationStatus: checkpoint.generationStatus, followUps: checkpoint.followUps });
    holdSaves = true;
    await act(async () => { await h.api.resume({ ...checkpoint.session, subject: "math", explanation: checkpoint.explanation,
      feedbackRaw: checkpoint.rawFeedback, revisions: checkpoint.revisions }, records); });
    await waitFor(() => saving);
    assert.equal(h.api.busy, true); assert.equal(server.requests.length, 2);
    let navigating!: Promise<void>;
    await act(async () => { h.api.stop(); navigating = h.api.resume(destination, destinationMessages); });
    await act(async () => { release(); await navigating; });
    await waitFor(() => server.transport.jobs.get(originalJobId)?.cancelled === true);
    assert.equal(h.api.sessionId, destination.id);
    assert.equal(h.api.error, "", "the old Stop callback cannot place its notice in the new session");
    assert.equal(server.requests.length, 2);
    const receipt = (await listReplyRecoveries("owner-a", "explain")).find(record => record.jobId === originalJobId);
    assert.equal(receipt?.state, "stopped"); assert.equal(receipt?.notAdmitted, undefined);
    assert.ok(server.transport.calls.some(call => call.path.endsWith("study-reply-cancel") && call.body?.jobId === originalJobId));
    holdSaves = false;
    await act(async () => { await h.api.resume({ ...checkpoint.session, subject: "math", explanation: checkpoint.explanation,
      feedbackRaw: checkpoint.rawFeedback, revisions: checkpoint.revisions }, records); });
    assert.equal(h.api.retryable, false);
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(server.requests.length, 2, "restoring the exact stopped original cannot admit a replacement job");
  } finally { release(); h.view.unmount(); server.restore(); }
});

test("completed legacy prose and quoted mathematical sets remain readable when restored from history", async () => {
  const h = await harness();
  try {
    for (const prose of ["Your line is reasonable. Explain the constant term next.", 'The set is {"correct", "wrong"}. Explain both.']) {
      await act(async () => { await h.api.resume({ id: "legacy-explain-session", createdAt: "2026-10-08T10:00:00.000Z",
        subject: "math", problem, explanation, feedbackRaw: prose }, [
        { id: "legacy-user", role: "user", displayText: explanation },
        { id: "legacy-assistant", role: "assistant", displayText: prose },
      ]); });
      assert.equal(h.api.feedback, prose);
      assert.equal(h.api.checkPreview, null);
      assert.equal(h.api.error, "");
      assert.equal(h.api.retryable, false);
      assert.ok(h.view.find(".msc-feedback-score").textContent?.includes(prose));
      assert.doesNotMatch(h.view.container.textContent || "", protocol);
    }
  } finally { h.view.unmount(); }
});

test("the real first-check stream keeps the R1 drawing state without descriptor JSON, and Stop removes the pending diagram", async () => {
  const server = directServer(); const h = await harness(); let running!: Promise<void>;
  try {
    await act(async () => { running = h.api.checkExplain(); });
    await waitFor(server.ready);
    await act(async () => { server.delta('{"verdict":"<diagram>{'); });
    await waitFor(() => h.api.checkPreview?.text === "<diagram>");
    // The motion on screen holds for at most one 1600ms minimum before the latest (draw) replaces it.
    await waitFor(() => !!h.view.container.querySelector('.msc-thinking-status .msc-bounce[data-motion="draw"]'), 2500);
    assert.ok(h.view.container.querySelector(".msc-diagram-pending"));
    assert.doesNotMatch(h.view.container.textContent || "", protocol);
    await act(async () => { h.api.stop(); await running; });
    await waitFor(() => h.api.error === recoveryCopy.stoppedAfterStart);
    assert.equal(h.api.error, recoveryCopy.stoppedAfterStart);
    assert.equal(h.api.checkPreview?.text, "");
    assert.equal(h.view.container.querySelector(".msc-diagram-pending"), null);
    assert.equal(h.saved.at(-1)!.generationStatus, "incomplete");
  } finally { h.view.unmount(); server.restore(); }
});

for (const interruption of ["format", "stop"] as const) {
  test(`${interruption} recovery clears private state on account change, and the original owner can restore its own checkpoint`, async () => {
    const server = directServer(); const h = await harness(); let running!: Promise<void>;
    try {
      if (interruption === "format") await completed(h, server, malformed);
      else {
        await act(async () => { running = h.api.checkExplain(); });
        await waitFor(server.ready);
        await act(async () => { server.delta('{"verdict":"Check before comparing.'); });
        await act(async () => { h.api.stop(); await running; });
      }
      const checkpoint = h.saved.at(-1)!;
      const previousRetry = h.api.checkExplain;
      await h.switchOwner("owner-b");
      assert.equal(h.api.problem, ""); assert.equal(h.api.text, ""); assert.equal(h.api.feedback, "");
      assert.equal(h.api.images.length, 0); assert.equal(h.api.checkPreview, null); assert.equal(h.api.retryable, false);
      await act(async () => { await previousRetry(); await h.api.checkExplain(); await h.api.followUp("Continue"); });
      assert.equal(server.requests.length, 1, "neither current nor stale Retry sends another owner's explanation");
      assert.ok(h.savedOwners.length > 0);
      assert.ok(h.savedOwners.every(owner => owner === "owner-a"));
      await h.switchOwner("owner-a");
      await restoreCheckpoint(h, checkpoint);
      if (interruption === "format") {
        await completed(h, server, valid, true);
        assertComplete(h);
      } else {
        await act(async () => { await h.api.checkExplain(); });
        assert.equal(server.requests.length, 1);
        assert.equal(h.api.error, recoveryCopy.stopped);
      }
      assert.ok(h.savedOwners.every(owner => owner === "owner-a"));
    } finally { h.view.unmount(); server.restore(); }
  });
}

test("a delayed response after an account switch cannot update or save into the new account", async () => {
  const original = globalThis.fetch; const h = await harness();
  let resolveResponse!: (response: Response) => void; let requests = 0; let running!: Promise<void>;
  globalThis.fetch = wrapDurableStudyFetch(async () => { requests++; return await new Promise<Response>(resolve => { resolveResponse = resolve; }); });
  try {
    await act(async () => { running = h.api.checkExplain(); });
    await waitFor(() => requests === 1);
    await h.switchOwner("owner-b");
    await act(async () => { resolveResponse(Response.json({ text: valid })); await running; });
    assert.equal(h.api.problem, ""); assert.equal(h.api.text, ""); assert.equal(h.api.feedback, "");
    assert.equal(h.api.checkPreview, null); assert.equal(h.api.busy, false); assert.equal(h.api.error, "");
    assert.ok(h.saved.length > 0, "the input checkpoint exists before admission");
    assert.ok(h.saved.every(saved => saved.rawFeedback === ""));
    assert.ok(h.savedOwners.every(owner => owner === "owner-a"), "the late answer cannot save into the new account");
  } finally { h.view.unmount(); globalThis.fetch = original; }
});

for (const boundary of ["save-only", "departure"] as const) {
  test(`a delayed ${boundary} save cannot block or mutate a new owner's request`, async () => {
    const server = directServer(); let saves = 0; let resolveOldSave!: (saved: boolean) => void;
    const h = await harness(async () => {
      saves++;
      if (saves === 1) return false;
      if (saves === 2) return await new Promise<boolean>(resolve => { resolveOldSave = resolve; });
      return true;
    });
    let oldTransition!: Promise<unknown>; let newRun!: Promise<void>;
    const context = (owner: string): Parameters<Api["prepareContext"]>[0] => ({
      problemText: `Owner ${owner} problem`, studentExplanation: `Owner ${owner} explanation`, images: [],
      target: { kind: "wrong", id: `owner-${owner}-problem` }, origin: "wrong-book", subjectKey: "math",
      historyReference: "", stuckPoint: "", historySessionId: "", imageIds: [], source: "local-record", notice: "", imageNotice: "",
    });
    try {
      await completed(h, server, malformed);
      assert.equal(h.api.error, copy.savePartialFailed);
      await act(async () => {
        oldTransition = boundary === "save-only" ? h.api.checkExplain() : h.api.prepareContext(context("A"), "old-context");
      });
      await waitFor(() => saves === 2);
      await h.switchOwner("owner-b");
      await act(async () => { await h.api.prepareContext(context("B"), "owner-b-context"); });
      assert.equal(h.api.problem, "Owner B problem", "an old pending boundary does not block a new owner");
      await act(async () => { newRun = h.api.checkExplain(); });
      await waitFor(() => server.requests.length === 2 && server.ready());
      assert.equal(h.api.busy, true); assert.equal(h.api.error, "");
      await act(async () => { resolveOldSave(false); await oldTransition; });
      assert.equal(h.api.busy, true, "the late old save cannot end the new request");
      assert.equal(h.api.error, "", "the late old save cannot show an old error");
      assert.equal(h.api.problem, "Owner B problem"); assert.equal(h.api.text, "Owner B explanation");
      await act(async () => { server.delta(valid); server.finish(); await newRun; });
      assert.equal(h.api.error, ""); assert.equal(h.api.busy, false);
      assert.equal(h.savedOwners.at(-1), "owner-b");
      assert.equal(h.saved.at(-1)!.explanation, "Owner B explanation");
    } finally { h.view.unmount(); server.restore(); }
  });
}

test("malformed aggregation retries only the aggregate; prefixed chunk findings and validated annotations survive empty chunks", async () => {
  let longText = ""; let plan: { mode: string; segments: unknown[] } | undefined;
  for (let lines = 100_000; lines <= 300_000; lines += 25_000) {
    longText = "I wrote x+1.\n" + "把变化量和常数项分别比较。\n".repeat(lines);
    plan = planExplainCheck({ problem, explanation: longText, historyReference: "", stuckPoint: "", imageCount: 0,
      feedbackInstruction: explainFeedbackInstructionFor("math"), titleInstruction: HISTORY_TITLE_INSTRUCTION });
    if (plan!.mode === "chunked") break;
  }
  assert.equal(plan!.mode, "chunked", "the real planner chooses chunks for this synthetic long explanation");
  const original = globalThis.fetch; const h = await harness();
  let chunks = 0; let aggregates = 0;
  globalThis.fetch = wrapDurableStudyFetch(async (_url, init = {}) => {
    const body = JSON.parse(String(init.body));
    if (!body.stream) {
      chunks++;
      const chunk = chunks === 1 ? { correct: ["Keep units"], missed: ["Check the sign"], annotations: [
        { quote: "x+1", start: 8, end: 11, kind: "correction", comment: "Explain the constant" },
      ] } : { correct: [], missed: [], annotations: [] };
      return Response.json({ text: 'Use {x, y}. ' + JSON.stringify(chunk) });
    }
    aggregates++;
    return Response.json({ text: aggregates === 1 ? malformed : 'Use {x, y}. ' + JSON.stringify({ verdict: "Check the constant", correct: [], missed: [],
      next: "Compare heights", score: [2, 4], annotations: [{ quote: "foreign", start: 0, end: 7, comment: "Do not use", kind: "correction" }] }) });
  }, { stream: body => !body.messages.some((message: any) => (Array.isArray(message.content) ? message.content : [{ text: message.content }])
    .some((block: any) => String(block.text || "").includes(EXPLAIN_CHUNK_FEEDBACK_INSTRUCTION))) });
  try {
    await act(async () => { h.api.setText(longText); });
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(h.api.error, copy.invalidFormat); assert.equal(h.api.feedback, "");
    assert.equal(chunks, plan!.segments.length); assert.equal(aggregates, 1);
    assert.equal(h.api.annotations.length, 0);
    await act(async () => { await h.api.checkExplain(); });
    assert.equal(chunks, plan!.segments.length, "completed chunks are reused without additional requests");
    assert.equal(aggregates, 2);
    const feedback = parseExplainFeedback(h.api.feedback);
    assert.deepEqual(feedback.correct, ["Keep units"]); assert.deepEqual(feedback.missed, ["Check the sign"]);
    assert.deepEqual(feedback.score, { earned: 2, total: 4 });
    assert.equal(h.api.annotations.length, 1);
    assert.equal(h.api.annotations[0].quote, "x+1"); assert.equal(h.api.annotations[0].comment, "Explain the constant");
    assert.equal(h.api.error, ""); assert.equal(h.saved.at(-1)!.generationStatus, undefined);
    assert.doesNotMatch(h.view.container.textContent || "", protocol);
  } finally { h.view.unmount(); globalThis.fetch = original; }
});
