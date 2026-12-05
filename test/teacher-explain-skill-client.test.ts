import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { decodeStudyStreamEvent } from "../shared/studyStreamEvents.ts";
import { buildStudyTurnBody } from "../shared/studyTurn.ts";
import { canonicalSession, stableJson, validateConversation } from "../shared/conversationCloud.ts";
import { EXPLAIN_CHECK_ANNOTATIONS_MAX, EXPLAIN_CHECK_TEXT_MAX_CHARS, explainCheckFrom } from "../shared/teacherTools.ts";
import "./support-durable-study.ts";

// 老师合一 U6：讲题检查的结果画在学生消息上。离线：流是本地替身，不调真实模型。
const vite = await createServer({ cacheDir: "node_modules/.vite-teacher-explain-client", server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: useChat } = await vite.ssrLoadModule("/src/chat/useChatThread.ts");
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts");
const { statusPhraseFor } = await vite.ssrLoadModule("/src/ui/statusPhrases.ts");
const { default: WorkingLineTranscript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
const { default: ExplainAnnotationPanel } = await vite.ssrLoadModule("/src/explain/ExplainAnnotationPanel.tsx");
const { buildHistoryMessageRecords } = await vite.ssrLoadModule("/src/history/historyPersistence.ts");
const historyImages = await vite.ssrLoadModule("/src/history/historyImages.ts");
const { restoreHistoryMessages } = await vite.ssrLoadModule("/src/history/historyRestoration.ts");
const model = await vite.ssrLoadModule("/src/teacherTools/explainOnMessage.ts");
const { askClaude } = await vite.ssrLoadModule("/src/ai/studyApi.ts");
const { default: RouteContent } = await vite.ssrLoadModule("/src/app/RouteContent.tsx");
const { AuthProvider } = await vite.ssrLoadModule("/src/auth/AuthContext.tsx");
test.after(() => vite.close());

const noop = () => {};
const enc = (event: string, data: unknown) => new TextEncoder().encode(encodeSseEvent(event, data));
function MathText({ text }: { text: string }) { return React.createElement("span", { className: "math" }, text); }

// ---------------------------------------------------------------------------
// 测试数据

const reasoning = "我把两边同时减 2，得到 3x = -3，所以 x = 1。";
const span = (text: string, quote: string) => ({ quote, start: text.indexOf(quote), end: text.indexOf(quote) + quote.length });
function checkFor(text: string, extra: Record<string, unknown> = {}) {
  return {
    verdict: "第二步符号写反了，其余都对。",
    correct: ["先减 2 的想法是对的"],
    missed: ["3x 应该等于 3"],
    next: "把 3x = 3 再解一遍",
    score: { earned: 2, total: 4 },
    annotations: [
      { ...span(text, "3x = -3"), comment: "5 - 2 是 3，不是 -3。", kind: "correction" },
      { ...span(text, "同时减 2"), comment: "两边一起减，这一步想得对。", kind: "strength" },
    ],
    sourceText: text,
    ...extra,
  };
}

function streamServer() {
  const original = globalThis.fetch;
  const requests: any[] = [];
  const channels: ReadableStreamDefaultController<Uint8Array>[] = [];
  globalThis.fetch = (async (_input: unknown, init: RequestInit = {}) => {
    requests.push(JSON.parse(String(init.body)));
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) { channels.push(controller); controller.enqueue(enc("start", { requestId: `req-${requests.length}` })); },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }) as typeof fetch;
  const current = () => channels.at(-1)!;
  return {
    requests, channels,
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
async function chatHarness() {
  let api: any;
  const ownerId = `explain-client-chat-${++ownerCount}`;
  const deps = {
    accessToken: "offline-token", historyOwnerId: ownerId, refreshSession: async () => ({ access_token: "offline-token" }), clearSession: noop,
    authSessionMessage: "expired", applyUsageResult: noop, makeSessionId: () => `explain-chat-${ownerId}`, canPersistHistory: () => false,
    notebookStudyEnabled: false, notebookAuth: { ownerId, currentOwnerId: () => ownerId },
  };
  function Probe() { api = useChat(deps); return null; }
  const view = await mount(() => React.createElement(Probe));
  return { view, get api() { return api; } };
}

const solveSession = { id: "explain-client-solve", createdAt: "2026-10-24T00:00:00Z", title: "Equation", subject: "math", problem: "解 x + 2 = 5", hadImage: false };
const solveInitial = [
  { id: "msg-1-question", role: "user", displayText: "题目：解 x + 2 = 5", apiContent: "解 x + 2 = 5", imageObjects: [], imageDataUrls: [] },
  { id: "msg-2-teacher", role: "assistant", displayText: "你打算先做哪一步？", apiContent: "你打算先做哪一步？", imageDataUrls: [] },
];
async function solveHarness(options: { problemText?: string } = {}) {
  let api: any;
  const ownerId = `explain-client-solve-${++ownerCount}`;
  const deps = {
    accessToken: "offline-token", user: { id: ownerId }, refreshSession: async () => ({ access_token: "offline-token" }), clearSession: noop,
    authSessionMessage: "expired", allFreeMode: true, isAdmin: false, applyUsageResult: noop, onQuotaExhausted: noop,
    setSubscriptionNotice: noop, maxImagesThisTurn: 4, subject: "math", defaultSolveSubject: "math", defaultSubject: "math",
    handleSubjectChange: noop, handleTabChange: noop, tab: "solve", problemText: options.problemText ?? solveSession.problem, setProblemText: noop,
    setChatInput: noop, setClassificationEditorEntryId: noop, setStopConfirmAction: noop, historyOwnerId: ownerId, historySessions: [],
    canPersistHistory: () => false, persistHistorySnapshot: async () => true, persistChatHistory: async () => true,
    persistExplainHistory: async () => true, makeSessionId: () => "new-explain-session", confirmStop: (run: () => void) => run(),
    questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
  };
  function Probe() { api = useSolve(deps); return null; }
  const view = await mount(() => React.createElement(Probe));
  return { view, get api() { return api; } };
}

const studentMessages = (api: any) => api.conversation.filter((message: any) => message.role === "user");

// ---------------------------------------------------------------------------
// 1. 读流：explainCheck 挂到本轮学生最后一条消息上

test("协议：explainCheck 事件按 U5 的形状解码，坏数据当作不认识的事件", () => {
  const check = checkFor(reasoning);
  const decoded = decodeStudyStreamEvent({ event: "explainCheck", data: JSON.stringify(check) } as any);
  assert.equal(decoded?.event, "explainCheck");
  assert.deepEqual((decoded as any).data, check);
  assert.equal(decodeStudyStreamEvent({ event: "explainCheck", data: JSON.stringify({ verdict: "x" }) } as any)?.event, "unknown");
});

test("聊天：等待区写「老师在看你的思路…」，结果挂在最后一条学生消息上，之前的学生消息不受影响", async () => {
  const server = streamServer();
  const app = await chatHarness();
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.send("先聊聊一元一次方程"); });
    await waitFor(() => server.channels.length === 1);
    await act(async () => { server.finish("好，我们开始。"); await sending; });

    await act(async () => { sending = app.api.send(reasoning); });
    await waitFor(() => server.channels.length === 2);
    await act(async () => { server.emit("teacherTool", { status: "running", kind: "explain" }); });
    await waitFor(() => app.api.phase === "teacherTool:explain");
    assert.equal(statusPhraseFor("chat", app.api.phase), "老师在看你的思路…");
    await act(async () => { server.emit("teacherTool", { status: "done", kind: "explain" }); });
    await waitFor(() => app.api.phase === "reasoning");
    const check = checkFor(reasoning);
    await act(async () => { server.emit("explainCheck", check); });
    // 正文还没开始，批注已经在这条学生消息上了。
    await waitFor(() => Boolean(studentMessages(app.api).at(-1)?.explainCheck));
    assert.equal(app.api.busy, true);
    await act(async () => { server.finish("第二步的符号我们再看一遍。"); await sending; });

    const [first, second] = studentMessages(app.api);
    assert.equal(first.explainCheck, undefined);
    assert.deepEqual(second.explainCheck, check);
    assert.equal(second.displayText, reasoning);
    assert.equal(Object.hasOwn(server.requests[1], "explainRequested"), false, "chat never asks; the teacher decides");
    assert.doesNotMatch(JSON.stringify(server.requests[1]), /explainCheck|annotations/, "the notes are never sent back as history");

    // 存进本机历史、刷新后恢复：同一份数据原样回来，批注仍然落在同样的字上。
    const records = buildHistoryMessageRecords(app.api.conversation);
    const stored = JSON.parse(JSON.stringify(records));
    assert.equal(stored[0].explainCheck, undefined);
    assert.deepEqual(stored[2].explainCheck, check);
    // 保存历史时实际走的入口（useHistoryPersistence 用的那一个）也带着它。
    assert.deepEqual(historyImages.buildHistoryMessageRecords({ id: "s1" }, app.api.conversation)[2].explainCheck, check);
    const restored = await restoreHistoryMessages({ id: "s1", messages: stored }, "owner", []);
    assert.deepEqual(restored[2].explainCheck, check);
    const view = model.explainCheckView({ ...restored[2], text: restored[2].displayText });
    assert.deepEqual(view.annotations.map((item: any) => item.quote), ["同时减 2", "3x = -3"]);
  } finally { app.view.unmount(); server.restore(); }
});

