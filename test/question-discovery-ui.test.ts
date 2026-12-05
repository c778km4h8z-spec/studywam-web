import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });
const { default: SolvePage } = await vite.ssrLoadModule("/src/solve/SolvePage.tsx");
test.after(async () => { await vite.close(); });
const noop = () => {};
const Text = ({ text }: { text: string }) => React.createElement("span", null, text);

function propsFor(overrides: Record<string, unknown> = {}) {
  return {
    SUBJECTS: { math: { label: "数学" } }, solveSubject: "math",
    activeEntryId: null, conversation: [], problemImages: [], problemText: "",
    chatImages: [], chatInput: "", aiBusy: false, entries: [],
    apiError: "", savedMsg: "", activeSolveSource: "manual",
    hasFeature: () => true, entitlement: { allowedModels: ["default"] },
    canUploadImages: true, maxImagesThisTurn: 4, questionDoneIds: [],
    selectedQuestionIds: [] as string[],
    setProblemText: noop, setChatInput: noop, runTurn: noop,
    setProblemImages: noop, setChatImages: noop, handleImageSelect: noop,
    MathText: Text, VoiceInputButton: () => null, ClassificationEditor: () => null,
    ...overrides,
  };
}

test("两题及以上选一题后仍显示整组数量，等待回复时可返回清单", async () => {
  for (const count of [2, 3, 8]) {
    let returned = 0;
    const props = propsFor({
      conversation: [{ id: "u1", role: "user", displayText: "第一道题", imageDataUrls: [] }],
      aiBusy: true,
      pendingQuestions: Array.from({ length: count }, (_, i) => ({ id: `q-${i}`, label: String(i + 1), stem: "题面摘要", hasFigure: false })),
      selectedQuestionIds: ["q-0"], questionDoneIds: ["q-0"],
      onBackToQuestionList: () => { returned++; },
    });
    const view = await mount(() => React.createElement(SolvePage, props));
    try {
      assert.match(view.container.textContent || "", new RegExp(`已开始 1 / ${count} 题`));
      assert.doesNotMatch(view.container.textContent || "", /这组题已全部看过/);
      await view.click('[aria-label="多题引导进度"] button');
      assert.equal(returned, 1);
    } finally { view.unmount(); }
  }
});

test("首页没有模式切换：候选题目录一直在，只有一个输入框（F20 H2）", async () => {
  const props = propsFor({
    pendingQuestions: [
      { id: "q1", label: "1", stem: "第一题", hasFigure: false },
      { id: "q2", label: "2", stem: "第二题", hasFigure: false },
    ],
  });
  const view = await mount(() => React.createElement(SolvePage, props));
  try {
    assert.equal(view.findAll('[aria-label="选择要做的题目"]').length, 1);
    assert.equal(view.findAll(".msc-mode-switch").length, 0);
    assert.equal(view.findAll("textarea.msc-home-composer-input").length, 1);
  } finally { view.unmount(); }
});

test("目录阶段立即显示识题状态，不显示验算或思考", async () => {
  const props = propsFor({
    conversation: [{ id: "u1", role: "user", displayText: "图片题目", imageDataUrls: [] }],
    aiBusy: true, solveThinkingPhase: "discovering",
  });
  const view = await mount(() => React.createElement(SolvePage, props));
  try {
    assert.match(view.container.textContent || "", /正在识别题目目录/);
    assert.doesNotMatch(view.container.textContent || "", /思考中|正在思考|验算/);
  } finally { view.unmount(); }
});

test("结束一题后回顾页仍回到原多题清单，不重置整组题", async () => {
  let returned = 0;
  let reset = 0;
  const props = propsFor({
    conversation: [{ id: "u1", role: "user", displayText: "第一道题", imageDataUrls: [] }],
    sessionCompleted: true,
    pendingQuestions: [{ id: "q1" }, { id: "q2" }],
    onBackToQuestionList: () => { returned++; },
    resetSolve: () => { reset++; },
  });
  const view = await mount(() => React.createElement(SolvePage, props));
  try {
    const buttons = view.findAll(".msc-session-end-actions button");
    const index = buttons.findIndex((button) => button.textContent === "回到题目清单");
    assert.ok(index >= 0);
    await view.click(`.msc-session-end-actions button:nth-child(${index + 1})`);
    assert.equal(returned, 1);
    assert.equal(reset, 0);
  } finally { view.unmount(); }
});

test("全部题都已开始时清单仍存在，旧题可勾选并继续", async () => {
  let selected: string[] = [];
  let started: string[] = [];
  const props = propsFor({
    pendingQuestions: [
      { id: "q1", label: "1", stem: "第一题", hasFigure: false },
      { id: "q2", label: "2", stem: "第二题", hasFigure: false },
    ],
    questionDoneIds: ["q1", "q2"],
    onPendingQuestionSelection: (ids: string[]) => { selected = ids; },
    onStartSelectedQuestions: (ids: string[]) => { started = ids; },
  });
  const view = await mount(() => React.createElement(SolvePage, props));
  try {
    assert.equal(view.findAll('[aria-label="选择要做的题目"]').length, 1);
    assert.equal((view.find('input[aria-label="第 1 题"]') as HTMLInputElement).disabled, false);
    await view.click('input[aria-label="第 1 题"]');
    assert.deepEqual(selected, ["q1"]);
    props.selectedQuestionIds = selected;
    await view.rerender();
    await view.click(".msc-question-choice-start");
    assert.deepEqual(started, ["q1"]);
  } finally { view.unmount(); }
});

test("只有图片的未完成历史可点击继续生成，也可正常输入后发送", async () => {
  let retried = 0;
  let sent = 0;
  const props = propsFor({
    conversation: [{ id: "u1", role: "user", displayText: "图片题目", imageDataUrls: [] }],
    retryContext: { resume: true }, apiError: "这条历史停在等待回复的位置。",
    retryAssistantReply: () => { retried++; },
    chatInput: "继续刚才的问题",
    runTurn: () => { sent++; },
  });
  const view = await mount(() => React.createElement(SolvePage, props));
  try {
    assert.match(view.container.textContent || "", /继续生成回复/);
    await view.click(".msc-ai-error button");
    assert.equal(retried, 1);
    assert.equal((view.find('[aria-label="发送这一轮消息"]') as HTMLButtonElement).disabled, false);
    await view.click('[aria-label="发送这一轮消息"]');
    assert.equal(sent, 1);
  } finally { view.unmount(); }
});
