import test from "node:test";
import assert from "node:assert/strict";
import React, { act, useState } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { createStudyAnswerText } from "../shared/studyAnswerText.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { wrapDurableStudyFetch, persistFixtureHistory } from "./support-durable-study.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts");
const { ChatMessages, ChatComposer } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
test.after(() => vite.close());

const noop = () => {};
const image = { mediaType: "image/png", base64: "AQID", dataUrl: "data:image/png;base64,AQID" };
const session = { id: "metadata-regression", createdAt: "2026-10-10T00:00:00Z", title: "Compare x", subject: "math", problem: "x<2", hadImage: false };
const initial = [
  { id: "question", role: "user", displayText: "x<2", apiContent: "x<2", imageDataUrls: [] },
  { id: "first-answer", role: "assistant", displayText: "Compare the signs.", apiContent: "Compare the signs.", imageDataUrls: [] },
];
const visibleAnswer = "先比较 $x<2$ 与 $y>0$。";
// Transcribed screenshot sample: the opening tag contains an extra double quote.
const screenshotMarker = '<node-evaluation">{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>';
const screenshotReply = `${screenshotMarker}\n${visibleAnswer}`;
const internalFields = /<\s*\/?\s*node-|node-evaluation|schemaVersion|"source"|"verdict"/i;

type RequestMessage = { role: string; content: unknown };
type RequestPayload = { requestKey?: string; jobId?: string; stream?: boolean; messages: RequestMessage[] };
type Channel = {
  id: string;
  image: boolean;
  raw: string;
  status: "queued" | "running" | "succeeded" | "failed";
  controller?: ReadableStreamDefaultController<Uint8Array>;
  projection: ReturnType<typeof createStudyAnswerText>;
};

/** Only in-memory API responses: unknown routes fail instead of reaching the network.
 * Image jobs match the production contract: projected deltas + unmodified done.result.
 */
function remote() {
  const originalFetch = globalThis.fetch;
  const requests: RequestPayload[] = [];
  const channels: Channel[] = [];
  let jsonReply: string | null = null;
  const response = (channel: Channel) => ({ content: [{ type: "text", text: channel.raw }], usage: { remaining: 1 } });
  const emitEvent = (channel: Channel, event: string, value: unknown) => {
    channel.controller!.enqueue(new TextEncoder().encode(encodeSseEvent(event, value)));
  };
  const open = (channel: Channel) => {
    channel.status = "running";
    channels.push(channel);
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) { channel.controller = controller; emitEvent(channel, "start", { requestId: channel.id }); },
    }), { headers: { "Content-Type": "text/event-stream" } });
  };
  const transport = wrapDurableStudyFetch(async (input, init = {}) => {
    const url = new URL(String(input), "http://localhost");
    if (init.method === "POST") {
      const payload = JSON.parse(String(init.body)) as RequestPayload;
      requests.push(payload);
      assert.equal(payload.stream, true);
      if (url.pathname === "/api/ask-claude") {
        if (jsonReply !== null) return Response.json({ content: [{ type: "text", text: jsonReply }] });
        const hasImages = payload.messages.some(message => Array.isArray(message.content) && message.content.some(block => block.type === "image"));
        return open({ id: payload.jobId || payload.requestKey!, image: hasImages, raw: "", status: "queued", projection: createStudyAnswerText() });
      }
    }
    assert.fail(`unexpected fixture provider route: ${url.pathname}`);
  }, { preserveWhitespace: true });
  globalThis.fetch = transport;
  return {
    requests, channels, jobs: transport.jobs, transport,
    get current() { return channels.at(-1)!; },
    setJsonReply(reply: string) { jsonReply = reply; },
    emit(text: string) {
      const channel = channels.at(-1)!;
      channel.raw += text;
      const delta = channel.image ? channel.projection.push(text) : text;
      if (delta) emitEvent(channel, "delta", { text: delta });
    },
    finish() {
      const channel = channels.at(-1)!;
      if (channel.image) {
        const tail = channel.projection.finish();
        if (tail) emitEvent(channel, "delta", { text: tail });
      }
      channel.status = "succeeded";
      emitEvent(channel, "done", { finishReason: "stop", result: response(channel) });
      channel.controller!.close();
    },
    fail() {
      const channel = channels.at(-1)!;
      emitEvent(channel, "error", { code: "provider_network_error" });
      channel.controller!.close();
    },
    dropObservers() { for (const job of transport.jobs.values()) { for (const observer of job.observers) observer.close(); job.observers.clear(); } },
    recoverImageResult(raw: string) {
      const channel = channels.at(-1)!; assert.ok(channel.image); channel.raw = raw; channel.status = "succeeded";
      emitEvent(channel, "done", { finishReason: "stop", result: response(channel) }); channel.controller!.close();
    },
    restore() { globalThis.fetch = originalFetch; },
  };
}