test("老师在回答中途自己调用：explainCheck 照样挂到本轮学生最后一条消息，做题页也一样", async () => {
  const server = streamServer();
  const app = await solveHarness();
  try {
    await act(async () => { await app.api.resumeHistorySession(solveSession, structuredClone(solveInitial), {}); });
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.runTurn(reasoning, false, [], {}); });
    await waitFor(() => server.channels.length === 1);
    await act(async () => { server.emit("teacherTool", { status: "running", kind: "explain" }); });
    await waitFor(() => app.api.solveThinkingPhase === "teacherTool:explain");
    assert.equal(statusPhraseFor("solve", app.api.solveThinkingPhase), "老师在看你的思路…");
    const check = checkFor(reasoning);
    await act(async () => { server.emit("teacherTool", { status: "done", kind: "explain" }); server.emit("explainCheck", check); });
    await waitFor(() => Boolean(studentMessages(app.api).at(-1)?.explainCheck));
    await act(async () => { server.finish("你第二步的符号是关键。"); await sending; });
    const [question, answer] = studentMessages(app.api);
    assert.equal(question.explainCheck, undefined);
    assert.deepEqual(answer.explainCheck, check);
    assert.equal(app.api.conversation.at(-1).role, "assistant");
    assert.equal(Object.hasOwn(server.requests[0], "explainRequested"), false, "a follow-up in a running lesson has no shortcut");
    // 请求里发给模型的消息不带批注。
    assert.doesNotMatch(JSON.stringify(server.requests[0].messages), /explainCheck/);
    assert.deepEqual(buildHistoryMessageRecords(app.api.conversation)[2].explainCheck, check);
  } finally { app.view.unmount(); server.restore(); }
});

