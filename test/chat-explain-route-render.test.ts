import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { renderRouteAtPath } from "./support-route-render.ts";

// Reuse Vite's SSR module runner across cases; each render still creates a new
// AuthProvider, MemoryRouter, and React tree in renderRouteAtPath.
const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
test.after(async () => {
  await vite.close();
});

const noop = () => {};

function MathTextStub({ text }: { text: string }) {
  return React.createElement("span", null, String(text ?? ""));
}
function VoiceInputButtonStub() {
  return React.createElement("button", { type: "button" }, "语音");
}
function UsageBlockedNoticeStub() {
  return React.createElement("div", { "data-testid": "usage-blocked" }, "用量已用完");
}

function chatThread(overrides: Record<string, unknown> = {}) {
  return {
    conversation: [],
    input: "",
    setInput: noop,
    images: [],
    setImages: noop,
    busy: false,
    error: "",
    errorRefunded: false,
    retryContext: null,
    phase: "preparing",
    send: noop,
    retry: noop,
    stop: noop,
    reset: noop,
    resume: noop,
    ...overrides,
  };
}

function chatRouteProps(overrides: Record<string, unknown> = {}) {
  return {
    greeting: "今天想聊点什么？",
    thread: chatThread(),
    localStorageError: "",
    usageCheckError: "",
    usageBlocked: false,
    canUploadImages: true,
    maxImagesThisTurn: 4,
    imageBusy: false,
    imageError: "",
    MathText: MathTextStub,
    VoiceInputButton: VoiceInputButtonStub,
    entitlement: { accessMode: "site_free", reason: null },
    UsageBlockedNotice: UsageBlockedNoticeStub,
    handleTabChange: noop,
    actions: {
      openSubscription: noop,
      selectImages: noop,
      removeImage: noop,
    },
    ...overrides,
  };
}

function explainRouteProps(overrides: Record<string, unknown> = {}) {
  return {
    SUBJECTS: { math: { label: "数学" }, general: { label: "其他" } },
    subject: "math",
    usageCheckError: "",
    usageBlocked: false,
    entitlement: { accessMode: "site_free", reason: null },
    handleTabChange: noop,
    explainProblem: "",
    setExplainProblem: noop,
    explainBusy: false,
    explainThinkingPhase: "preparing",
    canUploadImages: true,
    explainImages: [],
    maxImagesThisTurn: 4,
    setExplainImages: noop,
    explainImgError: "",
    explainText: "",
    setExplainText: noop,
    explainError: "",
    explainErrorRefunded: false,
    explainRetryable: false,
    explainFeedback: "",
    explainMessages: [],
    explainSessionCompleted: false,
    explainFollowUpInput: "",
    setExplainFollowUpInput: noop,
    UsageBlockedNotice: UsageBlockedNoticeStub,
    VoiceInputButton: VoiceInputButtonStub,
    MathText: MathTextStub,
    actions: {
      check: noop,
      stop: noop,
      followUp: noop,
      toggleSessionCompleted: noop,
      selectImages: noop,
      saveMissedPoint: async () => ({ entryId: "entry-1" }),
    },
    ...overrides,
  };
}

test("/chat 由 Router 挂载 ChatRoute，空对话时先给问候和输入框", async () => {
  const rendered = await renderRouteAtPath(vite, "/chat", { chat: chatRouteProps() });

  assert.match(rendered, /聊天/);
  assert.match(rendered, /今天想聊点什么？/);
  assert.match(rendered, /告诉我你的灵感…/);
});

test("/chat 已有对话时渲染消息和轮次，并给出新对话入口", async () => {
  const rendered = await renderRouteAtPath(vite, "/chat", {
    chat: chatRouteProps({
      thread: chatThread({
        conversation: [
          { role: "user", apiContent: "帮我想个选题", displayText: "帮我想个选题", imageDataUrls: [] },
          { role: "assistant", apiContent: "可以从这三个方向入手", displayText: "可以从这三个方向入手", imageDataUrls: [] },
        ],
      }),
    }),
  });

  assert.match(rendered, /帮我想个选题/);
  assert.match(rendered, /可以从这三个方向入手/);
  assert.doesNotMatch(rendered, /聊天 · 第 \d+ 轮/, "聊天页不再写轮数（2026-10-25 用户决定），只留「新对话」");
  assert.match(rendered, /新对话/);
  // 有对话之后就不再显示问候语。
  assert.doesNotMatch(rendered, /今天想聊点什么？/);
});

