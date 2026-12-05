import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { persistFixtureHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";
import { listReplyRecoveries } from "../src/ai/replyRecoveryStorage.ts";

const vite = await createServer({ cacheDir: "node_modules/.vite-discovery-recovery", server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts");
const { default: useQueue } = await vite.ssrLoadModule("/src/solve/useQuestionQueue.ts");
test.after(() => vite.close());
const image = { mediaType: "image/png", base64: "AQID", dataUrl: "data:image/png;base64,AQID" };
const noop = () => {};
function catalog(count: number) {
  return `<题目列表>${JSON.stringify({ questions: Array.from({ length: count }, (_, i) => ({ number: i + 1, imageIndexes: [1], transcript: `Question ${i + 1}`, hasFigure: false })) })}</题目列表>`;
}
async function waitFor(condition: () => boolean) {
  for (let n = 0; n < 500 && !condition(); n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 3)); });
  assert.ok(condition(), "expected discovery state within 1.5s");
}
async function harness(ownerId: string, onSave?: (payload: any) => Promise<void>) {
  let api: any; let queue: any;
  let currentOwner = ownerId;
  function Probe() {
    queue = useQueue();
    api = useSolve({ accessToken: "offline", user: { id: currentOwner }, refreshSession: async () => ({ access_token: "offline" }), clearSession: noop,
      allFreeMode: true, isAdmin: false, applyUsageResult: noop, setSubscriptionNotice: noop,
      maxImagesThisTurn: 4, subject: "math", defaultSolveSubject: "math", defaultSubject: "math", tab: "solve",
      handleSubjectChange: noop, handleTabChange: noop, problemText: "", setProblemText: noop, chatInput: "", setChatInput: noop,
      setClassificationEditorEntryId: noop, setStopConfirmAction: noop, historyOwnerId: currentOwner, historySessions: [],
      canPersistHistory: () => true, persistHistorySnapshot: async (payload: any) => {
        await onSave?.(payload);
        if (payload.isCurrent && !payload.isCurrent()) return false;
        return persistFixtureHistory(currentOwner, payload.session, payload.messages);
      }, makeSessionId: () => `discovery-${currentOwner}`,
      questionQueue: queue });
    return React.createElement("div", null, queue.pendingQuestions?.map((question: any) => React.createElement("span", { key: question.id }, question.label)), api.conversation.at(-1)?.displayText);
  }
  const view = await mount(() => React.createElement(Probe));
  return { view, get api() { return api; }, get queue() { return queue; }, switchOwner: async (next: string) => { currentOwner = next; await view.rerender(); } };
}

