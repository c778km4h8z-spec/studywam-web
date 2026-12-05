import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import "./support-durable-study.ts";

// 老师工具在对话 hook 里的接线：事件进等待区和回答下方、「好，开始」带令牌发出、书本模式下一轮生效。
// 离线：流是本地替身，不调真实模型。
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: useChat } = await vite.ssrLoadModule("/src/chat/useChatThread.ts");
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts");
const store = await vite.ssrLoadModule("/src/teacherTools/teacherTurnStore.ts");
const { statusPhraseFor } = await vite.ssrLoadModule("/src/ui/statusPhrases.ts");
const { teacherToolsCopy } = await vite.ssrLoadModule("/src/copy/teacherTools.ts");
test.after(() => vite.close());

const noop = () => {};
const token = "eyJ2IjoxfQ.signed-offer-token";
const enc = (event: string, data: unknown) => new TextEncoder().encode(encodeSseEvent(event, data));

function streamServer() {
  const original = globalThis.fetch;
  const requests: any[] = [];
  const channels: ReadableStreamDefaultController<Uint8Array>[] = [];
  const state = { failNext: false };
  globalThis.fetch = (async (_input: unknown, init: RequestInit = {}) => {
    requests.push(JSON.parse(String(init.body)));
    if (state.failNext) { state.failNext = false; return Response.json({ error: "temporarily unavailable" }, { status: 500 }); }
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) { channels.push(controller); controller.enqueue(enc("start", { requestId: `req-${requests.length}` })); },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }) as typeof fetch;
  const current = () => channels.at(-1)!;
  return {
    requests, channels, state,
    emit: (event: string, data: unknown) => current().enqueue(enc(event, data)),
    finish(text = "好的。") {
      current().enqueue(enc("delta", { text }));
      current().enqueue(enc("done", { finishReason: "stop" }));
      current().close();
    },
    restore() { globalThis.fetch = original; },
  };
}

async function waitFor(condition: () => boolean) {
  for (let n = 0; n < 1500 && !condition(); n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
  assert.ok(condition(), "expected hook state within 3s");
}

let ownerCount = 0;
async function chatHarness(options: { notebook?: boolean } = {}) {
  let api: any;
  const ownerId = `teacher-tool-owner-${++ownerCount}`;
  const deps = {
    accessToken: "offline-token", historyOwnerId: ownerId, refreshSession: async () => ({ access_token: "offline-token" }), clearSession: noop,
    authSessionMessage: "expired", applyUsageResult: noop, makeSessionId: () => `teacher-chat-${ownerId}`, canPersistHistory: () => false,
    notebookStudyEnabled: Boolean(options.notebook), notebookAuth: { ownerId, currentOwnerId: () => ownerId },
    getNotebookContext: (selection: any) => ({ notebookId: selection.notebookId, studyMode: selection.studyMode, l1: "context" }),
  };
  function Probe() { api = useChat(deps); return null; }
  const view = await mount(() => React.createElement(Probe));
  return { view, get api() { return api; } };
}

const lastAssistantId = (api: any) => api.conversation.findLast((message: any) => message.role === "assistant").id as string;

test("chat: events reach the waiting area and the buttons, and none of it is stored or sent back as history", async () => {
  store.resetTeacherTurns();
  window.localStorage.clear();
  const server = streamServer();
  const app = await chatHarness();
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.send("帮我看看哪里最薄弱"); });
    await waitFor(() => server.channels.length === 1);
    await act(async () => { server.emit("teacherTool", { status: "running", kind: "insight" }); });
    await waitFor(() => app.api.phase === "teacherTool:insight");
    assert.equal(statusPhraseFor("chat", app.api.phase), "正在分析薄弱点…");
    await act(async () => { server.emit("teacherTool", { status: "done", kind: "insight" }); });
    await waitFor(() => app.api.phase === "reasoning");
    await act(async () => {
      server.emit("offer", { token, action: "generate_practice", costPoints: 5 });
      server.emit("followUp", { items: [{ kind: "open_report" }] });
      server.emit("followUp", { items: [{ kind: "open_report" }, { kind: "open_cards" }] });
      server.emit("placement", { notebookId: "book-1", studyMode: "review" });
    });
    await act(async () => { server.finish("我可以帮你出一组练习，要开始吗？"); await sending; });
    const id = lastAssistantId(app.api);
    const turn = store.getTeacherTurn(id);
    assert.deepEqual(turn.offer, { token, action: "generate_practice", costPoints: 5, state: "open" });
    assert.deepEqual(turn.followUps, [{ kind: "open_report" }, { kind: "open_cards" }]);
    assert.equal(turn.placement, null, "this chat is not bound to that notebook, so no mode line");
    // 只在内存里：对话记录、请求、本地存储里都找不到令牌和事件名。
    const stored = JSON.stringify(app.api.conversation);
    assert.doesNotMatch(stored, /eyJ2|teacherTool|followUp|costPoints/);
    for (let index = 0; index < window.localStorage.length; index += 1) assert.doesNotMatch(String(window.localStorage.getItem(window.localStorage.key(index)!)), /eyJ2/);
    assert.equal(Object.hasOwn(server.requests[0], "toolConsent"), false);
  } finally { app.view.unmount(); server.restore(); }
});

