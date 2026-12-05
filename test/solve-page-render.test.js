import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import { createServer } from "vite";

function propsFor(conversation) {
  const noop = () => {};
  const Text = ({ text }) => React.createElement("span", null, text);
  const Button = ({ label = "语音输入题目" }) => React.createElement("button", null, label);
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

test("首次提问前后都能完成真实 React 渲染，不出现白屏级异常", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { default: SolvePage } = await vite.ssrLoadModule("/src/solve/SolvePage.tsx");
    const welcome = renderToString(React.createElement(SolvePage, propsFor([])));
    assert.match(welcome, /晚上好/);
    // F20 H2：首页只有一个老师对话，没有模式切换、「我来讲」快捷按钮、去聊天入口和查找错题。
    assert.doesNotMatch(welcome, /引导做题|查找错题|我来讲|msc-mode-switch|msc-mode-pill|msc-mode-explain|msc-mode-chat|msc-ask-modes/);
    assert.doesNotMatch(welcome, /逐句批注是 Pro 功能/);
    assert.match(welcome, /placeholder="发题目、照片，或者想聊的事…"/);
    assert.doesNotMatch(welcome, /placeholder="[^"]*做题/);
    assert.equal(welcome.match(/<textarea/g)?.length, 1, "首页只有一个输入框");
    const freeHome = renderToString(React.createElement(SolvePage, {
      ...propsFor([]),
      hasFeature: (key) => key !== "explain",
    }));
    assert.doesNotMatch(freeHome, /我来讲|msc-mode-lock|逐句批注是 Pro 功能/);
    assert.match(welcome, /aria-label="为题目添加图片"/);
    assert.doesNotMatch(welcome, /当前套餐未开放此功能，请升级方案后使用/);
    assert.doesNotMatch(welcome, /aria-pressed/);

    // 后台恢复中的批量任务不能锁住首页的发送入口（首页已无查找错题模式，F20 H2），
    // 否则刷新后普通发送入口会被无关的批量状态永久挡住。
    const recoveredBatchWhileGuide = renderToString(
      React.createElement(SolvePage, {
        ...propsFor([]),
        batchCheckBusy: true,
      })
    );
    assert.doesNotMatch(recoveredBatchWhileGuide, /正在查找错题|msc-batch-check-pending/);
    assert.match(recoveredBatchWhileGuide, /aria-busy="false"/);
    assert.doesNotMatch(recoveredBatchWhileGuide, /class="msc-home-composer-input"[^>]*disabled=""/);

    const questionQueue = renderToString(
      React.createElement(SolvePage, {
        ...propsFor([]),
        pendingQuestions: [
          { id: "q-1", label: "1", stem: "求一次函数的解析式", imageIndexes: [1], hasFigure: false },
          { id: "q-2", label: "2", stem: "判断函数经过哪个象限", imageIndexes: [1], hasFigure: true },
        ],
        selectedQuestionIds: ["q-1"],
        questionDoneIds: ["q-1"],
        onSelectPendingQuestion: () => {},
        onPendingQuestionSelection: () => {},
        onStartSelectedQuestions: () => {},
        onTreatPendingAsSingle: () => {},
        onBackToQuestionList: () => {},
      })
    );
    assert.match(questionQueue, /识别到[\s\S]*2[\s\S]*道题/);
    assert.match(questionQueue, /要先做哪道题？/);
    assert.match(questionQueue, /开始引导所选/);
    assert.match(questionQueue, /求一次函数的解析式/);
    assert.match(questionQueue, /已开始/);

    const { default: HistorySessionActions } = await vite.ssrLoadModule("/src/history/HistorySessionActions.tsx");
    const activeSessionActions = React.createElement(HistorySessionActions, {
      title: "数学 · 老师",
      linked: false,
      onRename: () => {},
      onAddToWrongBook: () => {},
      onDelete: () => {},
      triggerAriaLabel: "数学 · 老师的更多操作",
    });
    const afterFirstQuestion = renderToString(
      React.createElement(SolvePage, {
        ...propsFor([
          { role: "user", displayText: "题目：一次函数题", imageDataUrls: [] },
          { role: "assistant", displayText: "先找出题目给出的已知量。", imageDataUrls: [] },
        ]),
        sessionActions: activeSessionActions,
        onToggleSessionCompleted: () => {},
      })
    );
    assert.match(afterFirstQuestion, /先找出题目给出的已知量/);
    assert.match(afterFirstQuestion, /msc-solve-page is-new is-active/);
    assert.match(afterFirstQuestion, /msc-session-back/);
    assert.match(afterFirstQuestion, /aria-label="退出会话"/);
    assert.doesNotMatch(afterFirstQuestion, /msc-session-mode-row|msc-session-secondary-tool|msc-problem-bar|看原题/);
    assert.doesNotMatch(afterFirstQuestion, /还没存进书本|已回答 \d+ 轮/, "输入框上方不再写轮数和存书本状态（2026-10-25 用户决定删掉）");
    assert.match(afterFirstQuestion, /msc-history-menu-trigger/);

    const freeWelcome = renderToString(
      React.createElement(SolvePage, {
        ...propsFor([]),
        hasFeature: (feature) => feature !== "wrongBook",
      })
    );
    assert.doesNotMatch(freeWelcome, /查找错题/);
    assert.match(freeWelcome, /aria-label="为题目添加图片"/);
    assert.doesNotMatch(freeWelcome, /当前套餐未开放此功能/);

    const freeAfterFirstQuestion = renderToString(
      React.createElement(SolvePage, {
        ...propsFor([
          { role: "user", displayText: "题目：一次函数题", imageDataUrls: [] },
          { role: "assistant", displayText: "先找出题目给出的已知量。", imageDataUrls: [] },
        ]),
        sessionActions: activeSessionActions,
        onToggleSessionCompleted: () => {},
        hasFeature: (feature) => feature !== "wrongBook",
      })
    );
    assert.match(freeAfterFirstQuestion, /msc-history-menu-trigger/);
    assert.doesNotMatch(freeAfterFirstQuestion, /当前套餐未开放此功能/);

    const waitingForReply = renderToString(
      React.createElement(
        SolvePage,
        {
          ...propsFor([
            { role: "user", displayText: "题目：一次函数题", imageDataUrls: [] },
            // AI 已经问了一句，学生还没答 —— 这才存在"等待中"的那一轮
            { role: "assistant", displayText: "先看这个函数经过哪个点？", imageDataUrls: [] },
          ]),
          aiBusy: true,
        }
      )
    );
    /*
     * V2：等待短语挂在"末尾等待中的那一轮"下方，由 StatusPhrase 渲染。
     * StatusPhrase 的首句有 6 秒延迟（避免刚发出就跳动），SSR 阶段只渲染它的
     * srLabel，真正的阶段文案在客户端延迟后出现。所以这里断言"等待位已经存在"，
     * 而不是某一句具体文案 —— 断言具体文案会把这个延迟设计当成缺陷。
     * 一对一对话里老师的名字只在页面顶部出现，等待行不再带名字。
     */
    assert.match(waitingForReply, /msc-line-pending|正在思考/, "等待位没有渲染出来");
    const pendingRow = waitingForReply.match(/<li\b[^>]*class="msc-line-item"[^>]*>(?:(?!<\/li>)[\s\S])*?class="msc-line-item-pending(?: [^"]*)?"[\s\S]*?<\/li>/);
    assert.ok(pendingRow, "等待行没有渲染出来");
    assert.doesNotMatch(pendingRow[0], /msc-teacher-byline|老师 正在想/, "等待行不带老师的名字");
    assert.equal(waitingForReply.split("msc-teacher-byline-name").length - 1, 1, "老师的名字只在页面顶部出现一次");

    const correctAnswerClarification = renderToString(
      React.createElement(
        SolvePage,
        propsFor([
          { role: "user", displayText: "（题目图片）", imageDataUrls: [] },
          {
            role: "assistant",
            displayText: "这道题你看起来做对了，是还有哪里想知道/不确定的吗？",
            imageDataUrls: [],
            replyKind: "correct_answer_clarification",
          },
        ])
      )
    );
    assert.match(correctAnswerClarification, /这道题你看起来做对了/);
    assert.match(correctAnswerClarification, /placeholder="告诉我你还有哪里想知道或不确定…"/);
    assert.match(correctAnswerClarification, /aria-label="输入还想知道或不确定的地方"/);

    const redoWithImage = renderToString(
      React.createElement(
        SolvePage,
        {
          ...propsFor([
            { role: "user", displayText: "（题目图片）", imageDataUrls: [] },
            { role: "assistant", displayText: "先找出题目给出的已知量。", imageDataUrls: [] },
          ]),
          activeEntryId: "entry-1",
          entries: [{ id: "entry-1", chapter: "未分类", reviewCount: 0 }],
          problemText: "",
          problemImages: [{ dataUrl: "data:image/png;base64,abc", base64: "abc", mediaType: "image/png" }],
          sessionActions: activeSessionActions,
          onToggleSessionCompleted: () => {},
        }
      )
    );
    assert.match(redoWithImage, /msc-solve-page is-redo is-active/);
    assert.match(redoWithImage, /aria-label="换一题"/);
    assert.doesNotMatch(redoWithImage, /msc-problem-bar|看原题|展开/);
    assert.match(redoWithImage, /msc-history-menu-trigger/);
    assert.doesNotMatch(redoWithImage, /我做完了|这题完成了/);

    const redoPreparation = renderToString(
      React.createElement(SolvePage, {
        ...propsFor([]),
        activeEntryId: "entry-1",
        entries: [{ id: "entry-1", chapter: "函数", reviewCount: 1 }],
        problemText: "第 3 题：求 $x^2$ 的值。",
        MathText: () => React.createElement("span", { "data-rendered": "true" }, "已渲染的题目"),
      })
    );
    assert.match(redoPreparation, /再做一次这道题/);
    assert.match(redoPreparation, /data-rendered="true">已渲染的题目/);
    assert.match(redoPreparation, /开始重做/);
    assert.match(redoPreparation, /编辑题目/);
    assert.doesNotMatch(
      redoPreparation,
      /class="msc-home-composer-input"/,
      "重做准备态默认不应把 LaTeX/Markdown 源码塞进首页输入框",
    );

    const { default: RedoPreparation } = await vite.ssrLoadModule("/src/solve/RedoPreparation.tsx");
    const noop = () => {};
    const redoEditing = renderToString(
      React.createElement(RedoPreparation, {
        problemText: "第 3 题：求 $x^2$ 的值。",
        problemImages: [],
        redoTag: "函数 · 第 2 次重做",
        redoRecall: "",
        editingProblem: true,
        MathText: () => React.createElement("span", { "data-rendered": "true" }, "已渲染的题目"),
        onChangeProblem: noop,
        onChangeRecall: noop,
        onToggleEdit: noop,
        onStart: noop,
        onBack: noop,
        onSwitch: noop,
      })
    );
    // SSR cannot load mathlive: the editable fallback preserves the same source.
    // The loaded visual editor is checked by the full-app browser acceptance.
    assert.match(redoEditing, /<textarea[^>]+id="redo-problem-editor"/);
    assert.match(redoEditing, /aria-label="可视化编辑题目"/);
    assert.match(redoEditing, /第 3 题：求 \$x\^2\$ 的值。<\/textarea>/);
    assert.match(redoEditing, /完成并开始重做/);
    assert.doesNotMatch(
      redoEditing,
      /msc-home-composer-input/,
      "编辑题目应留在中心题目卡片内，不应退回底部 HomeComposer",
    );
  } finally {
    await vite.close();
  }
});

