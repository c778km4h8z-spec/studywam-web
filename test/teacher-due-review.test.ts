import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { showTeacherDueReview } = await vite.ssrLoadModule("/src/teacher/teacherDueReview.ts");
const { canExecuteReview } = await vite.ssrLoadModule("/src/review/reviewAccess.ts");
const { teacherReviewCopy } = await vite.ssrLoadModule("/src/copy/teacherReview.ts");
const { teacherToolsCopy } = await vite.ssrLoadModule("/src/copy/teacherTools.ts");
const { default: SolvePage } = await vite.ssrLoadModule("/src/solve/SolvePage.tsx");
test.after(() => vite.close());

const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);
const noop = () => {};

function page(extra: Record<string, unknown> = {}) {
  return React.createElement(SolvePage, {
    SUBJECTS: { math: { label: "数学" } }, solveSubject: "math", conversation: [],
    onToggleSessionCompleted: noop, entitlement: {}, handleTabChange: noop,
    problemImages: [], maxImagesThisTurn: 4, handleImageSelect: noop, setProblemImages: noop,
    problemText: "", setProblemText: noop, aiBusy: false, runTurn: noop, onStopGenerating: noop,
    chatImages: [], handleChatImageSelect: noop, setChatImages: noop, chatInput: "", setChatInput: noop,
    onFinishRedoReview: async () => ({ ok: true }), onLastStoppedAction: noop, resetSolve: noop,
    hasFeature: () => true, setLocalStorageError: noop, setLastSavedEntryId: noop, setSavingEntry: noop,
    addEntry: async () => null, UNCLASSIFIED_TOPIC: "unclassified", UNFILLED_REASON: "unfilled", setSavedMsg: noop,
    entries: [], LocalStudyStorageError: Error, UsageBlockedNotice: () => null, MathText, VoiceInputButton: () => null,
    greeting: "Ready", onSelectHomeworkIssue: noop, onSelectPendingQuestion: noop,
    questionDoneIds: [], onBackToQuestionList: noop,
    onViewFullRedoConversation: noop,
    reviewDueCount: 5, onStartReview: noop,
    ...extra,
  });
}

test("the opening line uses the badge count, and a locked plan or an empty count shows nothing", () => {
  assert.equal(teacherReviewCopy.due(5), "今天有 5 项该复习了");
  assert.equal(teacherReviewCopy.start, "开始复习");
  assert.equal(teacherReviewCopy.start, teacherToolsCopy.followUp.open_review);
  const open = { count: 5, canReview: true, redo: false, reviewing: false, restoring: false };
  assert.equal(showTeacherDueReview(open), true);
  assert.equal(showTeacherDueReview({ ...open, count: 0 }), false);
  assert.equal(showTeacherDueReview({ ...open, canReview: false }), false);
  assert.equal(showTeacherDueReview({ ...open, redo: true }), false);
  assert.equal(showTeacherDueReview({ ...open, reviewing: true }), false);
  assert.equal(showTeacherDueReview({ ...open, restoring: true }), false);
  assert.equal(canExecuteReview(() => true), true);
  assert.equal(canExecuteReview(() => false), false);
  assert.equal(canExecuteReview((key: string) => key === "flashcards"), true, "cards alone can be reviewed");
  assert.equal(canExecuteReview((key: string) => key === "wrongBook" || key === "solve"), true);
  assert.equal(canExecuteReview((key: string) => key === "wrongBook"), false, "wrong-book review also needs solve");
});

test("a blank teacher page with due reviews shows the line and the button; none, a lock, a redo, or a running review does not", () => {
  const line = "今天有 5 项该复习了";
  const shown = renderToStaticMarkup(page());
  assert.match(shown, /今天有 5 项该复习了/);
  assert.match(shown, /msc-teacher-due/);
  assert.equal(renderToStaticMarkup(page({ reviewDueCount: 0 })).includes(line), false);
  assert.equal(renderToStaticMarkup(page({ hasFeature: () => false })).includes(line), false);
  assert.equal(renderToStaticMarkup(page({ hasFeature: (key: string) => key === "flashcards" })).includes(line), true);
  assert.equal(renderToStaticMarkup(page({ activeEntryId: "wrong-1" })).includes(line), false);
  // F19 R3: a review already running in the conversation (not the old checkpoint restore) hides the line.
  const running = { view: { active: true, paused: false, position: 1, total: 5, currentMessageId: "", busy: false, error: "", dueCount: 5 },
    start: async () => true, stop: async () => true, grade: async () => true, retry: async () => true, isCurrent: () => false,
    requestContext: () => ({}), cardBack: () => "", stuckPoint: () => "" };
  assert.equal(renderToStaticMarkup(page({ reviewChat: running })).includes(line), false);
  assert.equal(renderToStaticMarkup(page({
    conversation: [{ id: "u1", role: "user", displayText: "hi", apiContent: "hi" }],
  })).includes(line), false);
});

test("the desk keeps one review card: the teacher's line replaces it, and it stays when the line is absent", () => {
  const withLine = renderToStaticMarkup(page());
  assert.match(withLine, /msc-teacher-due/);
  assert.doesNotMatch(withLine, /paper-review-note/, "老师已经说了今天要复习，桌上不再放第二张");
  assert.doesNotMatch(withLine, /paper-desk-title/);
  const locked = renderToStaticMarkup(page({ hasFeature: () => false }));
  assert.doesNotMatch(locked, /msc-teacher-due/);
  assert.match(locked, /paper-review-note/, "复习被锁时桌面照旧");
  const none = renderToStaticMarkup(page({ reviewDueCount: 0, lastStoppedSession: { certainty: "resume", title: "上次的题", session: { id: "s1", messages: [], activeDurationMs: 30000 } } }));
  assert.doesNotMatch(none, /msc-teacher-due/);
  assert.match(none, /paper-review-note/, "没有到期复习时桌面照旧");
  assert.match(none, /聊了 0 轮 · 不到 1 分钟/);
  assert.doesNotMatch(none, /约/, "用时前面不再拼「约」");
});

test("deskLayout: the review card is dropped only while the teacher's line is shown", async () => {
  const { deskLayout } = await vite.ssrLoadModule("/src/teacher/teacherDueReview.ts");
  assert.deepEqual(deskLayout({ hasLastStopped: false, dueCount: 5, teacherPromptShown: true }), { desk: false, reviewNote: false });
  assert.deepEqual(deskLayout({ hasLastStopped: true, dueCount: 5, teacherPromptShown: true }), { desk: true, reviewNote: false });
  assert.deepEqual(deskLayout({ hasLastStopped: false, dueCount: 5, teacherPromptShown: false }), { desk: true, reviewNote: true });
  assert.deepEqual(deskLayout({ hasLastStopped: false, dueCount: 0, teacherPromptShown: false }), { desk: false, reviewNote: true });
});

test("the blank-page button starts today's review", async () => {
  let started = 0;
  const view = await mount(() => page({ onStartReview: () => { started += 1; } }));
  try {
    await view.click(".msc-teacher-due button");
    assert.equal(started, 1);
    assert.equal(view.find(".msc-teacher-due button").textContent, "开始复习");
  } finally { view.unmount(); }
});
