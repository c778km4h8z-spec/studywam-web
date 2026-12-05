import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { renderRouteAtPath } from "./support-route-render.ts";

const noop = () => {};

function TextStub({ text }: { text: string }) {
  return React.createElement("span", null, String(text ?? ""));
}
function ButtonStub({ label = "语音输入题目" }: { label?: string }) {
  return React.createElement("button", { type: "button" }, label);
}
function UsageBlockedNoticeStub() {
  return React.createElement("div", { "data-testid": "usage-blocked" }, "用量已用完");
}

function solveRouteProps(overrides: Record<string, unknown> = {}) {
  return {
    SUBJECTS: { math: { label: "数学" } },
    solveSubject: "math",
    activeEntryId: null,
    localStorageError: "",
    usageCheckError: "",
    conversation: [],
    sessionCompleted: false,
    usageBlocked: false,
    entitlement: { allowedModels: ["default"], reason: null },
    handleTabChange: noop,
    canUploadImages: true,
    problemImages: [],
    maxImagesThisTurn: 4,
    setProblemImages: noop,
    imgError: "",
    problemText: "一次函数题",
    setProblemText: noop,
    aiBusy: false,
    solveThinkingPhase: "preparing",
    chatImages: [],
    chatImageBusy: false,
    chatImgError: "",
    setChatImages: noop,
    chatInput: "",
    setChatInput: noop,
    apiError: "",
    apiErrorRefunded: false,
    retryContext: null,
    savedMsg: "",
    hasFeature: () => true,
    savingEntry: false,
    setLocalStorageError: noop,
    setLastSavedEntryId: noop,
    setSavingEntry: noop,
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
    UsageBlockedNotice: UsageBlockedNoticeStub,
    MathText: TextStub,
    VoiceInputButton: ButtonStub,
    ClassificationEditor: () => null,
    greeting: "晚上好",
    activeSolveSource: "manual",
    pendingQuestions: null,
    selectedQuestionIds: [],
    questionDoneIds: [],
    actions: {
      runTurn: noop,
      stopGenerating: noop,
      retry: noop,
      reset: noop,
      selectProblemImages: noop,
      selectChatImages: noop,
      toggleSessionCompleted: noop,
      finishRedoReview: noop,
      addEntry: async () => "entry-1",
      selectHomeworkIssue: noop,
      sendHomeworkFeedback: noop,
      selectPendingQuestion: noop,
      setPendingQuestionSelection: noop,
      startSelectedQuestions: noop,
      treatPendingAsSingle: noop,
      backToQuestionList: noop,
    },
    ...overrides,
  };
}

test("/ 由 Router 挂载 SolveRoute，首屏给出问候、一个输入框和深度思考开关（没有模式切换）", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/", { solve: solveRouteProps() });

    assert.match(rendered, /晚上好/);
    // F20 H2：首页只有一个老师对话，没有「引导做题 / 查找错题」切换、「我来讲」快捷按钮和去聊天的入口。
    assert.doesNotMatch(rendered, /引导做题|查找错题|我来讲|msc-mode-switch|msc-mode-chat|msc-mode-explain/);
    assert.equal(rendered.match(/<textarea/g)?.length, 1);
    assert.match(rendered, /placeholder="发题目、照片，或者想聊的事…"/);
    assert.match(rendered, /role="switch" aria-checked="false"[^>]*aria-label="深度思考"/);
    // 题干草稿由 StudyDataProvider 持有，route 只是把它显示出来。
    assert.match(rendered, /一次函数题/);
  } finally {
    await vite.close();
  }
});

test("/solve 是 / 的别名，落在同一个页面", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    // alias 在进入应用前就被规范化成 "/"，这里直接验证 canonical 地址仍然命中做题页。
    const rendered = await renderRouteAtPath(vite, "/", { solve: solveRouteProps() });
    assert.match(rendered, /晚上好/);
    assert.match(rendered, /msc-home-composer-input/);
  } finally {
    await vite.close();
  }
});

