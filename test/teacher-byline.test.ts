import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import React, { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });
Object.defineProperty(globalThis, "CustomEvent", { value: window.CustomEvent, configurable: true });

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const vite = await createServer({
  root, configFile: false, server: { middlewareMode: true, hmr: false },
  appType: "custom", logLevel: "silent",
});
const { default: TeacherByline } = await vite.ssrLoadModule("/src/teacher/TeacherByline.tsx");
const { default: WorkingLineTranscript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
const { default: SolvePage } = await vite.ssrLoadModule("/src/solve/SolvePage.tsx");
const { default: ExplainPage } = await vite.ssrLoadModule("/src/explain/ExplainPage.tsx");
const { default: ChatPage } = await vite.ssrLoadModule("/src/chat/ChatPage.tsx");
const { saveTeacherProfile } = await vite.ssrLoadModule("/src/teammates/teacherProfile.ts");
const { ACCOUNT_LOCAL_STORAGE_KEYS, removeAccountStorageValue } = await vite.ssrLoadModule("/src/account/localAccountStorage.ts");
const { teacherToolsCopy } = await vite.ssrLoadModule("/src/copy/teacherTools.ts");
const { searchCopy } = await vite.ssrLoadModule("/src/copy/search.ts");
const { memoryCopy } = await vite.ssrLoadModule("/src/copy/memory.ts");
const { statusPhrasesFor } = await vite.ssrLoadModule("/src/ui/statusPhrases.ts");
test.after(() => vite.close());

const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);
const noop = () => {};
const NAMED = "老师 正在想…";
const ownerId = "u4-byline-test";

function profile(name: string) {
  return { id: "teacher", role: "teacher", name, personality: "", speakingStyle: "", teachingStyle: "" };
}

function forgetProfile() {
  removeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.teacherProfile);
  removeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.teacherProfileUpdatedAt);
}