test("chat: OK sends one visible message with the token, keeps the draft, and a retry sends the same token", async () => {
  store.resetTeacherTurns();
  const server = streamServer();
  const app = await chatHarness();
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.send("帮我出练习"); });
    await waitFor(() => server.channels.length === 1);
    await act(async () => { server.emit("offer", { token, action: "generate_practice", costPoints: 5 }); server.finish("要开始吗？"); await sending; });
    const offeredId = lastAssistantId(app.api);
    assert.equal(store.getTeacherTurn(offeredId).offer.token, token);

    await act(async () => { app.api.setInput("我刚打了一半的话"); });
    server.state.failNext = true;
    await act(async () => { sending = app.api.send(teacherToolsCopy.consentMessage, undefined, { toolConsent: { token } }); });
    await waitFor(() => server.requests.length === 2);
    assert.deepEqual(server.requests[1].toolConsent, { token });
    const consentMessage = app.api.conversation.findLast((message: any) => message.role === "user");
    assert.equal(consentMessage.displayText, "好，开始吧");
    assert.equal(app.api.input, "我刚打了一半的话", "pressing a button does not eat what the student is typing");
    // 请求失败后重试：同一个令牌再带一次（服务端按令牌里的随机数去重，不会重复扣）。
    await act(async () => { await sending; });
    await waitFor(() => Boolean(app.api.retryContext));
    await act(async () => { sending = app.api.retry(); });
    await waitFor(() => server.channels.length === 2);
    assert.deepEqual(server.requests[2].toolConsent, { token });
    await act(async () => { server.finish("已经开始生成。"); await sending; });
    assert.equal(app.api.retryContext, null);
  } finally { app.view.unmount(); server.restore(); }
});

test("chat: a streamed choice is sent as its exact visible label without consent", async () => {
  store.resetTeacherTurns();
  const server = streamServer();
  const app = await chatHarness();
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.send("Help me decide"); });
    await waitFor(() => server.channels.length === 1);
    await act(async () => { server.emit("choices", { options: [{ id: "a", label: "Expand first" }, { id: "b", label: "Factor first" }] }); server.finish("Which step next?"); await sending; });
    assert.deepEqual(store.getTeacherTurn(lastAssistantId(app.api))?.choices?.options.map((option: { label: string }) => option.label), ["Expand first", "Factor first"]);
    await act(async () => { sending = app.api.send("Factor first"); });
    await waitFor(() => server.channels.length === 2);
    assert.equal(app.api.conversation.findLast((message: any) => message.role === "user").displayText, "Factor first");
    assert.equal(Object.hasOwn(server.requests[1], "toolConsent"), false);
    assert.doesNotMatch(JSON.stringify(server.requests[1]), /present_choices|DSML|Expand first/);
    await act(async () => { server.finish("Let's factor."); await sending; });
  } finally { app.view.unmount(); server.restore(); }
});