test("复习重做的追问可以带 explainRequested：仍是做题回合，老师检查这一条", async () => {
  const server = streamServer();
  const app = await solveHarness();
  try {
    await act(async () => { await app.api.resumeHistorySession(solveSession, structuredClone(solveInitial), {}); });
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.runTurn(reasoning, false, [], { explainRequested: true }); });
    await waitFor(() => server.channels.length === 1);
    assert.equal(server.requests[0].explainRequested, true);
    assert.equal(server.requests[0].mode, "solve");
    await act(async () => { server.finish("这一步的符号反了。"); await sending; });
  } finally { app.view.unmount(); server.restore(); }
});

test("事件乱序或坏掉：不挂、不报错，回答照常完成", async () => {
  const server = streamServer();
  const app = await chatHarness();
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.send(reasoning); });
    await waitFor(() => server.channels.length === 1);
    await act(async () => { server.emit("explainCheck", { verdict: "只有结论，没有原文" }); });
    await act(async () => { server.finish("好。"); await sending; });
    assert.equal(app.api.error, "");
    assert.equal(studentMessages(app.api)[0].explainCheck, undefined);
    assert.equal(app.api.conversation.at(-1).displayText, "好。");
  } finally { app.view.unmount(); server.restore(); }
});

// ---------------------------------------------------------------------------
// 2. 请求：首页「我来讲」带 explainRequested

