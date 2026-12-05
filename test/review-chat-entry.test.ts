import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React, { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { canonicalSession, validateConversation } from "../shared/conversationCloud.ts";
import { storedTeacherChoicesFrom } from "../shared/teacherTools.ts";
import { PRIMARY_NAV_ITEMS, ROUTE_CONFIG, primaryTabForRoute } from "../src/app/routeConfig.ts";
import "./support-durable-study.ts";

// F19 R3：入口和收尾。离线：流是本地替身，不调真实模型。
Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });
const vite = await createServer({ cacheDir: "node_modules/.vite-review-chat-entry", server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts");
const { withTeacherChoiceChosen, choicesForReply } = await vite.ssrLoadModule("/src/teacherTools/storedChoices.ts");
const { buildHistoryMessageRecords } = await vite.ssrLoadModule("/src/history/historyPersistence.ts");
const historyImages = await vite.ssrLoadModule("/src/history/historyImages.ts");
const { restoreHistoryMessages } = await vite.ssrLoadModule("/src/history/historyRestoration.ts");
const { normalizeMessage } = await vite.ssrLoadModule("/src/ui/workingLineModel.ts");
const { default: StoredTeacherChoices } = await vite.ssrLoadModule("/src/solve/StoredTeacherChoices.tsx");
const { resetTeacherTurns, recordTeacherEvent } = await vite.ssrLoadModule("/src/teacherTools/teacherTurnStore.ts");
const { default: ShelfReviewLists } = await vite.ssrLoadModule("/src/notebooks/ShelfReviewLists.tsx");
const { default: ReviewRoute } = await vite.ssrLoadModule("/src/review/ReviewRoute.tsx");
const { createReviewChatSession } = await vite.ssrLoadModule("/src/reviewChat/reviewChatSession.ts");
const { reviewChatCopy } = await vite.ssrLoadModule("/src/copy/reviewChat.ts");
test.after(() => vite.close());

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const exists = (path: string) => { try { read(path); return true; } catch { return false; } };
const noop = () => {};
const enc = (event: string, data: unknown) => new TextEncoder().encode(encodeSseEvent(event, data));
const card = { question: "要现在复习吗？", options: [{ id: "now", label: "现在复习", action: "start_review" }, { id: "later", label: "等会儿" }] };

// ---------------------------------------------------------------------------
// 1. 侧栏、/review、撤掉 U9

test("侧栏不再有「复习」：/review 保留并归到主页，到期角标挂在主页上", () => {
  assert.deepEqual(PRIMARY_NAV_ITEMS.map(item => item.tab), ["solve", "notebooks", "mine"]);
  const review = ROUTE_CONFIG.find(item => item.tab === "review");
  assert.equal(review?.path, "/review");
  assert.equal(review?.navigation, "hidden");
  assert.equal(review?.badge, undefined);
  assert.equal(ROUTE_CONFIG.find(item => item.tab === "solve")?.badge, "review");
  assert.equal(primaryTabForRoute("review"), "solve");
});

test("/review 只做一件事：打开一次老师页并开始复习，期间显示一行加载", async () => {
  let opened = 0;
  const html = renderToStaticMarkup(React.createElement(ReviewRoute, { onOpen: () => { opened++; } }));
  assert.match(html, /role="status"/);
  assert.ok(reviewChatCopy.routeOpening);
  const view = await mount(() => React.createElement(ReviewRoute, { onOpen: () => { opened++; } }));
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    await view.rerender();
    assert.equal(opened, 1, "opens once, never again on a re-render");
  } finally { view.unmount(); }
});

test("撤掉 F18 U9（D-1）：复习里的错题不再跳进做题页、不再有复习条和复习里的「我来讲」", () => {
  assert.equal(exists("src/review/reviewRoundSurface.ts"), false);
  assert.equal(exists("test/review-redo-no-jump.test.ts"), false);
  assert.equal(exists("test/review-round-surface.test.ts"), false);
  const runtime = read("src/review/useReviewRuntime.ts");
  for (const gone of ["continueReviewRound", "beginDueReview", "reviewSession", "nextReviewSurface", "startReviewWrong", "navigateToTab"]) {
    assert.doesNotMatch(runtime, new RegExp(gone), `useReviewRuntime still has ${gone}`);
  }
  const app = read("src/App.tsx");
  assert.doesNotMatch(app, /useReviewCheckpoint|useReviewExplainBridge|continueReviewRound|beginDueReview|markCurrentScored|reviewActive/);
  const finish = app.slice(app.indexOf("const finishRedoReview"), app.indexOf("// StudyDataProvider"));
  assert.doesNotMatch(finish, /reviewQueue|queueAdvanced|navigateToTab/, "recording a redo never moves a queue or opens a page");
  const page = read("src/solve/SolvePage.tsx");
  assert.doesNotMatch(page, /ReviewSessionBar|reviewSession|reviewExplainNext|explainThisRedo|checkAttempt|ReviewStorageNotice|handleTabChange\("review"\)/);
});

test("所有「开始复习」都在老师对话里开始：开场、老师按钮、首页、书架、聊天页、/review", () => {
  const app = read("src/App.tsx");
  assert.match(app, /onStartReview: \(\) => \{ void reviewChat\.start\(\); \}/, "teacher page: opener, desk card and teacher button");
  assert.match(app, /onStartReview: \(\) => startReviewInChat\(\),\n\s*\/\/ F19 R3 \(D-2\)/, "shelf");
  assert.match(app, /hasFeature, onStartReview: \(\) => startReviewInChat\(\),/, "chat page");
  assert.match(app, /onOpen: \(\) => startReviewInChat\(\{ replace: true \}\)/, "/review");
  assert.match(app, /void reviewChat\.start\(\{ newConversation: pending\.newConversation \}\)/);
  // Before the data is loaded the start waits; with nothing due it goes to the shelf lists.
  assert.match(app, /const reviewDataReady = ready && historyReady && Boolean\(entitlement \|\| allFreeMode\)/);
  assert.match(app, /navigateToTab\("notebooks", \{ replace: true, search: "" \}\)/);
  assert.match(read("src/app/runtime/routes/notebook.ts"), /onOpenReview: onStartReview/);
  const page = read("src/solve/SolvePage.tsx");
  assert.match(page, /if \(reviewDueCount > 0 && onStartReview\) onStartReview\(\); else handleTabChange\("notebooks"\);/);
});

test("从老师页以外开始：新开一段对话；老师页上已经是复习对话就接着用", async () => {
  const solve = read("src/solve/useSolveSession.ts");
  assert.match(solve, /options\.createSession\?\.fresh === true && conversationRef\.current\.length > 0 && !isReviewConversation\(conversationRef\.current\)/);
  const seen: any[] = [];
  const session = createReviewChatSession({
    ownerId: () => "owner-entry",
    items: () => ({ available: [item("card", "c1")], due: [item("card", "c1")] }),
    content: () => ({ kind: "card", front: "front", back: "back" }),
    persistGrade: () => true, canExecute: () => true,
    sessionId: () => "s1",
    apply: async (update: any, options: any) => { seen.push({ options, messages: update([{ id: "t1", role: "assistant", displayText: "要复习吗", choices: card }]) }); return true; },
    makeId: (() => { let n = 0; return () => `m${++n}`; })(),
    store: { read: () => null, write: noop, clear: noop },
    title: () => "复习",
  });
  session.load();
  assert.equal(await session.start({ newConversation: true }), true);
  assert.deepEqual(seen[0].options, { createSession: { title: "复习", fresh: true } });
  assert.equal(seen[0].messages[0].choices.chosen, undefined, "no pick without a choice");
});

// ---------------------------------------------------------------------------
// 2. 书架：到期复习、已掌握（只看、只删）

function item(kind: "card" | "wrong", id: string, status: "active" | "mastered" = "active") {
  return { kind, id, dueAt: "2026-10-26", status, title: `${kind} ${id}`, subtitle: "数学", reviewAction: kind === "card" ? "card-recall" : "wrong-practice", locked: false, createdAt: "2026-10-01", reviewCount: 1 };
}

test("书架的两个清单：到期复习和已掌握，没有「开始」按钮，删除走原来的删除", async () => {
  const deleted: string[] = [];
  const props = { dueItems: [item("wrong", "w1"), item("card", "c1")], masteredItems: [item("card", "c2", "mastered")], onDelete: (target: any) => { deleted.push(`${target.kind}:${target.id}`); return true; } };
  const html = renderToStaticMarkup(React.createElement(ShelfReviewLists, props));
  assert.match(html, /到期复习/);
  assert.match(html, /已掌握 1 项/, "mastered is folded like the old review page");
  assert.match(html, /wrong w1/);
  assert.doesNotMatch(html, /paper-review-row-start|重做|回忆/, "no start button: review happens in the teacher conversation");
  assert.equal(renderToStaticMarkup(React.createElement(ShelfReviewLists, { dueItems: [], masteredItems: [], onDelete: noop })), "");
  const shelf = read("src/notebooks/NotebookShelfPage.tsx");
  assert.match(shelf, /\{!normalized && canManage && reviewLists && <ShelfReviewLists \{\.\.\.reviewLists\} \/>\}/);
  const app = read("src/App.tsx");
  assert.match(app, /dueItems: reviewModel\.dueItems,\n\s*masteredItems: reviewModel\.masteredItems,/);
  assert.match(app, /item\.kind === "wrong" \? deleteEntry\(item\.id\) : deleteFlashcard\(item\.id\)/);
  // The review page reuses the same list component.
  assert.match(read("src/review/ReviewQueuePage.tsx"), /import ReviewItemList, \{ displayItemTitle \} from "\.\/ReviewItemList\.tsx";/);
  assert.equal(deleted.length, 0);
});

// ---------------------------------------------------------------------------
// 3. 老师的选项存进对话

test("存下来的选项：一种标准写法，chosen 必须指向一个选项", () => {
  assert.deepEqual(storedTeacherChoicesFrom(card), card);
  assert.deepEqual(storedTeacherChoicesFrom({ ...card, chosen: 1 }), { ...card, chosen: 1 });
  assert.equal(storedTeacherChoicesFrom({ ...card, chosen: 2 }), null);
  assert.equal(storedTeacherChoicesFrom({ ...card, chosen: -1 }), null);
  assert.equal(storedTeacherChoicesFrom({ ...card, chosen: "0" }), null);
  assert.equal(storedTeacherChoicesFrom({ options: [{ label: "只有一个" }] }), null);
  assert.deepEqual(choicesForReply(null), {});
  assert.deepEqual(choicesForReply(card), { choices: card });
  const messages = [{ id: "t1", role: "assistant", choices: card }, { id: "u1", role: "user", displayText: "x" }];
  assert.equal(withTeacherChoiceChosen(messages, { messageId: "t1", index: 1 })[0].choices.chosen, 1);
  const picked = withTeacherChoiceChosen(messages, { messageId: "t1", index: 0 });
  assert.equal(withTeacherChoiceChosen(picked, { messageId: "t1", index: 1 })[0].choices.chosen, 0, "a pick is never changed");
  assert.equal(withTeacherChoiceChosen(messages, { messageId: "t1", index: 5 })[0].choices.chosen, undefined);
  assert.equal(withTeacherChoiceChosen(messages, { messageId: "u1", index: 0 })[1].choices, undefined);
});

test("云端白名单：只在老师消息上、只收标准写法；旧记录照常", () => {
  const document = (choices: unknown, role = "assistant") => ({ schemaVersion: 1, imageMode: "text", assets: [], session: canonicalSession({
    id: "s", title: "t", messages: [{ id: "u0", role: "user", displayText: "q" }, { id: "t1", role, displayText: "a", choices }],
  }) });
  const ok = document({ ...card, chosen: 0 });
  assert.deepEqual(ok.session.messages[1].choices, { ...card, chosen: 0 });
  assert.doesNotThrow(() => validateConversation(ok));
  assert.throws(() => validateConversation(document(card, "user")), /invalid_teacher_choices/);
  assert.throws(() => validateConversation(document({ ...card, chosen: 3 })), /invalid_teacher_choices/);
  assert.throws(() => validateConversation(document({ ...card, extra: true })), /invalid_teacher_choices/);
  assert.doesNotThrow(() => validateConversation({ schemaVersion: 1, imageMode: "text", assets: [], session: canonicalSession({ id: "old", messages: [{ id: "m", role: "user", displayText: "q" }] }) }));
});

test("本机历史存取和转录都带着选项；学生消息上的丢掉", async () => {
  const records = buildHistoryMessageRecords([
    { id: "t1", role: "assistant", displayText: "要复习吗", choices: { ...card, chosen: 1 } },
    { id: "u1", role: "user", displayText: "等会儿", choices: card },
    { id: "t2", role: "assistant", displayText: "坏的", choices: { ...card, chosen: 9 } },
  ]);
  assert.deepEqual(records[0].choices, { ...card, chosen: 1 });
  assert.equal(records[1].choices, undefined);
  assert.equal(records[2].choices, undefined);
  const restored = await restoreHistoryMessages({ id: "s", messages: JSON.parse(JSON.stringify(records)) }, { getImage: async () => null, readImage: async () => ({ dataUrl: "", mediaType: "", base64: "" }) });
  assert.deepEqual(restored[0].choices, { ...card, chosen: 1 });
  assert.deepEqual(normalizeMessage(restored[0]).choices, { ...card, chosen: 1 });
  assert.equal(normalizeMessage({ role: "user", displayText: "x", choices: card }).choices, undefined);
});

test("刷新后：选过的显示已选、其他变灰；没选的只在最新一条回答上能点；刚流完的那张不画第二遍", () => {
  resetTeacherTurns();
  const chosen = renderToStaticMarkup(React.createElement(StoredTeacherChoices, { message: { id: "t1", role: "assistant", choices: { ...card, chosen: 1 } }, live: true, onChoose: noop }));
  assert.match(chosen, /is-chosen[^>]*disabled[^>]*aria-pressed="true"[^>]*>.*等会儿.*已选/s);
  assert.match(chosen, /aria-pressed="false"[^>]*data-choice-action="start_review"[^>]*>现在复习/);
  assert.equal((chosen.match(/disabled=""/g) || []).length, 2, "nothing can be tapped after a pick");
  const open = renderToStaticMarkup(React.createElement(StoredTeacherChoices, { message: { id: "t2", role: "assistant", choices: card }, live: true, onChoose: noop }));
  assert.doesNotMatch(open, /disabled/);
  const stale = renderToStaticMarkup(React.createElement(StoredTeacherChoices, { message: { id: "t3", role: "assistant", choices: card }, live: false, onChoose: noop }));
  assert.equal((stale.match(/disabled=""/g) || []).length, 2, "an older unanswered card is greyed");
  recordTeacherEvent("t4", { event: "choices", data: card });
  assert.equal(renderToStaticMarkup(React.createElement(StoredTeacherChoices, { message: { id: "t4", role: "assistant", choices: card }, live: true, onChoose: noop })), "");
  assert.equal(renderToStaticMarkup(React.createElement(StoredTeacherChoices, { message: { id: "t5", role: "user", choices: card }, live: true, onChoose: noop })), "");
  resetTeacherTurns();
});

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
    finish(text = "好的。") { current().enqueue(enc("delta", { text })); current().enqueue(enc("done", { finishReason: "stop" })); current().close(); },
    restore() { globalThis.fetch = original; },
  };
}
async function waitFor(condition: () => boolean) {
  for (let n = 0; n < 1500 && !condition(); n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
  assert.ok(condition(), "expected hook state within 3s");
}
const solveSession = { id: "entry-solve", createdAt: "Sat 2026-10-24 8:00 AM CST (UTC+08:00)", title: "Equation", subject: "math", problem: "解 x + 2 = 5", hadImage: false };
const solveInitial = [
  { id: "msg-1-question", role: "user", displayText: "题目：解 x + 2 = 5", apiContent: "解 x + 2 = 5", imageObjects: [], imageDataUrls: [] },
  { id: "msg-2-teacher", role: "assistant", displayText: "你打算先做哪一步？", apiContent: "你打算先做哪一步？", imageDataUrls: [] },
];
async function solveHarness() {
  let api: any;
  const saved: any[] = [];
  const ownerId = "review-entry-owner";
  const deps = {
    accessToken: "offline-token", user: { id: ownerId }, refreshSession: async () => ({ access_token: "offline-token" }), clearSession: noop,
    authSessionMessage: "expired", allFreeMode: true, isAdmin: false, applyUsageResult: noop, onQuotaExhausted: noop,
    setSubscriptionNotice: noop, maxImagesThisTurn: 4, subject: "math", defaultSolveSubject: "math", defaultSubject: "math",
    handleSubjectChange: noop, handleTabChange: noop, tab: "solve", problemText: solveSession.problem, setProblemText: noop,
    setChatInput: noop, setClassificationEditorEntryId: noop, setStopConfirmAction: noop, historyOwnerId: ownerId, historySessions: [],
    canPersistHistory: () => false, persistHistorySnapshot: async () => true,
    persistChatHistory: async () => true, persistExplainHistory: async () => true, makeSessionId: () => "new-entry-session", confirmStop: (run: () => void) => run(),
    questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
  };
  function Probe() { api = useSolve(deps); return null; }
  const view = await mount(() => React.createElement(Probe));
  return { view, saved, get api() { return api; } };
}

test("做题页：最后一条流式回答带上 choices；点选项时先把 chosen 写进那条老师消息，再发学生的话", async () => {
  resetTeacherTurns();
  const server = streamServer();
  const app = await solveHarness();
  try {
    await act(async () => { await app.api.resumeHistorySession(solveSession, structuredClone(solveInitial), {}); });
    let sending!: Promise<void>;
    await act(async () => { sending = app.api.runTurn("我先减 2", false, [], {}); });
    await waitFor(() => server.channels.length === 1);
    await act(async () => { server.emit("choices", card); });
    await act(async () => { server.finish("对。今天还有几项该复习了。"); await sending; });
    await waitFor(() => !app.api.aiBusy && Boolean(app.api.conversation.at(-1)?.choices));
    const teacher = app.api.conversation.at(-1);
    assert.equal(teacher.role, "assistant");
    assert.deepEqual(teacher.choices, card);
    assert.deepEqual(historyImages.buildHistoryMessageRecords({ id: "s1" }, app.api.conversation).at(-1).choices, card);

    await act(async () => { app.api.acceptTeacherChoice("等会儿", { messageId: teacher.id, index: 1 }); });
    await waitFor(() => server.channels.length === 2);
    const marked = app.api.conversation.find((message: any) => message.id === teacher.id);
    assert.deepEqual(marked.choices, { ...card, chosen: 1 });
    assert.equal(app.api.conversation.at(-2).displayText, "等会儿");
    assert.doesNotMatch(JSON.stringify(server.requests[1].messages), /chosen|start_review/, "the stored card is never sent to the model");
    await act(async () => { server.finish("好，等会儿再说。"); });
    await waitFor(() => !app.api.aiBusy);
    assert.deepEqual(app.api.conversation.find((message: any) => message.id === teacher.id).choices.chosen, 1);
  } finally { app.view.unmount(); server.restore(); resetTeacherTurns(); }
});

test("「现在复习」带着选择开始：同一次保存里写上 chosen，再放学生那句和第一项", async () => {
  const seen: any[] = [];
  let conversation: any[] = [{ id: "t1", role: "assistant", displayText: "今天有 1 项该复习了", choices: card }];
  const session = createReviewChatSession({
    ownerId: () => "owner-choice",
    items: () => ({ available: [item("card", "c1")], due: [item("card", "c1")] }),
    content: () => ({ kind: "card", front: "front", back: "back" }),
    persistGrade: () => true, canExecute: () => true,
    sessionId: () => "s1",
    apply: async (update: any, options: any) => { conversation = update(conversation); seen.push(options); return true; },
    makeId: (() => { let n = 0; return () => `m${++n}`; })(),
    store: { read: () => null, write: noop, clear: noop },
    title: () => "复习",
  });
  session.load();
  assert.equal(await session.start({ learnerLine: "现在复习", choice: { messageId: "t1", index: 0 } }), true);
  assert.deepEqual(conversation[0].choices, { ...card, chosen: 0 });
  assert.equal(conversation[1].displayText, "现在复习");
  assert.equal(conversation[2].review.kind, "card");
  assert.deepEqual(seen[0], { createSession: { title: "复习" } });
  const page = read("src/solve/SolvePage.tsx");
  assert.match(page, /reviewChat\.start\(\{ learnerLine: label, \.\.\.\(pick \? \{ choice: pick \} : \{\}\) \}\)/);
  assert.match(read("src/solve/TeacherToolActions.tsx"), /onChooseChoice\(selected, action, typeof index === "number" \? \{ messageId, index \} : undefined\)/);
});