// 聊天从做题页里分出去、成了 dock 上独立的一个 tab 之后，它有了自己的空屏、
// 自己的问候池和自己的输入条；做题页那套渲染断言覆盖不到它。
function chatThreadStub(conversation = []) {
  const noop = () => {};
  return {
    conversation,
    input: "",
    setInput: noop,
    images: [],
    setImages: noop,
    busy: false,
    error: "",
    errorRefunded: false,
    retryContext: null,
    phase: "reasoning",
    send: noop,
    retry: noop,
    stop: noop,
    reset: noop,
    resume: noop,
  };
}

test("聊天页在空屏和对话中都能完成真实 React 渲染", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { default: ChatPage } = await vite.ssrLoadModule("/src/chat/ChatPage.tsx");
    const noop = () => {};
    const props = (conversation) => ({
      greeting: "晚上好",
      thread: chatThreadStub(conversation),
      ModelPicker: () => null,
      selectedModel: "default",
      handleChatModelChange: noop,
      hideModelPicker: true,
      localStorageError: "",
      usageCheckError: "",
      usageBlocked: false,
      canUploadImages: true,
      maxImagesThisTurn: 4,
      imageBusy: false,
      imageError: "",
      onSelectImages: noop,
      onRemoveImage: noop,
      onOpenSubscription: noop,
      MathText: ({ text }) => React.createElement("span", null, text),
      VoiceInputButton: () => React.createElement("button", null, "语音"),
      entitlement: { allowedModels: ["default"] },
      UsageBlockedNotice: () => null,
      handleTabChange: noop,
    });

    const welcome = renderToString(React.createElement(ChatPage, props([])));
    assert.match(welcome, /晚上好/);
    assert.match(welcome, /placeholder="告诉我你的灵感…"/);
    assert.doesNotMatch(welcome, /想到什么说什么|不确定的问题也可以一起想/);
    // 聊天页不该出现做题页的那套东西：学科、查错模式、错题本入口。
    assert.doesNotMatch(welcome, /查找错题|引导做题|加入错题本/);

    const talking = renderToString(
      React.createElement(
        ChatPage,
        props([
          { role: "user", displayText: "线粒体为什么这么多？", imageDataUrls: [] },
          { role: "assistant", displayText: "先想想它在细胞里干什么。", imageDataUrls: [] },
        ])
      )
    );
    assert.match(talking, /先想想它在细胞里干什么/);
    assert.match(talking, /新对话/);
    assert.doesNotMatch(talking, /还没存进书本/);
  } finally {
    await vite.close();
  }
});