test("做题首页：explainRequested 随第一条消息发出并强制流式；不选时不带这个字段", async () => {
  const server = streamServer();
  const app = await solveHarness({ problemText: "解 x + 2 = 5。我先把 2 移到右边，得到 x = 3。" });
  try {
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.runTurn(null, true, undefined, { explainRequested: true }); });
    await waitFor(() => server.channels.length === 1);
    assert.equal(server.requests[0].explainRequested, true);
    assert.equal(server.requests[0].stream, true);
    assert.equal(server.requests[0].mode, "solve");
    await act(async () => { server.finish("你把 2 移过去的时候符号变了吗？"); await sending; });
    assert.equal(studentMessages(app.api).length, 1);

    await act(async () => { await app.api.reset?.(); });
    await act(async () => { sending = app.api.runTurn(null, true); });
    await waitFor(() => server.channels.length === 2);
    assert.equal(Object.hasOwn(server.requests[1], "explainRequested"), false);
    await act(async () => { server.finish("先看已知。"); await sending; });
  } finally { app.view.unmount(); server.restore(); }
});

test("请求体：只有真正的回答回合才带 explainRequested（识题、批量检查、讲题页、队友回合都不带）", () => {
  const base = { subject: "math", mode: "solve", messages: [], modelKey: "default" };
  assert.equal(buildStudyTurnBody({ ...base, explainRequested: true }).explainRequested, true);
  assert.equal(buildStudyTurnBody({ ...base, explainRequested: true }).stream, true);
  assert.equal(Object.hasOwn(buildStudyTurnBody(base), "explainRequested"), false);
});

test("askClaude：识题阶段、讲题页回合不带 explainRequested", async () => {
  const original = globalThis.fetch;
  const bodies: any[] = [];
  globalThis.fetch = (async (_input: unknown, init: RequestInit = {}) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc("start", {})); controller.enqueue(enc("delta", { text: "ok" }));
        controller.enqueue(enc("done", { finishReason: "stop" })); controller.close();
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }) as typeof fetch;
  try {
    const common = { getSession: async () => ({ access_token: "t" }), onAuthFailure: noop, onReply: noop };
    await askClaude([{ role: "user", content: "x" }], "math", "explain", "t", "default", { ...common, explainRequested: true }).catch(noop);
    await askClaude([{ role: "user", content: "x" }], "math", "solve", "t", "default", { ...common, explainRequested: true, phase: "question_extraction" }).catch(noop);
    assert.deepEqual(bodies.map(body => [body.mode, body.phase ?? null]), [["explain", null], ["solve", "question_extraction"]]);
    for (const body of bodies) assert.equal(Object.hasOwn(body, "explainRequested"), false, JSON.stringify(Object.keys(body)));
  } finally { globalThis.fetch = original; }
});

// ---------------------------------------------------------------------------
// 3. 批注渲染

function transcript(messages: unknown[], mode = "solve") {
  return mount(() => React.createElement(WorkingLineTranscript, { messages, mode, MathText, sessionId: "render-test" }));
}
const checkedQuestion = { id: "msg-10-q", role: "user", displayText: "题目：解 x + 2 = 5" };
const teacherAsk = { id: "msg-11-t", role: "assistant", displayText: "你怎么想？" };