test("completed image discovery reopens its original catalog/source/selection without another generation", async () => {
  const owner = "discovery-many"; const previous = globalThis.fetch; const calls: any[] = [];
  globalThis.fetch = wrapDurableStudyFetch(async (_url, init) => {
    const body = JSON.parse(String(init?.body)); calls.push(body);
    assert.equal(body.phase, "question_extraction");
    return Response.json({ text: catalog(2) });
  }, { stream: false });
  const first = await harness(owner); let second: Awaited<ReturnType<typeof harness>> | undefined;
  try {
    await act(async () => { await first.api.runTurn(null, true, [], { problemImages: [image], apiProblemImages: [image] }); });
    assert.equal(first.queue.pendingQuestions.length, 2);
    await act(async () => { first.queue.setSelectedQuestionIds([first.queue.pendingQuestions[1].id]); });
    await waitFor(() => first.queue.selectedQuestionIds.length === 1);
    for (let n = 0; n < 100; n++) {
      const record = (await listReplyRecoveries(owner, "solve"))[0];
      if (record.snapshot.queue?.selectedIds?.length) break;
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    first.view.unmount();
    second = await harness(owner);
    await waitFor(() => second!.queue.pendingQuestions?.length === 2);
    assert.deepEqual(second.queue.source.images, [image]);
    assert.deepEqual(second.queue.selectedQuestionIds, [second.queue.pendingQuestions[1].id]);
    assert.equal(calls.length, 1);
    await act(async () => { await second!.api.resetSolve(); });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal((await listReplyRecoveries(owner, "solve"))[0].state, "saved", "explicit queue reset retires the discovery continuation");
  } finally { second?.view.unmount(); globalThis.fetch = previous; }
});

test("hard boundary after single discovery and before successor admission keeps one stable successor identity", async () => {
  const owner = "discovery-one"; const previous = globalThis.fetch; const calls: any[] = [];
  globalThis.fetch = wrapDurableStudyFetch(async (_url, init) => {
    const body = JSON.parse(String(init?.body)); calls.push(body);
    return Response.json({ text: body.phase === "question_extraction" ? catalog(1) : "Original guided answer" });
  }, { stream: false });
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let successorSaving = false;
  const first = await harness(owner, async payload => { if (String(payload.session.id).startsWith("session-follow-")) { successorSaving = true; await held; } });
  let sending!: Promise<void>; let second: Awaited<ReturnType<typeof harness>> | undefined;
  try {
    await act(async () => { sending = first.api.runTurn(null, true, [], { problemImages: [image], apiProblemImages: [image] }); });
    await waitFor(() => successorSaving);
    const predecessor = (await listReplyRecoveries(owner, "solve"))[0];
    assert.equal(predecessor.kind, "discovery"); assert.equal(predecessor.state, "complete");
    assert.equal(calls.length, 1, "successor provider has not been admitted before its history save");
    first.view.unmount(); release(); await sending;
    second = await harness(owner);
    await waitFor(() => second!.api.conversation.at(-1)?.displayText === "Original guided answer" && !second!.api.aiBusy);
    assert.equal(calls.length, 2); assert.equal(calls.filter(call => call.phase === "question_extraction").length, 1);
    let successor = (await listReplyRecoveries(owner, "solve")).find(record => record.kind === "reply")!;
    for (let n = 0; n < 500 && successor.state !== "saved"; n++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 3)); });
      successor = (await listReplyRecoveries(owner, "solve")).find(record => record.kind === "reply")!;
    }
    assert.equal(successor.sessionId, `session-follow-${predecessor.sessionId}`);
    assert.equal(successor.studentMessageId, `msg-follow-${predecessor.sessionId}`);
    assert.equal(successor.state, "saved");
  } finally { release(); second?.view.unmount(); globalThis.fetch = previous; }
});

test("account switch clears the former catalog and preserves each owner's durable selection and source", async () => {
  const ownerA = "discovery-owner-a", ownerB = "discovery-owner-b";
  const previous = globalThis.fetch; let providerCalls = 0;
  const imageB = { ...image, base64: "BAUG", dataUrl: "data:image/png;base64,BAUG" };
  globalThis.fetch = wrapDurableStudyFetch(async () => { providerCalls++; return Response.json({ text: catalog(2) }); }, { stream: false });
  let firstB: Awaited<ReturnType<typeof harness>> | undefined;
  let current: Awaited<ReturnType<typeof harness>> | undefined;
  try {
    firstB = await harness(ownerB);
    await act(async () => { await firstB!.api.runTurn(null, true, [], { problemImages: [imageB], apiProblemImages: [imageB] }); });
    const selectedB = firstB.queue.pendingQuestions[1].id;
    await act(async () => firstB!.queue.setSelectedQuestionIds([selectedB]));
    for (let n = 0; n < 100 && !(await listReplyRecoveries(ownerB))[0].snapshot.queue?.selectedIds?.length; n++) await new Promise(resolve => setTimeout(resolve, 2));
    firstB.view.unmount(); firstB = undefined;
    current = await harness(ownerA);
    await act(async () => { await current!.api.runTurn(null, true, [], { problemImages: [image], apiProblemImages: [image] }); });
    const selectedA = current.queue.pendingQuestions[0].id;
    await act(async () => current!.queue.setSelectedQuestionIds([selectedA]));
    assert.equal(current.queue.source.images[0].base64, image.base64);
    await current.switchOwner(ownerB);
    await waitFor(() => current!.queue.source.images[0]?.base64 === imageB.base64);
    assert.deepEqual(current.queue.selectedQuestionIds, [selectedB]);
    assert.equal(providerCalls, 2, "switching owners only replays B's existing receipt");
    const a = (await listReplyRecoveries(ownerA))[0];
    const b = (await listReplyRecoveries(ownerB))[0];
    assert.equal(a.state, "complete"); assert.equal(b.state, "complete");
    assert.equal(a.snapshot.requestOptions.questionQueueSource.images[0].base64, image.base64);
    assert.equal(b.snapshot.requestOptions.questionQueueSource.images[0].base64, imageB.base64);
    assert.deepEqual(b.snapshot.queue.selectedIds, [selectedB], "A's old React queue cannot overwrite B's selection");
  } finally { firstB?.view.unmount(); current?.view.unmount(); globalThis.fetch = previous; }
});