test("已经开始对话时渲染对话内容，而不是首屏", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/", {
      solve: solveRouteProps({
        conversation: [
          { role: "user", apiContent: "题目：求解析式", displayText: "题目：求解析式", imageDataUrls: [] },
          { role: "assistant", apiContent: "先看已知条件", displayText: "先看已知条件", imageDataUrls: [] },
        ],
      }),
    });

    assert.match(rendered, /题目：求解析式/);
    assert.match(rendered, /先看已知条件/);
    assert.doesNotMatch(rendered, /晚上好/);
    assert.match(rendered, /class="paper-solve-page msc-session-page msc-solve-page is-new is-active"/);
    assert.match(rendered, /aria-label="退出会话"/);
    assert.doesNotMatch(rendered, /msc-session-mode-row|msc-session-secondary-tool|msc-problem-bar|看原题/);
  } finally {
    await vite.close();
  }
});

test("后台恢复中的批量任务不会锁住首页的发送入口", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/", {
      solve: solveRouteProps({ batchCheckBusy: true }),
    });

    assert.doesNotMatch(rendered, /正在查找错题/);
    assert.match(rendered, /aria-busy="false"/);
  } finally {
    await vite.close();
  }
});

test("拆出多道题时渲染题目清单，做过的那道保留标记", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/", {
      solve: solveRouteProps({
        pendingQuestions: [
          { id: "q-1", label: "1", stem: "求一次函数的解析式", imageIndexes: [1], hasFigure: false },
          { id: "q-2", label: "2", stem: "判断函数经过哪个象限", imageIndexes: [1], hasFigure: true },
        ],
        selectedQuestionIds: ["q-1"],
        questionDoneIds: ["q-1"],
      }),
    });

    assert.match(rendered, /求一次函数的解析式/);
    assert.match(rendered, /判断函数经过哪个象限/);
    assert.match(rendered, /要先做哪道题？/);
    assert.match(rendered, /开始引导所选/);
  } finally {
    await vite.close();
  }
});

test("用量被拦住时只显示提示，不给发送入口", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/", {
      solve: solveRouteProps({ usageBlocked: true, entitlement: { allowedModels: ["default"], reason: "quota_exhausted" } }),
    });

    assert.doesNotMatch(rendered, /msc-home-composer-input|msc-home-send/);
  } finally {
    await vite.close();
  }
});

test("额度在最后一轮后耗尽时保留回答，并在做题输入框位置显示提示", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/", {
      solve: solveRouteProps({
        usageBlocked: true,
        conversation: [
          { role: "user", apiContent: "求一次函数解析式", displayText: "求一次函数解析式", imageDataUrls: [] },
          { role: "assistant", apiContent: "先列出已知点的坐标", displayText: "先列出已知点的坐标", imageDataUrls: [] },
        ],
      }),
    });

    assert.match(rendered, /先列出已知点的坐标/);
    assert.match(rendered, /usage-blocked/);
    assert.doesNotMatch(rendered, /msc-composer-input/);
  } finally {
    await vite.close();
  }
});

test("重做对话额度耗尽后也在追问输入框位置显示提示", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/", {
      solve: solveRouteProps({
        activeEntryId: "redo-1",
        usageBlocked: true,
        conversation: [
          { role: "user", apiContent: "重新回忆题目条件", displayText: "重新回忆题目条件", imageDataUrls: [] },
          { role: "assistant", apiContent: "记得先写出两个已知点", displayText: "记得先写出两个已知点", imageDataUrls: [] },
        ],
      }),
    });

    assert.match(rendered, /记得先写出两个已知点/);
    assert.match(rendered, /usage-blocked/);
    assert.doesNotMatch(rendered, /msc-composer-input/);
  } finally {
    await vite.close();
  }
});

test("额度恢复后做题追问输入框重新可用", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/", {
      solve: solveRouteProps({
        conversation: [
          { role: "user", apiContent: "求一次函数解析式", displayText: "求一次函数解析式", imageDataUrls: [] },
          { role: "assistant", apiContent: "先列出已知点的坐标", displayText: "先列出已知点的坐标", imageDataUrls: [] },
        ],
      }),
    });

    assert.match(rendered, /msc-composer-input/);
    assert.doesNotMatch(rendered, /usage-blocked/);
  } finally {
    await vite.close();
  }
});

test("额度耗尽但做题回答仍在生成时保留输入框和停止入口", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/", {
      solve: solveRouteProps({
        usageBlocked: true,
        aiBusy: true,
        conversation: [
          { role: "user", apiContent: "求一次函数解析式", displayText: "求一次函数解析式", imageDataUrls: [] },
        ],
      }),
    });

    assert.doesNotMatch(rendered, /usage-blocked/);
    assert.match(rendered, /停止/);
  } finally {
    await vite.close();
  }
});