test("渲染：波浪线和编号画在学生消息的字上，列表顶上一行得分和结论，没有「讲对的 / 漏掉的 / 下一步」卡", async () => {
  const messages = [checkedQuestion, teacherAsk, { id: "msg-12-a", role: "user", displayText: reasoning, explainCheck: checkFor(reasoning) }, { id: "msg-13-t", role: "assistant", displayText: "符号再看一眼。" }];
  const view = await transcript(messages);
  try {
    assert.equal(view.findAll(".msc-explain-checked").length, 1);
    const marks = view.findAll(".msc-explain-annotation-mark");
    // 编号从左到右：批注按它在文字里的位置排，不按模型给出的先后。
    assert.deepEqual(marks.map(mark => (mark.querySelector(".math")?.textContent || "")), ["同时减 2，", "3x = -3，"], "波浪线连到句末的标点");
    assert.deepEqual(view.findAll(".msc-explain-annotation-marker").map(item => item.textContent), ["1", "2"]);
    assert.equal(view.findAll(".msc-explain-annotation-card").length, 2);
    assert.equal(view.find(".msc-explain-checked-score").textContent, "2/4");
    assert.match(view.find(".msc-explain-checked-summary").textContent || "", /第二步符号写反了/);
    const notes = view.find(".msc-explain-checked-notes").textContent || "";
    assert.doesNotMatch(notes, /先减 2 的想法是对的|3x 应该等于 3|把 3x = 3 再解一遍/, "correct / missed / next are said by the teacher, not shown as a card");
    // 点编号：列表里对应的一条被选中。
    await view.click(".msc-explain-annotation-marker");
    assert.equal(view.findAll(".msc-explain-annotation-card.is-active").length, 1);
    // 没有批注的学生消息仍是普通文字。
    assert.equal(view.findAll(".msc-explain-checked").length, 1);
    assert.match(view.html(), /题目：解 x \+ 2 = 5/);
  } finally { view.unmount(); }
});

test("渲染：聊天页同样画；位置按显示的文字再校验一遍（前面多了「题目：」也对得上）", async () => {
  const shown = `题目：${reasoning}`;
  const messages = [{ id: "msg-20-a", role: "user", displayText: shown, explainCheck: checkFor(reasoning) }, { id: "msg-21-t", role: "assistant", displayText: "好。" }];
  const view = await transcript(messages, "chat");
  try {
    assert.equal(view.findAll(".msc-explain-annotation-mark").length, 2);
    const marked = view.findAll(".msc-explain-annotation-mark").map(mark => mark.querySelector(".math")?.textContent);
    assert.ok(marked.includes("3x = -3，") && marked.includes("同时减 2，"));
  } finally { view.unmount(); }
});

test("渲染：对不上的批注被丢掉，不会画到别的字上；一条也对不上就只留得分和结论；坏数据当普通文字", async () => {
  // 显示的文字被改过：「3x = -3」已经不在了，「同时减 2」还在。
  const edited = "我把两边同时减 2，得到 3x = 3，所以 x = 1。";
  const stale = checkFor(reasoning);
  const view = await transcript([{ id: "msg-30-a", role: "user", displayText: edited, explainCheck: stale }, { id: "msg-31-t", role: "assistant", displayText: "嗯。" }]);
  try {
    assert.deepEqual(view.findAll(".msc-explain-annotation-mark").map(mark => mark.querySelector(".math")?.textContent), ["同时减 2，"]);
    assert.equal(view.findAll(".msc-explain-annotation-card").length, 1);
  } finally { view.unmount(); }

  const nothing = await transcript([{ id: "msg-32-a", role: "user", displayText: "完全是另一段话。", explainCheck: stale }, { id: "msg-33-t", role: "assistant", displayText: "嗯。" }]);
  try {
    assert.equal(nothing.findAll(".msc-explain-annotation-mark").length, 0);
    assert.equal(nothing.findAll(".msc-explain-annotation-card").length, 0);
    assert.equal(nothing.find(".msc-explain-checked-score").textContent, "2/4");
  } finally { nothing.unmount(); }

  const garbage = await transcript([{ id: "msg-34-a", role: "user", displayText: reasoning, explainCheck: { verdict: "x" } }, { id: "msg-35-t", role: "assistant", displayText: "嗯。" }]);
  try {
    assert.equal(garbage.findAll(".msc-explain-checked").length, 0);
    assert.match(garbage.html(), /3x = -3/);
  } finally { garbage.unmount(); }
});