test("the byline is the teacher face plus the current name, and a persona change updates it", async () => {
  const fresh = renderToStaticMarkup(React.createElement(TeacherByline, null));
  assert.match(fresh, /data-speaker="teacher"/);
  assert.match(fresh, /class="msc-teacher-byline"/);
  assert.doesNotMatch(fresh, /is-small/);
  assert.match(fresh, /msc-teacher-byline-name">老师</);
  assert.match(fresh, /aria-hidden="true"/);

  const small = renderToStaticMarkup(React.createElement(TeacherByline, { size: "small" }));
  assert.match(small, /msc-teacher-byline is-small/);

  saveTeacherProfile(ownerId, profile("林老师"));
  const view = await mount(() => React.createElement(TeacherByline, { ownerId }));
  try {
    assert.equal(view.find(".msc-teacher-byline-name").textContent, "林老师");
    await act(async () => { saveTeacherProfile(ownerId, profile("周老师")); });
    assert.equal(view.find(".msc-teacher-byline-name").textContent, "周老师");
  } finally {
    view.unmount();
    forgetProfile();
  }
});

const reasoning = "我把两边同时减 2，得到 3x = -3，所以 x = 1。";
function checkFor(text: string) {
  const span = (quote: string) => ({ quote, start: text.indexOf(quote), end: text.indexOf(quote) + quote.length });
  return {
    verdict: "第二步符号写反了。",
    correct: ["先减 2 的想法是对的"],
    missed: ["3x 应该等于 3"],
    next: "把 3x = 3 再解一遍",
    score: { earned: 2, total: 4 },
    annotations: [
      { ...span("3x = -3"), comment: "5 - 2 是 3，不是 -3。", kind: "correction" },
      { ...span("同时减 2"), comment: "两边一起减，这一步想得对。", kind: "strength" },
    ],
    sourceText: text,
  };
}

test("paper replies do not repeat the teacher's name; the student's notes stay on the student message", () => {
  const html = renderToStaticMarkup(React.createElement(WorkingLineTranscript, {
    mode: "solve",
    MathText,
    messages: [
      { id: "q", role: "user", displayText: "题目：解方程" },
      { id: "a1", role: "assistant", displayText: "你先做了哪一步？" },
      { id: "s1", role: "user", displayText: reasoning, explainCheck: checkFor(reasoning) },
      { id: "a2", role: "assistant", displayText: "符号再看一眼。" },
      { id: "a3", role: "assistant", displayText: "   " },
      { id: "a4", role: "assistant", displayText: "", imageDataUrls: ["data:image/png;base64,abcd"] },
    ],
  }));
  assert.doesNotMatch(html, /msc-teacher-byline/, "一对一的回复不再每段写一遍老师的名字");
  assert.equal(html.split('data-speaker="teacher"').length - 1, 4, "回复仍标成老师的话，只是不写名字");
  assert.match(html, /msc-explain-checked/);
  const student = html.match(/class="msc-line-answer"[^>]*>([\s\S]*?)<\/div><\/div>/);
  assert.ok(student, "student answer missing");
  assert.match(student[1], /msc-explain-checked/);
  assert.doesNotMatch(student[1], /msc-teacher-byline/);
  const opener = html.match(/class="msc-line-problem"[^>]*>/);
  assert.ok(opener);
  assert.doesNotMatch(opener[0], /data-speaker/);
  assert.match(html, /data-speaker="teacher"[^>]*class="msc-line-question"/);
});

test("chat and explain replies do not repeat the teacher's name; explain does not draw the solve-page notes", () => {
  const chat = renderToStaticMarkup(React.createElement(WorkingLineTranscript, {
    mode: "chat", MathText,
    messages: [
      { id: "u", role: "user", displayText: "你好" },
      { id: "a", role: "assistant", displayText: "在的" },
    ],
  }));
  const student = chat.match(/class="msc-line-answer is-chat"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(student);
  assert.doesNotMatch(student[1], /msc-teacher-byline/);
  assert.match(chat, /data-speaker="teacher"[^>]*class="msc-line-reply"/);
  assert.doesNotMatch(chat, /msc-teacher-byline/);

  const explain = renderToStaticMarkup(React.createElement(WorkingLineTranscript, {
    mode: "explain", MathText,
    messages: [
      { id: "u", role: "user", displayText: reasoning, explainCheck: checkFor(reasoning) },
      { id: "a", role: "assistant", displayText: "这里漏了一步。" },
    ],
  }));
  assert.doesNotMatch(explain, /msc-teacher-byline/);
  assert.match(explain, /data-speaker="teacher"[^>]*class="msc-line-feedback"/);
  assert.doesNotMatch(explain, /msc-explain-checked/);
});

function busyHtml(props: Record<string, unknown>) {
  return renderToStaticMarkup(React.createElement(ChatMessages, {
    conversation: [{ id: "u1", role: "user", displayText: "求 x" }],
    aiBusy: true,
    MathText,
    ...props,
  }));
}

test("the wait line never carries the teacher's name; specific phases keep their own line", () => {
  const thinking = busyHtml({ solveThinkingPhase: "reasoning", thinkingStartedAt: Date.now() - 5_000 });
  assert.doesNotMatch(thinking, new RegExp(NAMED));
  assert.doesNotMatch(thinking, /msc-teacher-byline|msc-teacher-thinking/);

  const checking = renderToStaticMarkup(React.createElement(ChatMessages, {
    conversation: [
      { id: "q", role: "user", displayText: "题目" },
      { id: "a", role: "assistant", displayText: "先看条件" },
      { id: "s", role: "user", displayText: "x = 1" },
      { id: "p", role: "assistant", displayText: "" },
    ],
    aiBusy: true, solveThinkingPhase: "reasoning", thinkingStartedAt: Date.now(), MathText,
  }));
  assert.doesNotMatch(checking, new RegExp(NAMED));
  assert.doesNotMatch(checking, /msc-teacher-byline|msc-teacher-thinking/);

  const drawing = renderToStaticMarkup(React.createElement(ChatMessages, {
    conversation: [{ id: "q", role: "user", displayText: "题目" }, { id: "a", role: "assistant", displayText: '<diagram>{"schemaVersion":1,"type":"plot"' }],
    aiBusy: true, solveThinkingPhase: "composing", MathText,
  }));
  assert.match(drawing, /画图…/);
  assert.doesNotMatch(drawing, /正在想…/);

  const discovering = busyHtml({ solveThinkingPhase: "discovering" });
  assert.match(discovering, /正在识别题目目录/);
  assert.doesNotMatch(discovering, /正在想…/);

  const searching = busyHtml({ solveThinkingPhase: "searching", statusPool: "chat" });
  assert.ok(searching.includes(searchCopy.searching));
  assert.doesNotMatch(searching, /正在想…/);

  const recalling = busyHtml({ solveThinkingPhase: "recalling" });
  assert.ok(recalling.includes(memoryCopy.recalling));
  assert.doesNotMatch(recalling, /正在想…/);

  const tool = busyHtml({ solveThinkingPhase: "teacherTool:explain", statusPool: "chat" });
  assert.ok(tool.includes(teacherToolsCopy.status.explain));
  assert.doesNotMatch(tool, /正在想…/);
});

test("solve, chat and explain headers show the teacher beside the page title", () => {
  const solve = renderToStaticMarkup(React.createElement(SolvePage, {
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
  }));
  const solveHeader = solve.match(/class="msc-session-header-start"[\s\S]*?<\/header>/);
  assert.ok(solveHeader);
  assert.match(solveHeader[0], /msc-teacher-byline/);
  assert.match(solveHeader[0], /msc-session-title[\s\S]*>数学</);
  assert.doesNotMatch(solveHeader[0], /数学 · 老师/, "头像旁已有「老师」，标题只写科目");
  assert.doesNotMatch(solveHeader[0], /助手|轮 ·|分钟/, "标题下不再写轮数和用时");
  assert.doesNotMatch(solveHeader[0], /msc-session-title[\s\S]*msc-teacher-byline/);

  const explain = renderToStaticMarkup(React.createElement(ExplainPage, {
    SUBJECTS: { math: { label: "数学" } }, subject: "math", entitlement: {}, handleTabChange: noop,
    explainProblem: "", setExplainProblem: noop, explainBusy: false, explainImages: [], maxImagesThisTurn: 4,
    handleExplainImageSelect: noop, setExplainImages: noop, explainText: "", setExplainText: noop,
    handleCheckExplain: noop, explainFeedback: "", onToggleExplainSessionCompleted: noop,
    explainFollowUpInput: "", setExplainFollowUpInput: noop, handleExplainFollowUp: noop, onStopExplain: noop,
    UsageBlockedNotice: () => null, VoiceInputButton: () => null, MathText,
  }));
  const explainHeader = explain.match(/class="msc-session-identity"[\s\S]*?<\/div>/);
  assert.ok(explainHeader);
  assert.match(explainHeader[0], /msc-teacher-byline/);
  assert.match(explainHeader[0], /数学 · 我来讲/);

  const chat = renderToStaticMarkup(React.createElement(ChatPage, {
    greeting: "晚上好",
    thread: {
      conversation: [], input: "", setInput: noop, images: [], busy: false, error: "",
      retry: noop, reset: noop, send: noop, stop: noop,
    },
    MathText, VoiceInputButton: () => null, entitlement: {}, UsageBlockedNotice: () => null, handleTabChange: noop,
  }));
  const chatHeader = chat.match(/class="msc-session-identity"[\s\S]*?<\/div>/);
  assert.ok(chatHeader);
  assert.match(chatHeader[0], /msc-teacher-byline/);
  assert.match(chatHeader[0], /聊天/);
});

test("paper replies use the existing teacher speaker color and do not add a new one", () => {
  const speaker = read("../src/teammates/speaker.css");
  assert.match(speaker, /\[data-speaker="teacher"\]\s*\{\s*--speaker:\s*var\(--ink\);\s*\}/);
  const byline = read("../src/teacher/teacherByline.css");
  assert.match(byline, /color:\s*var\(--speaker,\s*var\(--ink\)\)/);
  assert.doesNotMatch(byline, /#[0-9a-fA-F]{3,8}|rgb\(|hsl\(|--teacher/);
  const theme = read("../src/msc-theme.css");
  for (const rule of [".msc-line-question {", ".msc-line-reply {", ".msc-line-feedback {"]) {
    const block = theme.slice(theme.indexOf(rule));
    assert.match(block.slice(0, 500), /color:\s*var\(--speaker,\s*var\(--ink\)\)/, rule);
  }
  const feedback = theme.slice(theme.indexOf(".msc-line-feedback {"));
  assert.match(feedback.slice(0, 800), /border-left:\s*3px solid var\(--edge\)/);
  const paper = read("../src/paper-solve.css");
  assert.match(paper, /\.paper-solve-page \.msc-line-question \{ color: var\(--speaker, var\(--ink\)\); \}/);
});