async function waitFor(condition: () => boolean) {
  for (let attempt = 0; attempt < 1500 && !condition(); attempt += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
  assert.ok(condition(), "expected mounted state within 3s");
}

async function deliver(remoteApi: ReturnType<typeof remote>, parts: string[], check: () => void) {
  for (const part of parts) {
    // Wait beyond the real client's 40ms UI buffer, so each tested prefix is
    // observable in React instead of accidentally passing through coalescing.
    await act(async () => { remoteApi.emit(part); await new Promise(resolve => setTimeout(resolve, 50)); });
    check();
  }
}

type SavedSnapshot = { session: Record<string, any>; messages: any[]; records: ReturnType<typeof buildHistoryMessageRecords> };
let ownerCount = 0;
async function harness({ messages = initial, hadImage = false, save = async () => true }: {
  messages?: any[];
  hadImage?: boolean;
  save?: (snapshot: SavedSnapshot) => Promise<boolean>;
} = {}) {
  let api: any;
  const ownerId = `metadata-owner-${++ownerCount}`;
  let setInput!: (value: string) => void;
  const pending: Promise<void>[] = [];
  const writes: SavedSnapshot[] = [];
  const persisted: SavedSnapshot[] = [];
  let pendingSaves = 0;
  const persist = async (payload: any) => {
    const snapshot = { session: { ...payload.session }, messages: structuredClone(payload.messages),
      records: buildHistoryMessageRecords(payload.messages, { persistedMessageImageIds: payload.session.persistedMessageImageIds }) };
    writes.push(snapshot);
    pendingSaves++;
    try {
      if (!await save(snapshot)) return false;
      const saved = await persistFixtureHistory(ownerId, payload.session, snapshot.records);
      persisted.push(snapshot);
      return saved;
    } finally { pendingSaves--; }
  };
  function Probe() {
    const [input, updateInput] = useState("");
    setInput = updateInput;
    api = useSolve({
      accessToken: "metadata-test-token", user: { id: ownerId }, refreshSession: async () => ({ access_token: "metadata-test-token" }), clearSession: noop,
      allFreeMode: true, isAdmin: false, applyUsageResult: noop, setSubscriptionNotice: noop,
      maxImagesThisTurn: 4, subject: "math", defaultSolveSubject: "math", defaultSubject: "math", tab: "solve",
      handleSubjectChange: noop, handleTabChange: noop, problemText: "x<2", setProblemText: noop, chatInput: input, setChatInput: updateInput,
      setClassificationEditorEntryId: noop, setStopConfirmAction: noop, historyOwnerId: ownerId, historySessions: [],
      canPersistHistory: () => true, persistHistorySnapshot: persist, makeSessionId: () => "metadata-new-session",
      questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
    });
    return React.createElement(React.Fragment, null,
      React.createElement(ChatMessages, { conversation: api.conversation, aiBusy: api.aiBusy, transcriptMode: "solve", statusPool: "solve",
        sessionId: session.id, apiError: api.apiError, retryContext: api.retryContext, solveThinkingPhase: api.solveThinkingPhase,
        thinkingStartedAt: api.thinkingStartedAt, onRetry: () => { pending.push(api.retryAssistantReply()); },
        MathText: ({ text }: { text: string }) => React.createElement("span", null, text) }),
      React.createElement(ChatComposer, { canUploadImages: true, chatInput: input, setChatInput: updateInput, chatImages: api.chatImages, maxImagesThisTurn: 4,
        aiBusy: api.aiBusy, onSelectImages: noop, onSend: () => { pending.push(api.runTurn(input, false, api.chatImages)); },
        onStop: () => api.stopSolveGeneration(), VoiceInputButton: () => null }));
  }
  const view = await mount(() => React.createElement(Probe));
  const resume = async (restoredMessages = messages, currentSession = { ...session, hadImage }) => {
    await act(async () => { await api.resumeHistorySession(currentSession, restoredMessages, {}); });
  };
  await persistFixtureHistory(ownerId, { ...session, hadImage }, buildHistoryMessageRecords(messages));
  await resume();
  return {
    view, writes, persisted, pending, resume, pendingSaves: () => pendingSaves,
    get api() { return api; },
    messages: () => api.conversation as any[],
    send: async (text = "我继续比较", images: typeof image[] = []) => {
      let sending!: Promise<void>;
      await act(async () => { sending = api.runTurn(text, false, images); });
      return { sending };
    },
    enter: async (text: string) => { await act(async () => { setInput(text); }); },
    stop: async (sending: Promise<void>) => { await act(async () => { api.stopSolveGeneration(); await sending; }); },
  };
}

function assertAssistantClean(app: Awaited<ReturnType<typeof harness>>) {
  for (const message of app.messages().filter(message => message.role === "assistant")) {
    assert.doesNotMatch(String(message.displayText), internalFields);
    assert.doesNotMatch(String(message.apiContent), internalFields);
    const rendered = app.view.container.querySelector(`[data-study-message-id="${message.id}"]`);
    if (rendered) assert.doesNotMatch(rendered.textContent || "", internalFields);
  }
}

function assertSavedClean(snapshot: SavedSnapshot) {
  for (const message of snapshot.records.filter(message => message.role === "assistant")) assert.doesNotMatch(message.displayText, internalFields);
}

const screenshotParts = ['<', 'node-', 'evaluation', '"', '>', '{"schemaVersion":1,', '"source":"ai",', '"verdict":"stuck"}', '</node-', 'evaluation>', `\n${visibleAnswer}`];

test("mounted solve text: screenshot marker never appears at observed stream prefixes, completion, or save", async () => {
  const remoteApi = remote(); const app = await harness();
  try {
    const { sending } = await app.send();
    await waitFor(() => remoteApi.channels.length === 1);
    await deliver(remoteApi, screenshotParts, () => assertAssistantClean(app));
    await act(async () => { remoteApi.finish(); await sending; });
    assertAssistantClean(app);
    assert.equal(app.messages().at(-1).displayText, visibleAnswer);
    assert.equal(app.messages().at(-1).apiContent, visibleAnswer);
    assert.equal(app.messages().at(-1).evaluation, undefined, "tolerant hiding cannot promote malformed syntax into node evidence");
    assertSavedClean(app.writes.at(-1)!);
    assert.equal(app.writes.at(-1)!.records.at(-1)!.displayText, visibleAnswer);
  } finally { app.view.unmount(); remoteApi.restore(); }
});

for (const imageSource of ["history", "current turn"] as const) {
  test(`mounted solve ${imageSource} image: projected stream and raw final both hide screenshot metadata without removing image evidence`, async () => {
    const history = imageSource === "history" ? [{ ...initial[0], imageObjects: [image], imageDataUrls: [image.dataUrl],
      apiContent: [{ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } }, { type: "text", text: initial[0].displayText }] }, initial[1]] : initial;
    const remoteApi = remote(); const app = await harness({ messages: history, hadImage: imageSource === "history" });
    try {
      const { sending } = await app.send("这是我的下一步", imageSource === "current turn" ? [image] : []);
      await waitFor(() => remoteApi.channels.length === 1);
      await deliver(remoteApi, screenshotParts, () => assertAssistantClean(app));
      const submitted = remoteApi.requests[0];
      const imageMessage = imageSource === "history" ? submitted.messages[0] : submitted.messages.at(-1)!;
      assert.ok(Array.isArray(imageMessage.content) && imageMessage.content.some(block => block.type === "image" && block.source.data === image.base64));
      await act(async () => { remoteApi.finish(); await sending; });
      assertAssistantClean(app);
      assert.equal(remoteApi.current.raw, screenshotReply);
      assert.equal(app.messages().at(-1).displayText, visibleAnswer);
      assert.equal(app.messages().at(-1).evaluation, undefined);
      assertSavedClean(app.writes.at(-1)!);
      assert.equal(remoteApi.channels.length, 1);
    } finally { app.view.unmount(); remoteApi.restore(); }
  });
}