test("渲染：旧记录没有这个字段照常显示；助手消息上的 explainCheck 不画；讲题页的转录不画", async () => {
  const plain = await transcript([checkedQuestion, teacherAsk, { id: "msg-40-a", role: "user", displayText: reasoning }, { id: "msg-41-t", role: "assistant", displayText: "嗯。" }]);
  try {
    assert.equal(plain.findAll(".msc-explain-checked").length, 0);
    assert.match(plain.html(), /3x = -3/);
  } finally { plain.unmount(); }
  const onAssistant = await transcript([checkedQuestion, { id: "msg-42-t", role: "assistant", displayText: reasoning, explainCheck: checkFor(reasoning) }]);
  try { assert.equal(onAssistant.findAll(".msc-explain-checked").length, 0); } finally { onAssistant.unmount(); }
  const explainPage = await transcript([{ id: "msg-43-a", role: "user", displayText: reasoning, explainCheck: checkFor(reasoning) }, { id: "msg-44-t", role: "assistant", displayText: "嗯。" }], "explain");
  try { assert.equal(explainPage.findAll(".msc-explain-checked").length, 0); } finally { explainPage.unmount(); }
});

test("讲题页的批注面板样子不变：同一批标注和列表，原来的类名都在", async () => {
  const text = reasoning;
  const check = explainCheckFrom(checkFor(text))!;
  const annotations = check.annotations.map((item, index) => ({ ...item, schemaVersion: 1, annotationId: `annotation-${index}`, sessionId: "s", explanationMessageId: "msg-1-a", revisionId: "r", source: "ai" }))
    .sort((a, b) => a.start - b.start);
  const view = await mount(() => React.createElement(ExplainAnnotationPanel, { sourceText: text, annotations, MathText, takeaway: "符号别丢" }));
  try {
    for (const selector of [".msc-explain-annotation-panel", ".msc-explain-annotation-layout", ".paper-explain-original", ".msc-explain-annotated-source",
      ".msc-explain-annotation-list-column", ".msc-explain-annotation-list", ".paper-explain-takeaway"]) assert.equal(view.findAll(selector).length, 1, selector);
    assert.equal(view.findAll(".msc-explain-annotation-mark").length, 2);
    assert.equal(view.findAll(".msc-explain-annotation-marker").length, 2);
    assert.equal(view.findAll(".msc-explain-annotation-card").length, 2);
    await view.click("#explain-source-annotation-annotation-0");
    assert.equal(view.findAll(".msc-explain-annotation-card.is-active").length, 1);
    assert.equal(view.findAll(".msc-explain-checked").length, 0);
  } finally { view.unmount(); }
});

// ---------------------------------------------------------------------------
// 4. 云端字段白名单

function cloudDocument(messages: any[]) {
  const session = canonicalSession({ id: "conv-explain-1", historyType: "solve", subject: "math", problem: "解方程", createdAt: "2026-10-24T00:00:00Z", updatedAt: "2026-10-24T00:00:00Z", messages });
  return { schemaVersion: 1 as const, imageMode: "text" as const, session, assets: [] as any[] };
}
const cloudMessages = (explainCheck?: unknown) => [
  { id: "msg-1-q", role: "user", displayText: "解 x + 2 = 5" },
  { id: "msg-2-t", role: "assistant", displayText: "你怎么想？" },
  { id: "msg-3-a", role: "user", displayText: reasoning, ...(explainCheck === undefined ? {} : { explainCheck }) },
  { id: "msg-4-t", role: "assistant", displayText: "符号再看一眼。" },
];