test("chat: a placement event switches the open notebook's mode for the NEXT turn only, and only for that notebook", async () => {
  store.resetTeacherTurns();
  const server = streamServer();
  const app = await chatHarness({ notebook: true });
  try {
    await act(async () => { await app.api.startNotebook({ notebookId: "book-1", studyMode: "learn" }); });
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.send("这本书我想复习了"); });
    await waitFor(() => server.channels.length === 1);
    await act(async () => { server.emit("placement", { notebookId: "book-2", studyMode: "practice" }); });
    await act(async () => { server.emit("placement", { notebookId: "book-1", studyMode: "review" }); });
    await waitFor(() => app.api.notebookStudy.studyMode === "review");
    assert.equal(app.api.busy, true, "switched while the answer was still coming");
    await act(async () => { server.finish("好，切到复习。"); await sending; });
    assert.equal(server.requests[0].notebookContext.studyMode, "learn", "the request already in flight is untouched");
    assert.equal(app.api.notebookStudy.notebookId, "book-1");
    assert.deepEqual(store.getTeacherTurn(lastAssistantId(app.api)).placement, { notebookId: "book-1", studyMode: "review" });

    await act(async () => { sending = app.api.send("来一道"); });
    await waitFor(() => server.channels.length === 2);
    assert.equal(server.requests[1].notebookContext.studyMode, "review", "the next turn follows the new mode");
    await act(async () => { server.finish("先回忆一下。"); await sending; });
  } finally { app.view.unmount(); server.restore(); }
});

test("chat: a placement for the mode it is already in, or in a chat with no notebook, is not announced", async () => {
  store.resetTeacherTurns();
  const server = streamServer();
  const app = await chatHarness({ notebook: true });
  try {
    await act(async () => { await app.api.startNotebook({ notebookId: "book-1", studyMode: "review" }); });
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.send("继续"); });
    await waitFor(() => server.channels.length === 1);
    await act(async () => { server.emit("placement", { notebookId: "book-1", studyMode: "review" }); server.finish("好。"); await sending; });
    assert.equal(store.getTeacherTurn(lastAssistantId(app.api)), undefined);
  } finally { app.view.unmount(); server.restore(); }
});

// ---------------------------------------------------------------------------
// 做题页

const solveSession = { id: "teacher-solve-session", createdAt: "2026-10-24T00:00:00Z", title: "Signs", subject: "math", problem: "Compare the signs", hadImage: false };
const solveInitial = [
  { id: "msg-question", role: "user", displayText: solveSession.problem, apiContent: solveSession.problem, imageObjects: [], imageDataUrls: [] },
  { id: "msg-answer", role: "assistant", displayText: "先看符号。", apiContent: "先看符号。", imageDataUrls: [] },
];

async function solveHarness() {
  let api: any;
  const ownerId = `teacher-tool-solve-${++ownerCount}`;
  const inputWrites: string[] = [];
  const deps = {
    accessToken: "offline-token", user: { id: ownerId }, refreshSession: async () => ({ access_token: "offline-token" }), clearSession: noop,
    authSessionMessage: "expired", allFreeMode: true, isAdmin: false, applyUsageResult: noop, onQuotaExhausted: noop,
    setSubscriptionNotice: noop, maxImagesThisTurn: 4, subject: "math", defaultSolveSubject: "math", defaultSubject: "math",
    handleSubjectChange: noop, handleTabChange: noop, tab: "solve", problemText: solveSession.problem, setProblemText: noop,
    setChatInput: (value: string) => { inputWrites.push(value); },
    setClassificationEditorEntryId: noop, setStopConfirmAction: noop, historyOwnerId: ownerId, historySessions: [],
    canPersistHistory: () => false, persistHistorySnapshot: async () => true, persistChatHistory: async () => true,
    persistExplainHistory: async () => true, makeSessionId: () => "new-teacher-session", confirmStop: (run: () => void) => run(),
    questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
  };
  function Probe() { api = useSolve(deps); return null; }
  const view = await mount(() => React.createElement(Probe));
  await act(async () => { await api.resumeHistorySession(solveSession, structuredClone(solveInitial), {}); });
  return { view, inputWrites, get api() { return api; } };
}