for (const interruption of ["stop", "observer loss"] as const) {
  test(`mounted solve text ${interruption}: truncated metadata stays hidden and the original task is never re-generated`, async () => {
    const remoteApi = remote(); const app = await harness();
    const partial = "先检查 $0<x<2$。";
    try {
      const { sending } = await app.send();
      await waitFor(() => remoteApi.channels.length === 1);
      await deliver(remoteApi, interruption === "stop" ? [partial, '\n<node-']
        : [partial, '\n<node-evaluation">', '{"schemaVersion":1,"source":"ai","verdict":"stu'], () => assertAssistantClean(app));
      const answerId = app.messages().at(-1).id;
      const studentId = app.messages().at(-2).id;
      if (interruption === "stop") await app.stop(sending);
      else await act(async () => { remoteApi.dropObservers(); });
      assert.equal(app.api.aiBusy, interruption !== "stop");
      assert.equal(app.messages().at(-1).displayText, partial);
      if (interruption === "stop") assert.equal(app.messages().at(-1).generationStatus, "incomplete");
      assert.equal(app.messages().at(-1).evaluation, undefined);
      assertAssistantClean(app); assertSavedClean(app.writes.at(-1)!);
      if (interruption === "stop") {
        await act(async () => { await app.api.retryAssistantReply(); });
        assert.equal(remoteApi.requests.length, 1, "Stop is a permanent tombstone, not a second generation request");
        await act(async () => { remoteApi.finish(); });
        assert.equal(app.messages().at(-1).displayText, partial);
        assert.equal(app.messages().at(-1).generationStatus, "incomplete");
        assert.equal(app.messages().at(-1).id, answerId);
        assert.equal(app.messages().filter(message => message.id === studentId).length, 1);
        return;
      }
      await waitFor(() => remoteApi.transport.calls.filter(call => call.path.includes("study-reply-stream")).length === 2);
      // The actual error/retry control disappears once retry begins, so a
      // second click after React has applied busy state has no retry target.
      assert.equal(app.view.container.querySelector(".msc-ai-error button"), null);
      assert.equal(remoteApi.requests.length, 1);
      assert.equal(remoteApi.channels.length, 1, "a reconnect creates only an observer, never another provider stream");
      await deliver(remoteApi, ['ck"}</node-evaluation>\n' + visibleAnswer], () => assertAssistantClean(app));
      await act(async () => { remoteApi.finish(); await sending; });
      assert.equal(app.messages().at(-1).id, answerId);
      assert.equal(app.messages().filter(message => message.id === studentId).length, 1);
      assert.equal(app.messages().filter(message => message.id === answerId).length, 1);
      assert.equal(app.messages().at(-1).displayText, partial + "\n\n" + visibleAnswer, "the same task retains the original line breaks around hidden metadata");
      assert.equal(app.messages().at(-1).generationStatus, undefined);
      assertAssistantClean(app); assertSavedClean(app.writes.at(-1)!);
    } finally { app.view.unmount(); remoteApi.restore(); }
  });
}