test("/chat 用量被拦住时只显示提示，不显示输入框", async () => {
  const rendered = await renderRouteAtPath(vite, "/chat", {
    chat: chatRouteProps({ usageBlocked: true }),
  });

  assert.match(rendered, /usage-blocked/);
  assert.doesNotMatch(rendered, /告诉我你的灵感…/);
});

test("/chat 回复保留，额度耗尽时把非空会话输入框换成提示", async () => {
  const rendered = await renderRouteAtPath(vite, "/chat", {
    chat: chatRouteProps({
      usageBlocked: true,
      thread: chatThread({ conversation: [
        { role: "user", apiContent: "帮我想个选题", displayText: "帮我想个选题", imageDataUrls: [] },
        { role: "assistant", apiContent: "可以从这三个方向入手", displayText: "可以从这三个方向入手", imageDataUrls: [] },
      ] }),
    }),
  });

  assert.match(rendered, /可以从这三个方向入手/);
  assert.match(rendered, /usage-blocked/);
  assert.doesNotMatch(rendered, /告诉我你的灵感…/);
});

test("/chat 正在生成时保留输入框和停止入口，不提前显示额度提示", async () => {
  const rendered = await renderRouteAtPath(vite, "/chat", {
    chat: chatRouteProps({
      usageBlocked: true,
      thread: chatThread({ busy: true, conversation: [
        { role: "user", apiContent: "再举个例子", displayText: "再举个例子", imageDataUrls: [] },
      ] }),
    }),
  });

  assert.match(rendered, /告诉我你的灵感…/);
  assert.doesNotMatch(rendered, /usage-blocked/);
});

test("/explain 由 Router 挂载 ExplainRoute，先进入写讲解的阶段", async () => {
  const rendered = await renderRouteAtPath(vite, "/explain", { explain: explainRouteProps() });

  assert.match(rendered, /数学 · 我来讲/);
  assert.match(rendered, /把你的思路讲一遍/);
  assert.match(rendered, /检查我的讲解/);
  assert.match(rendered, /比如：我先把已知量列出来，然后……/);
});

test("/explain 的 SSR 加载态保留可编辑题面，真实编辑器在客户端按需加载", async () => {
  const hadWindow = "window" in globalThis;
  const previousWindow = (globalThis as any).window;
  try {
    const problem = String.raw`第 2 题：若 $A=\begin{pmatrix}1&-1\\0&1\end{pmatrix}$，证明 $A^n$ 的表达式。`;
    // ExplainPage 在真实桌面端默认展开题面条；给 SSR 夹具同样的 media
    // 结果，才能断言实际展开后的编辑器，而不是仅断言折叠态摘要。
    (globalThis as any).window = { matchMedia: () => ({ matches: true }) };
    const rendered = await renderRouteAtPath(vite, "/explain", {
      explain: explainRouteProps({ explainProblem: problem }),
    }, true);

    assert.match(rendered, /id="explain-problem-input"/);
    assert.match(rendered, /<textarea[^>]+id="explain-problem-input"/);
    assert.match(rendered, /aria-label="题目文字（可编辑）"/);
    assert.ok(rendered.includes(problem.replaceAll("&", "&amp;")), "加载期间完整保留原题，不能丢掉公式源码");
  } finally {
    if (hadWindow) (globalThis as any).window = previousWindow;
    else delete (globalThis as any).window;
  }
});

test("/explain 闲聊学科换一套输入提示，其余行为不变", async () => {
  const rendered = await renderRouteAtPath(vite, "/explain", {
    explain: explainRouteProps({ subject: "general" }),
  });

  assert.match(rendered, /其他 · 我来讲/);
  assert.match(rendered, /写下你的解释、论证或语言表达，我帮你检查…/);
});