test("云端：白名单带上 explainCheck，换设备后还在；旧记录（没有这个字段）照常通过", () => {
  const check = explainCheckFrom(checkFor(reasoning))!;
  const document = cloudDocument(cloudMessages(check));
  assert.deepEqual(document.session.messages[2].explainCheck, check, "canonicalSession keeps it");
  assert.doesNotThrow(() => validateConversation(JSON.parse(JSON.stringify(document))));
  assert.doesNotThrow(() => validateConversation(cloudDocument(cloudMessages())), "an old record without the field is unchanged");
  // 只存事件里的字段：没有 explainCheck 的消息，文档里也没有这个键。
  assert.equal(Object.hasOwn(cloudDocument(cloudMessages()).session.messages[2], "explainCheck"), false);
});

test("云端：形状不对、字段多出来、条数或长度超限、不在学生消息上，都拒绝", () => {
  const check = explainCheckFrom(checkFor(reasoning))!;
  const reject = (explainCheck: unknown, messages = cloudMessages(explainCheck)) =>
    assert.throws(() => validateConversation(cloudDocument(messages)), /invalid_explain_check/);
  reject({ ...check, extra: "x" });
  reject({ ...check, verdict: "长".repeat(601) });
  reject({ ...check, sourceText: "字".repeat(EXPLAIN_CHECK_TEXT_MAX_CHARS + 1) });
  const many = Array.from({ length: EXPLAIN_CHECK_ANNOTATIONS_MAX + 1 }, (_, index) => ({ quote: "x", start: 0, end: 1, comment: `第 ${index} 条` }));
  reject({ ...check, sourceText: "x 加 y", annotations: many });
  reject({ ...check, annotations: [{ ...check.annotations[0], start: 0, end: 1 }] }, undefined);
  reject("not an object");
  const onTeacher = cloudMessages();
  (onTeacher[3] as any).explainCheck = check;
  reject(check, onTeacher);
  // 上限本身是允许的。
  const full = { ...check, sourceText: "字".repeat(EXPLAIN_CHECK_TEXT_MAX_CHARS), annotations: [] as any[], verdict: "好" };
  assert.doesNotThrow(() => validateConversation(cloudDocument(cloudMessages(explainCheckFrom(full)))));
  assert.equal(stableJson(explainCheckFrom(full)).length > EXPLAIN_CHECK_TEXT_MAX_CHARS, true);
});

// ---------------------------------------------------------------------------
// 5. 首页没有「我来讲」快捷按钮（F20 H2，原 F18 U6 已撤）：发送不带 explainRequested