for (const interruption of ["stop", "observer loss"] as const) {
test(`mounted solve image ${interruption}: reopening preserves its identity and ${interruption === "stop" ? "rejects" : "recovers"} the original late result`, async () => {
  const remoteApi = remote(); const app = await harness();
  const partial = "先检查 $0<x<2$。";
  try {
    const { sending } = await app.send("看我的图片步骤", [image]);
    await waitFor(() => remoteApi.channels.length === 1);
    await deliver(remoteApi, [partial, '\n<node-evaluation">{"schemaVersion":1,"source":"ai","verdict":"stu'], () => assertAssistantClean(app));
    const answerId = app.messages().at(-1).id;
    if (interruption === "stop") await app.stop(sending);
    else {
      await act(async () => { remoteApi.dropObservers(); });
      await app.resume(app.messages(), { ...session, hadImage: true });
      await sending;
    }
    const saved = app.writes.at(-1)!;
    assertSavedClean(saved); assert.equal(saved.records.at(-1)!.displayText, partial);
    const withImages = buildHistoryMessageRecords(saved.messages, { persistedMessageImageIds: { 2: ["turn-image"] } });
    const restored = await restoreHistoryMessages({ ...saved.session, messages: withImages }, {
      getImage: async id => { assert.equal(id, "turn-image"); return { blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }) }; },
      readImage: async () => image,
    });
    await app.resume(restored, saved.session as typeof session);
    assertAssistantClean(app);
    remoteApi.recoverImageResult(screenshotReply);
    await act(async () => { await app.api.retryAssistantReply(); });
    if (interruption === "observer loss") await waitFor(() => !app.api.aiBusy && app.messages().at(-1).displayText === visibleAnswer);
    assert.equal(remoteApi.channels.length, 1, "retry reads the original durable result instead of regenerating");
    assert.equal(new Set(remoteApi.requests.map(request => request.jobId)).size, 1);
    assert.equal(app.messages().at(-1).id, answerId);
    assert.equal(app.messages().at(-1).displayText, interruption === "stop" ? partial : visibleAnswer);
    assert.equal(app.messages().at(-1).generationStatus, interruption === "stop" ? "incomplete" : undefined);
    assert.equal(app.messages().at(-1).evaluation, undefined);
    assertAssistantClean(app); assertSavedClean(app.writes.at(-1)!);
  } finally { app.view.unmount(); remoteApi.restore(); }
});
}