test("/explain 有反馈时切到反馈阶段，并带上得分与结论", async () => {
  const rendered = await renderRouteAtPath(vite, "/explain", {
    explain: explainRouteProps({
      explainProblem: "求 f(x) 的导数",
      explainText: "我用了链式法则",
      explainFeedback: JSON.stringify({
        verdict: "整体思路对，第二步换元写反了",
        correct: ["选对了链式法则"],
        missed: ["没有说明内外层"],
        next: "重做一次第二步",
        score: { earned: 3, total: 4 },
      }),
    }),
  });

  assert.match(rendered, /3\/4/);
  assert.match(rendered, /整体思路对，第二步换元写反了/);
  assert.match(rendered, /选对了链式法则/);
  assert.match(rendered, /没有说明内外层/);
  // 反馈阶段提供追问入口。
  assert.match(rendered, /追问某一点…/);
});

test("/explain 逐句批注把原文和批注分栏，并提供重修入口", async () => {
  const source = "先列出速度公式，再代入时间。";
  const start = source.indexOf("速度公式");
  const rendered = await renderRouteAtPath(vite, "/explain", {
    explain: explainRouteProps({
      explainProblem: "求速度",
      explainText: source,
      explainFeedback: JSON.stringify({ verdict: "需要补充单位", correct: [], missed: ["单位"], next: "重做", score: { earned: 3, total: 4 } }),
      explainAnnotations: [{
        schemaVersion: 1,
        annotationId: "annotation-render-1",
        sessionId: "explain-session-1",
        explanationMessageId: "msg-1700000000000-answer",
        revisionId: "revision-render-1",
        quote: "速度公式",
        start,
        end: start + "速度公式".length,
        comment: "这里的公式选择正确。",
        kind: "strength",
        source: "ai",
      }],
      explainRevisionHistory: [{
        schemaVersion: 1,
        id: "revision-render-1",
        explanationMessageId: "msg-1700000000000-answer",
        text: source,
        feedback: "需要补充单位",
        annotations: [],
        createdAt: "2026-09-14T00:00:00.000Z",
      }],
      onBeginExplainRevision: noop,
    }),
  });
  assert.match(rendered, /逐句批注/);
  assert.match(rendered, /速度公式/);
  assert.match(rendered, /这里的公式选择正确/);
  assert.match(rendered, /再讲一遍/);
  assert.doesNotMatch(rendered, /数学排版预览/);
});

test("/explain 用量被拦住时只显示提示", async () => {
  const rendered = await renderRouteAtPath(vite, "/explain", {
    explain: explainRouteProps({ usageBlocked: true }),
  });

  assert.match(rendered, /usage-blocked/);
  assert.doesNotMatch(rendered, /把你的思路讲一遍/);
});

test("/explain 用量耗尽后保留反馈并在追问输入框位置显示提示", async () => {
  const rendered = await renderRouteAtPath(vite, "/explain", {
    explain: explainRouteProps({
      usageBlocked: true,
      explainProblem: "求 f(x) 的导数",
      explainText: "我用了链式法则",
      explainFeedback: JSON.stringify({ verdict: "整体思路正确", correct: [], missed: [], next: "继续练习", score: { earned: 4, total: 4 } }),
      sessionActions: React.createElement("div", null, "feedback-actions"),
    }),
  });

  assert.match(rendered, /整体思路正确/);
  assert.match(rendered, /feedback-actions/);
  assert.match(rendered, /usage-blocked/);
  assert.doesNotMatch(rendered, /追问某一点…/);
});

test("/explain 额度已耗尽但回答仍在生成时保留追问输入框", async () => {
  const rendered = await renderRouteAtPath(vite, "/explain", {
    explain: explainRouteProps({
      usageBlocked: true,
      explainBusy: true,
      explainFeedback: JSON.stringify({ verdict: "需要补充一步", correct: [], missed: [], next: "解释下一步", score: { earned: 2, total: 4 } }),
    }),
  });

  assert.match(rendered, /追问某一点…/);
  assert.doesNotMatch(rendered, /usage-blocked/);
});
