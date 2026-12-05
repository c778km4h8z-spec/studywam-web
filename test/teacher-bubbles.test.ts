import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import { createServer } from "vite";
import { readFileSync } from "node:fs";

// S7：主页老师对话是气泡式的一条连续对话。有旧段且今天为空时没有欢迎页；没有旧段的新用户照旧。
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: SolvePage } = await vite.ssrLoadModule("/src/solve/SolvePage.tsx");
const { HomePaneBackProvider } = await vite.ssrLoadModule("/src/home/homePaneBack.tsx");
test.after(() => vite.close());

function propsFor(conversation: any[]): any {
  const noop = () => {};
  const Text = ({ text }: { text: string }) => React.createElement("span", null, text);
  const Button = ({ label = "语音输入题目" }: { label?: string }) => React.createElement("button", null, label);
  return {
    SUBJECTS: { math: { label: "数学" } },
    solveSubject: "math",
    activeEntryId: null,
    localStorageError: "",
    usageCheckError: "",
    conversation,
    usageBlocked: false,
    entitlement: { allowedModels: ["default"] },
    handleTabChange: noop,
    selectedModel: "default",
    handleSolveModelChange: noop,
    canUploadImages: true,
    problemImages: [],
    maxImagesThisTurn: 4,
    handleImageSelect: noop,
    setProblemImages: noop,
    imgError: "",
    problemText: "一次函数题",
    setProblemText: noop,
    aiBusy: false,
    runTurn: noop,
    chatImages: [],
    chatImageBusy: false,
    chatImgError: "",
    handleChatImageSelect: noop,
    setChatImages: noop,
    chatInput: "",
    setChatInput: noop,
    apiError: "",
    apiErrorRefunded: false,
    retryContext: null,
    retryAssistantReply: noop,
    onFinishRedoReview: noop,
    resetSolve: noop,
    savedMsg: "",
    hasFeature: () => true,
    savingEntry: false,
    setLocalStorageError: noop,
    setLastSavedEntryId: noop,
    setSavingEntry: noop,
    addEntry: noop,
    UNCLASSIFIED_TOPIC: "未分类",
    UNFILLED_REASON: "未填写",
    setSavedMsg: noop,
    lastSavedEntryId: null,
    setClassificationEditorEntryId: noop,
    classificationEditorEntryId: null,
    entries: [],
    chaptersFor: () => [],
    addCustomChapter: noop,
    saveClassification: noop,
    LocalStudyStorageError: Error,
    UsageBlockedNotice: Text,
    ModelPicker: () => null,
    hideModelPicker: true,
    MathText: Text,
    VoiceInputButton: Button,
    ClassificationEditor: () => null,
    greeting: "晚上好",
    activeSolveSource: "manual",
    onSelectHomeworkIssue: noop,
    onHomeworkFeedback: noop,
  };
}


const older = (id: string, updatedAt: string) => ({
  id, historyType: "solve", title: `题 ${id}`, problem: `问题 ${id}`, createdAt: updatedAt, updatedAt,
  messages: [{ role: "user", displayText: `问 ${id}` }, { role: "assistant", displayText: `答 ${id}` }],
});
const thread = (sessions: any[]) => ({ ownerId: "u1", sessions });
const inHomePane = (props: any) => renderToString(React.createElement(HomePaneBackProvider, { value: { label: "老师", onBack: () => {} } }, React.createElement(SolvePage, props)));

test("有旧段且今天为空：没有问候卡、「摊在桌上的」和首页大输入框，只有气泡输入条和复习事件行", () => {
  const html = inHomePane({
    ...propsFor([]),
    teacherThread: thread([older("a", "2026-11-05T10:00:00Z")]),
    onStartReview: () => {}, reviewDueCount: 3,
  });
  assert.match(html, /is-teacher-bubbles/);
  assert.doesNotMatch(html, /晚上好|paper-home-sheet|paper-desk-title|msc-home-composer/);
  assert.equal(html.match(/<textarea/g)?.length, 1, "只有底部一个输入条");
  assert.match(html, /msc-chat-composer/);
  assert.match(html, /teacher-due-event/);
  assert.match(html, /今天有 3 项该复习了/);
  assert.match(html, /开始复习/);
});

test("没有任何旧段的新用户照旧显示欢迎页；不在主页老师窗格也不变", () => {
  const fresh = inHomePane({ ...propsFor([]), teacherThread: thread([]) });
  assert.match(fresh, /晚上好/);
  assert.match(fresh, /msc-home-composer/);
  assert.doesNotMatch(fresh, /is-teacher-bubbles/);
  const outside = renderToString(React.createElement(SolvePage, { ...propsFor([]), teacherThread: thread([older("a", "2026-11-05T10:00:00Z")]) }));
  assert.match(outside, /晚上好/);
  assert.doesNotMatch(outside, /is-teacher-bubbles/);
});

test("今天已经有对话：转录带气泡类，旧段在上；重做错题不走气泡", () => {
  const conversation = [{ id: "m1", role: "user", displayText: "题目", apiContent: "题目", imageDataUrls: [], imageObjects: [] }, { id: "m2", role: "assistant", displayText: "先看条件", apiContent: "先看条件", imageDataUrls: [], imageObjects: [] }];
  const html = inHomePane({ ...propsFor(conversation), teacherThread: thread([older("a", "2026-11-05T10:00:00Z")]) });
  assert.match(html, /is-teacher-bubbles/);
  assert.match(html, /teacher-bubble-lane/);
  assert.match(html, /msc-working-line is-solve is-bubbles/);
  const redo = inHomePane({ ...propsFor(conversation), activeEntryId: "e1", entries: [{ id: "e1" }], teacherThread: thread([older("a", "2026-11-05T10:00:00Z")]) });
  assert.doesNotMatch(redo, /is-teacher-bubbles|is-bubbles/);
});

test("气泡样式：只用主题变量，不用阴影，输入条是胶囊，学生靠右老师靠左", () => {
  const css = readFileSync(new URL("../src/teacherThread/teacherBubbles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /box-shadow|#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  assert.match(css, /max-width:\s*760px/);
  assert.match(css, /align-self:\s*flex-start[\s\S]*max-width:\s*88%/);
  assert.match(css, /align-self:\s*flex-end[\s\S]*max-width:\s*80%/);
  assert.match(css, /\.msc-chat-composer\.msc-composer \{[^}]*border-radius:\s*var\(--radius-own\)/);
  assert.match(css, /data-system-event/);
});