test("mounted solve save failure: cleaned final stays visible; storage-only retry retains it without a model request", async () => {
  const remoteApi = remote(); let rejectSave = true;
  const app = await harness({ save: async snapshot => !(rejectSave && snapshot.records.at(-1)?.role === "assistant" && snapshot.records.at(-1)?.displayText === visibleAnswer) });
  try {
    const { sending } = await app.send(); await waitFor(() => remoteApi.channels.length === 1);
    await act(async () => { remoteApi.emit(screenshotReply); remoteApi.finish(); await sending; });
    assert.ok(app.api.retryContext?.save);
    assert.equal(app.messages().at(-1).displayText, visibleAnswer);
    assertAssistantClean(app); assertSavedClean(app.writes.at(-1)!);
    const requestCount = remoteApi.requests.length;
    rejectSave = false;
    await waitFor(() => !app.api.aiBusy && app.pendingSaves() === 0 && Boolean(app.api.retryContext?.save));
    const retryCount = app.pending.length;
    await app.view.click(".msc-ai-error button");
    assert.equal(app.pending.length, retryCount + 1, "the rendered retry control must register its persistence promise");
    await act(async () => { await Promise.all(app.pending); });
    await waitFor(() => app.pendingSaves() === 0 && !app.api.aiBusy && app.api.retryContext === null && app.api.apiError === "");
    assert.equal(remoteApi.requests.length, requestCount);
    assert.equal(app.api.apiError, "");
    assert.equal(app.api.retryContext, null);
    assert.equal(app.persisted.at(-1)!.records.at(-1)!.displayText, visibleAnswer, "retry completes the real IndexedDB write before retiring its save context");
    assertAssistantClean(app); assertSavedClean(app.writes.at(-1)!);
  } finally { app.view.unmount(); remoteApi.restore(); }
});