test("solve: the same events work on the solve page, and OK sends the token without clearing what the student typed", async () => {
  store.resetTeacherTurns();
  const server = streamServer();
  const app = await solveHarness();
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.runTurn("帮我出练习", false, [], {}); });
    await waitFor(() => server.channels.length === 1);
    assert.ok(app.inputWrites.length > 0 && app.inputWrites.every(value => value === ""), "an ordinary send clears the box");
    await act(async () => { server.emit("teacherTool", { status: "running", kind: "practice" }); });
    await waitFor(() => app.api.solveThinkingPhase === "teacherTool:practice");
    assert.equal(statusPhraseFor("solve", app.api.solveThinkingPhase), "正在准备练习…");
    await act(async () => { server.emit("offer", { token, action: "generate_practice", costPoints: 5 }); });
    await act(async () => { server.finish("我可以帮你出练习，要开始吗？"); await sending; });
    const offered = app.api.conversation.findLast((message: any) => message.role === "assistant").id;
    assert.equal(store.getTeacherTurn(offered).offer.token, token);
    assert.doesNotMatch(JSON.stringify(app.api.conversation), /eyJ2|teacherTool/);

    app.inputWrites.length = 0;
    await act(async () => { app.api.acceptTeacherOffer(token); });
    await waitFor(() => server.channels.length === 2);
    assert.deepEqual(server.requests[1].toolConsent, { token });
    assert.equal(app.api.conversation.findLast((message: any) => message.role === "user").displayText, "好，开始吧");
    assert.deepEqual(app.inputWrites, [], "the button leaves the draft box alone");
    await act(async () => { server.emit("followUp", { items: [{ kind: "open_practice" }] }); server.finish("已经开始生成，好了会出现在练习里。"); });
    await waitFor(() => !app.api.aiBusy);
    const answered = app.api.conversation.findLast((message: any) => message.role === "assistant").id;
    assert.deepEqual(store.getTeacherTurn(answered).followUps, [{ kind: "open_practice" }]);
    assert.equal(store.getTeacherTurn(offered).offer.token, token, "the earlier answer keeps its entry in memory, but only the latest answer ever renders buttons");
    // 同时点两次只发一次。
    await act(async () => { app.api.acceptTeacherOffer(token); app.api.acceptTeacherOffer(token); });
    await waitFor(() => server.channels.length === 3);
    await act(async () => { server.finish("好。"); });
    await waitFor(() => !app.api.aiBusy);
    assert.equal(server.requests.length, 3);
  } finally { app.view.unmount(); server.restore(); }
});

test("solve: a streamed choice uses the exact label and carries no consent", async () => {
  store.resetTeacherTurns();
  const server = streamServer();
  const app = await solveHarness();
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.runTurn("Help me decide", false, [], {}); });
    await waitFor(() => server.channels.length === 1);
    await act(async () => { server.emit("choices", { options: [{ label: "Expand first" }, { label: "Factor first" }] }); server.finish("Which step next?"); await sending; });
    const offered = lastAssistantId(app.api);
    assert.deepEqual(store.getTeacherTurn(offered)?.choices?.options.map((option: { label: string }) => option.label), ["Expand first", "Factor first"]);
    await act(async () => { app.api.acceptTeacherChoice("Factor first"); app.api.acceptTeacherChoice("Factor first"); });
    await waitFor(() => server.channels.length === 2);
    assert.equal(app.api.conversation.findLast((message: any) => message.role === "user").displayText, "Factor first");
    assert.equal(Object.hasOwn(server.requests[1], "toolConsent"), false);
    assert.equal(server.requests.length, 2);
    await act(async () => { server.finish("Let's factor."); });
    await waitFor(() => !app.api.aiBusy);
  } finally { app.view.unmount(); server.restore(); }
});