function homeProps(overrides: Record<string, unknown> = {}) {
  const calls: any[] = [];
  const tabs: string[] = [];
  const runTurn = (...args: any[]) => { calls.push(args); };
  const props = {
    SUBJECTS: { math: { label: "数学" } }, solveSubject: "math", activeEntryId: null, localStorageError: "", usageCheckError: "",
    conversation: [], sessionCompleted: false, usageBlocked: false, entitlement: { allowedModels: ["default"], reason: null },
    handleTabChange: (tab: string) => { tabs.push(tab); }, canUploadImages: true, problemImages: [], maxImagesThisTurn: 4, setProblemImages: noop,
    imgError: "", problemText: "解 x + 2 = 5，我先移项得 x = 3", setProblemText: noop, aiBusy: false, solveThinkingPhase: "preparing",
    chatImages: [], chatImageBusy: false, chatImgError: "", setChatImages: noop, chatInput: "", setChatInput: noop, apiError: "", apiErrorRefunded: false,
    retryContext: null, savedMsg: "", hasFeature: () => true, savingEntry: false, setLocalStorageError: noop, setLastSavedEntryId: noop, setSavingEntry: noop,
    UNCLASSIFIED_TOPIC: "未分类", UNFILLED_REASON: "未填写", setSavedMsg: noop, lastSavedEntryId: null, setClassificationEditorEntryId: noop,
    classificationEditorEntryId: null, entries: [], chaptersFor: () => [], addCustomChapter: noop, saveClassification: noop, LocalStudyStorageError: Error,
    UsageBlockedNotice: MathText, MathText, VoiceInputButton: () => null, ClassificationEditor: () => null, greeting: "晚上好", activeSolveSource: "manual",
    pendingQuestions: null, selectedQuestionIds: [], questionDoneIds: [],
    actions: {
      runTurn, stopGenerating: noop, retry: noop, reset: noop, selectProblemImages: noop, selectChatImages: noop, toggleSessionCompleted: noop,
      finishRedoReview: noop, addEntry: async () => "entry-1",
      selectHomeworkIssue: noop, sendHomeworkFeedback: noop, selectPendingQuestion: noop, setPendingQuestionSelection: noop, startSelectedQuestions: noop,
      treatPendingAsSingle: noop, backToQuestionList: noop,
    },
    ...overrides,
  };
  return { props, calls, tabs };
}

async function mountHome(overrides: Record<string, unknown> = {}) {
  const { props, calls, tabs } = homeProps(overrides);
  const view = await mount(() => React.createElement(AuthProvider, null,
    React.createElement(MemoryRouter, { initialEntries: ["/"] }, React.createElement(RouteContent, { runtime: { solve: props } }))));
  return { view, calls, tabs };
}

// F20 H2：「我来讲」快捷按钮、模式切换和去聊天入口都去掉了——学生讲思路时老师自己调用 check_explanation。
// 首页发送一律是 runTurn(null, true)（线上 mode: "solve"），不带 explainRequested，Pro / Free 一样。
for (const [label, entitled] of [["Pro", true], ["Free", false]] as const) {
  test(`首页 (${label})：没有「我来讲」按钮、模式切换和聊天入口；发送就是 runTurn(null, true)，不带 explainRequested`, async () => {
    const { view, calls, tabs } = await mountHome({ hasFeature: (name: string) => name === "explain" ? entitled : true });
    try {
      assert.equal(view.findAll(".msc-mode-explain").length, 0);
      assert.equal(view.findAll(".msc-mode-switch").length, 0);
      assert.equal(view.findAll(".msc-mode-chat").length, 0);
      assert.equal(view.findAll(".msc-mode-lock").length, 0);
      assert.doesNotMatch(view.html(), /逐句批注是 Pro 功能|我来讲/);
      assert.equal(view.find("textarea").getAttribute("placeholder"), "发题目、照片，或者想聊的事…");
      await view.click(".msc-home-send");
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].slice(0, 2), [null, true]);
      assert.equal(calls[0][3], undefined, "no explainRequested from the home box");
      assert.deepEqual(tabs, [], "no page change");
    } finally { view.unmount(); }
  });
}

test("结束页、书架错题卡上的「我来讲」本批不改：仍然打开讲题页（F19 R3：复习页已转到老师对话，不再有这个入口）", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
  const [session, review, wrong, nav] = await Promise.all(["src/solve/SolvePage.tsx", "src/app/runtime/routes/review.ts", "src/app/runtime/routes/wrongBook.ts", "src/explain/useExplainNavigation.ts"].map(read));
  assert.match(session, /onOpenExplain/);
  assert.doesNotMatch(review, /onOpenExplain/);
  assert.match(review, /onOpen/);
  assert.match(wrong, /onOpenExplain: openExplainFromWrongBook/);
  assert.match(nav, /handleTabChange\("explain"/);
  assert.doesNotMatch(session, /onStartExplain/);
});