test("mounted solve old history: assistant cleanup survives reopen/save/next image request while literal user protocol text is untouched", async () => {
  const remoteApi = remote();
  const userText = `Explain this literal token: ${screenshotMarker}; $x<2$.`;
  const stored = { ...session, hadImage: true, messages: [
    { id: "old-user", role: "user", displayText: userText, imageIds: ["old-image"] },
    { id: "old-assistant", role: "assistant", displayText: screenshotReply },
  ] };
  const restored = await restoreHistoryMessages(stored, {
    getImage: async id => { assert.equal(id, "old-image"); return { blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }) }; },
    readImage: async () => image,
  });
  const app = await harness({ messages: restored, hadImage: true });
  try {
    assert.equal(app.messages()[0].displayText, userText);
    assert.equal((app.messages()[0].apiContent as any[]).find(block => block.type === "text").text, userText);
    assert.equal(app.messages()[1].displayText.trim(), visibleAnswer);
    assert.equal(app.messages()[1].apiContent.trim(), visibleAnswer);
    assertAssistantClean(app);
    const { sending } = await app.send("我再试一次", [image]);
    await waitFor(() => remoteApi.channels.length === 1);
    const assistantHistory = remoteApi.requests[0].messages.filter(message => message.role === "assistant");
    assert.equal(assistantHistory.length, 1);
    assert.equal(String(assistantHistory[0].content).trim(), visibleAnswer);
    assert.equal((remoteApi.requests[0].messages[0].content as any[]).find(block => block.type === "text").text, userText);
    await act(async () => { remoteApi.emit(screenshotReply); remoteApi.finish(); await sending; });
    const saved = app.writes.at(-1)!;
    assertSavedClean(saved); assert.equal(saved.records[0].displayText, userText);
    const reopened = await restoreHistoryMessages({ ...saved.session, messages: saved.records }, { getImage: async () => null, readImage: async () => assert.fail("no persisted image refs") });
    await app.resume(reopened, saved.session as typeof session);
    assertAssistantClean(app); assert.equal(app.messages()[0].displayText, userText);
    assert.equal(app.messages().at(-1).displayText, visibleAnswer);
  } finally { app.view.unmount(); remoteApi.restore(); }
});

test("mounted solve legacy JSON final: only one standard valid marker can bind evaluation to this turn", async () => {
  const cases = [
    { name: "valid", metadata: '{"schemaVersion":1,"source":"ai","verdict":"got_it"}', accepted: true },
    { name: "wrong target", metadata: '{"schemaVersion":1,"source":"ai","targetMessageId":"question","verdict":"got_it"}', accepted: false },
    { name: "wrong schema", metadata: '{"schemaVersion":2,"source":"ai","verdict":"got_it"}', accepted: false },
    { name: "bad JSON", metadata: '{"schemaVersion":1,"source":"ai","verdict":}', accepted: false },
    { name: "duplicate", metadata: '{"schemaVersion":1,"source":"ai","verdict":"got_it"}', accepted: false, duplicate: true },
  ];
  for (const scenario of cases) {
    const marker = `<node-evaluation>${scenario.metadata}</node-evaluation>`;
    const remoteApi = remote(); remoteApi.setJsonReply(`${marker}${scenario.duplicate ? marker : ""}\n${visibleAnswer}`);
    const app = await harness();
    try {
      const { sending } = await app.send(); await act(async () => { await sending; });
      assertAssistantClean(app); assertSavedClean(app.writes.at(-1)!);
      const answer = app.messages().at(-1);
      assert.equal(answer.displayText, visibleAnswer, scenario.name);
      if (scenario.accepted) {
        assert.equal(answer.evaluation.verdict, "got_it");
        assert.equal(answer.evaluation.targetMessageId, app.messages().at(-2).id);
        assert.notEqual(answer.evaluation.targetMessageId, "question");
      } else assert.equal(answer.evaluation, undefined, scenario.name);
    } finally { app.view.unmount(); remoteApi.restore(); }
  }
});

test("mounted solve composer: repeated Enter while generating cannot resubmit or expose malformed metadata", async () => {
  const remoteApi = remote(); const app = await harness();
  try {
    await app.enter("我继续比较");
    await app.view.click(".msc-chat-send");
    await waitFor(() => remoteApi.channels.length === 1);
    await act(async () => {
      for (let count = 0; count < 3; count += 1) app.view.find("textarea").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await deliver(remoteApi, screenshotParts, () => assertAssistantClean(app));
    await act(async () => { remoteApi.finish(); await Promise.all(app.pending); });
    assert.equal(remoteApi.requests.length, 1);
    assert.equal(app.messages().filter(message => message.role === "user" && message.displayText === "我继续比较").length, 1);
    assert.equal(app.messages().at(-1).displayText, visibleAnswer);
    assertAssistantClean(app); assertSavedClean(app.writes.at(-1)!);
  } finally { app.view.unmount(); remoteApi.restore(); }
});
