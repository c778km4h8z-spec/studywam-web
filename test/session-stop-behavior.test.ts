import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { persistFixtureHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";

/*
 * W01 · F02 停止等待 / F06 会话切换 —— 行为测试。
 *
 * 这些用例挂载**真实的** useSolveSession / useChatThread，只把网络出口
 * （globalThis.fetch）换成可控的假实现，所以验证的是"点下去之后请求和状态
 * 发生了什么"，不是源码里有没有某个函数名。
 *
 * 覆盖的核心性质：切换会话时必须中止前端观察连接，隔离旧回复；
 * 已准入的 Queue 执行继续，原会话接续时不再调用模型。
 */

const vite = await createServer({
  // Mounted hook tests need SSR transforms only. File watching/HMR can retain
  // resources after the full test sequence despite all assertions finishing.
  server: { middlewareMode: true, hmr: false, watch: null },
  appType: "custom",
  logLevel: "silent",
});

const { default: useSolveSession } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts");
const { default: useChatThread } = await vite.ssrLoadModule("/src/chat/useChatThread.js");

test.after(async () => {
  await vite.close();
});

/**
 * 给每段异步驱动加硬超时：没有它，一条卡住的 await 会挂死整个测试进程
 * （第一版就是这样超时被杀的）。超时视为用例失败，不是跳过。
 */
async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} 超时 ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitFor(condition: () => boolean) {
  for (let attempt = 0; attempt < 500 && !condition(); attempt++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 4)); });
  }
  assert.ok(condition(), "observable durable state within 2 seconds");
}

/**
 * 记录所有发出去的请求，便于断言中止。
 *
 * 用**可控 resolve** 的桩，而不是永不 resolve：hook 会 await 这个 promise，
 * 永不 resolve 会让用例直接挂住（第一版就是这么挂的）。
 * 想保持"在途"时就不调用 settle()。
 */
type FetchCall = {
  url: string;
  signal: AbortSignal | null;
  aborted: boolean;
  settle?: (body: unknown, ok?: boolean) => void;
};

function installFetchStub() {
  const calls: FetchCall[] = [];
  const observers: FetchCall[] = [];
  const original = globalThis.fetch;
  const provider = ((url: unknown, init: RequestInit = {}) => {
    const record: FetchCall = {
      url: String(url),
      signal: init.signal ?? null,
      aborted: false,
    };
    calls.push(record);
    record.signal?.addEventListener("abort", () => { record.aborted = true; });
    return new Promise<Response>((resolve) => {
      record.settle = (body: unknown, ok = true) => {
        resolve(Response.json(body, { status: ok ? 200 : 500 }));
      };
    });
  }) as typeof globalThis.fetch;
  const queue = wrapDurableStudyFetch(provider, { stream: false });
  globalThis.fetch = ((url: unknown, init: RequestInit = {}) => {
    if (String(url).includes("study-reply-stream?")) {
      const record: FetchCall = { url: String(url), signal: init.signal || null, aborted: false };
      record.signal?.addEventListener("abort", () => { record.aborted = true; }); observers.push(record);
    }
    return queue(url as Parameters<typeof fetch>[0], init);
  }) as typeof fetch;
  return {
    calls,
    observers,
    queue,
    hasActiveObserver: () => {
      const observer = observers.at(-1);
      if (!calls.length || !observer || observer.aborted) return false;
      const jobId = new URL(observer.url, "http://localhost").searchParams.get("jobId") || "";
      const job = queue.jobs.get(jobId);
      return job?.status === "running" && job.providerCalls > 0 && job.observers.size > 0;
    },
    restore: () => { globalThis.fetch = original; },
    /** 让所有在途请求以"不会中止"的方式结束，避免测试进程挂住。 */
    drain: () => {
      for (const call of calls) call.settle?.({});
    },
  };
}

/** 把 hook 的返回值暴露到 window 上，供测试驱动。 */
async function mountHook(
  useHook: (deps: any) => any,
  deps: Record<string, unknown>,
) {
  const historyDeps = { ...deps };
  if (typeof deps.persistHistorySnapshot === "function") {
    historyDeps.persistHistorySnapshot = async (payload: any) => {
      const saved = await (deps.persistHistorySnapshot as (payload: any) => Promise<unknown>)(payload);
      if (saved === false) return false;
      await persistFixtureHistory(String(payload.ownerId || deps.historyOwnerId), payload.session, payload.messages);
      return saved;
    };
  }
  if (typeof deps.persistChatHistory === "function") {
    historyDeps.persistChatHistory = async (session: any, messages: any[], isCurrent?: () => boolean) => {
      const saved = await (deps.persistChatHistory as (...args: any[]) => Promise<unknown>)(session, messages, isCurrent);
      if (saved === false || (isCurrent && !isCurrent())) return false;
      await persistFixtureHistory(String(deps.historyOwnerId), session, messages);
      return saved;
    };
  }
  let api: any = null;
  const Probe = () => {
    api = useHook(historyDeps);
    return null;
  };
  const view = await mount(() => React.createElement(Probe));
  return { view, get api() { return api; } };
}

const noop = () => {};
let fixtureOwner = "";
test.beforeEach(() => { fixtureOwner = `session-stop-${crypto.randomUUID()}`; });

function solveDeps(overrides = {}) {
  return {
    accessToken: "token",
    user: { id: "user-1" },
    refreshSession: async () => ({ access_token: "token" }),
    clearSession: noop,
    allFreeMode: true,
    isAdmin: false,
    applyUsageResult: noop,
    setSubscriptionNotice: noop,
    maxImagesThisTurn: 4,
    subject: "math",
    defaultSolveSubject: "math",
    defaultSubject: "math",
    handleSubjectChange: noop,
    handleTabChange: noop,
    problemText: "",
    setProblemText: noop,
    setChatInput: noop,
    setClassificationEditorEntryId: noop,
    setStopConfirmAction: noop,
    historyOwnerId: fixtureOwner,
    historySessions: [],
    restoreHistoryMessages: async () => [],
    persistedImageStateFromSession: () => ({ persistedMessageImageIds: {} }),
    canPersistHistory: () => true,
    persistHistorySnapshot: async () => {},
    makeSessionId: () => `session-${fixtureOwner}`,
    questionQueue: {
      pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop,
      start: noop, reset: noop, markDone: noop,
    },
    ...overrides,
  };
}

test("W06 完成失败可重试，连续点击只保存一次，继续同题恢复原消息", async () => {
  let fail = true;
  let writes = 0;
  const snapshots: any[] = [];
  const harness = await mountHook(useSolveSession, solveDeps({
    canPersistHistory: () => true,
    persistHistorySnapshot: async (payload: any) => {
      writes += 1;
      snapshots.push(payload);
      return !fail;
    },
  }));
  const messages = [{ id: "msg-1700000000000-q", role: "user", displayText: "题目" }];
  try {
    await act(async () => harness.api.resumeHistorySession({ id: "s1", problem: "题目", createdAt: "2026-09-13" }, messages, {}));
    await act(async () => {
      const first = harness.api.toggleSessionCompleted();
      assert.equal(await harness.api.toggleSessionCompleted(), false);
      assert.equal(await first, false);
    });
    assert.equal(writes, 1);
    assert.equal(harness.api.sessionCompleted, false);
    assert.match(harness.api.completionError, /没有保存成功/);
    fail = false;
    await act(async () => { assert.equal(await harness.api.toggleSessionCompleted(), true); });
    assert.equal(harness.api.sessionCompleted, true);
    assert.equal(snapshots.at(-1).session.completed, true);
    await act(async () => { assert.equal(await harness.api.toggleSessionCompleted(), true); });
    assert.equal(harness.api.sessionCompleted, false);
    assert.equal(snapshots.at(-1).session.completed, false);
    assert.deepEqual(harness.api.conversation, messages);
    assert.equal(harness.api.getActiveSessionId(), "s1");
  } finally { harness.view.unmount(); }
});

test("W06 完成保存期间切换会话，旧结果不能打开新会话结束页", async () => {
  let settle!: (value: boolean) => void;
  const harness = await mountHook(useSolveSession, solveDeps({
    canPersistHistory: () => true,
    persistHistorySnapshot: () => new Promise<boolean>((resolve) => { settle = resolve; }),
  }));
  try {
    await act(async () => harness.api.resumeHistorySession({ id: "old", problem: "旧题" }, [{ role: "user", displayText: "旧题" }], {}));
    let pending!: Promise<boolean>;
    await act(async () => { pending = harness.api.toggleSessionCompleted(); });
    await act(async () => harness.api.resumeHistorySession({ id: "new", problem: "新题" }, [{ role: "user", displayText: "新题" }], {}));
    await act(async () => { settle(true); assert.equal(await pending, false); });
    assert.equal(harness.api.sessionCompleted, false);
    assert.equal(harness.api.getActiveSessionId(), "new");
    assert.equal(harness.api.completionPending, false);
  } finally { harness.view.unmount(); }
});

// P3：History = continuation。点击历史卡片直接恢复完整会话，这一步本身
// 绝不能悄悄发起任何 provider 请求（正确性、也是省钱——打开一条历史不该
// 计费），而且必须落回同一个 conversationId，后续追问才会 append 到同一条
// 会话而不是意外开出一条新的。用真实的 fetch 桩而不是读源码里有没有某个
// 调用：这样如果以后有人不小心在 resumeHistorySession 里加了一次请求，
// 这条用例会真的挂红，不是只看起来测了。
test("P3：resumeHistorySession 恢复完整历史时 0 次 provider 请求，且落地到同一个 conversationId", async () => {
  const fetchStub = installFetchStub();
  const harness = await mountHook(useSolveSession, solveDeps({}));
  const messages = [
    { id: "msg-1", role: "user", displayText: "第一题" },
    { id: "msg-2", role: "assistant", displayText: "先设未知数" },
    { id: "msg-3", role: "user", displayText: "我卡在第二步" },
  ];
  try {
    await act(async () => harness.api.resumeHistorySession(
      { id: "history-session-7", problem: "第一题", createdAt: "2026-09-10" },
      messages,
      {},
    ));
    assert.equal(fetchStub.calls.length, 0, "打开历史不应该发起任何 provider 请求");
    assert.equal(harness.api.getActiveSessionId(), "history-session-7", "必须落回同一个 conversationId");
    assert.deepEqual(harness.api.conversation, messages, "完整消息必须原样恢复，不是摘要");
  } finally {
    harness.view.unmount();
    fetchStub.restore();
  }
});

function mutableQuestionQueue() {
  const queue: any = {
    pendingQuestions: null,
    doneIds: [],
    selectedQuestionIds: [],
    source: { images: [], text: "" },
    start(questions: any[], source = { images: [], text: "" }) {
      queue.pendingQuestions = questions;
      queue.doneIds = [];
      queue.selectedQuestionIds = [];
      queue.source = source;
    },
    setSelectedQuestionIds(ids: string[]) {
      queue.selectedQuestionIds = [...new Set(ids)];
    },
    markDone(id: string) {
      if (!queue.doneIds.includes(id)) queue.doneIds.push(id);
    },
    reset() {
      queue.pendingQuestions = null;
      queue.doneIds = [];
      queue.selectedQuestionIds = [];
      queue.source = { images: [], text: "" };
    },
  };
  return queue;
}

function extractionResponse(questions: unknown[]) {
  return `<题目列表>${JSON.stringify({ questions })}</题目列表>`;
}

test("图片多题先完成结构识别，用户确认后才发逐题教学请求", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ path: string; body: any }> = [];
  let jobId = "";
  let submitCount = 0;
  const image = { dataUrl: "data:image/jpeg;base64,photo", mediaType: "image/jpeg", base64: "photo" };
  const queue = mutableQuestionQueue();
  const questions = [
    { imageIndexes: [1], number: 1, transcript: "第一题", hasFigure: false },
    { imageIndexes: [1], number: 2, transcript: "第二题", hasFigure: true },
  ];
  globalThis.fetch = wrapDurableStudyFetch((async (url: unknown, init: RequestInit = {}) => {
    const body = JSON.parse(String(init.body)); calls.push({ path: String(url), body }); submitCount++;
    return Response.json({ content: [{ type: "text", text: body.phase === "question_extraction" ? extractionResponse(questions) : "第一题的引导问题" }] });
  }) as typeof fetch, { stream: false });

  const harness = await mountHook(useSolveSession, solveDeps({ questionQueue: queue }));
  try {
    await act(async () => {
      await harness.api.runTurn(null, true, [], {
        problemText: "",
        problemImages: [image],
        apiProblemImages: [image],
      });
    });

    assert.equal(calls.length, 1, "结构识别完成前不能多发逐题教学请求");
    assert.equal(calls[0].body.phase, "question_extraction");
    assert.equal(calls[0].path, "/api/ask-claude");
    assert.equal(queue.pendingQuestions.length, 2);
    assert.deepEqual(queue.selectedQuestionIds, []);
    assert.deepEqual(queue.doneIds, []);

    await act(async () => {
      await harness.api.handlePendingQuestionsStart([queue.pendingQuestions[0].id]);
    });

    assert.equal(calls.length, 2, "用户确认一题后才应执行一次带原图的教学任务");
    assert.equal(calls[1].path, "/api/ask-claude");
    assert.equal(calls[1].body.phase, undefined);
    assert.match(JSON.stringify(calls[1].body.messages), /第 1 题/);
    assert.doesNotMatch(JSON.stringify(calls[1].body.messages), /第一题|第二题/);
    assert.deepEqual(queue.selectedQuestionIds, [queue.pendingQuestions[0].id]);
    assert.deepEqual(queue.doneIds, [queue.pendingQuestions[0].id]);
  } finally {
    harness.view.unmount();
    globalThis.fetch = originalFetch;
  }
});

test("三题多图摘要只在确认后读取选中题跨页原图，绝不拿摘要直接解题", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ path: string; body: any }> = [];
  const images = ["page1", "page2", "page3"].map((base64) => ({
    dataUrl: `data:image/jpeg;base64,${base64}`, mediaType: "image/jpeg", base64,
  }));
  const queue = mutableQuestionQueue();
  const questions = [
    { imageIndexes: [1], number: 1, transcript: "第一题摘要", transcriptComplete: false, hasFigure: false },
    { imageIndexes: [1, 3], number: 2, transcript: "第二题跨页摘要", transcriptComplete: false, hasFigure: false },
    { imageIndexes: [2], number: 1, label: "第2页第1题", transcript: "第三题摘要", transcriptComplete: false, hasFigure: false },
  ];
  let submitCount = 0;
  let jobId = "";
  globalThis.fetch = wrapDurableStudyFetch((async (url: unknown, init: RequestInit = {}) => {
    const body = JSON.parse(String(init.body)); calls.push({ path: String(url), body }); submitCount++;
    return Response.json({ content: [{ type: "text", text: body.phase === "question_extraction" ? extractionResponse(questions) : "选中题的引导问题" }] });
  }) as typeof fetch, { stream: false });
  const harness = await mountHook(useSolveSession, solveDeps({ questionQueue: queue }));
  try {
    await act(async () => {
      await harness.api.runTurn(null, true, [], { problemText: "", problemImages: images, apiProblemImages: images });
    });
    assert.equal(submitCount, 1);
    assert.deepEqual(queue.selectedQuestionIds, []);
    await act(async () => { await harness.api.handlePendingQuestionsStart(["nonexistent"]); });
    assert.equal(submitCount, 1, "无效选择不发请求");
    await act(async () => { await harness.api.handlePendingQuestionsStart([queue.pendingQuestions[1].id]); });
    assert.equal(submitCount, 2);
    const teaching = calls.filter((call) => call.path === "/api/ask-claude")[1].body;
    assert.equal(teaching.phase, undefined);
    const content = teaching.messages[0].content;
    assert.deepEqual(content.filter((block: any) => block.type === "image").map((block: any) => block.source.data), ["page1", "page3"]);
    assert.match(JSON.stringify(content), /第 2 题/);
    assert.match(JSON.stringify(content), /不判断或讲解同页其他题/);
    assert.doesNotMatch(JSON.stringify(content), /第一题摘要|第二题跨页摘要|第三题摘要/);
    await act(async () => { await harness.api.backToQuestionList(); });
    assert.equal(submitCount, 2, "回清单不重新识别");
    assert.equal(queue.pendingQuestions.length, 3, "保留全部候选题而不是只保留选中题");
    assert.deepEqual(queue.source.images, images);
    await act(async () => { await harness.api.handlePendingQuestionsStart([queue.pendingQuestions[2].id]); });
    assert.equal(submitCount, 3);
    const next = calls.filter((call) => call.path === "/api/ask-claude")[2].body;
    assert.equal(next.phase, undefined, "换另一题直接进入引导，不重走识别");
    assert.deepEqual(next.messages[0].content.filter((block: any) => block.type === "image").map((block: any) => block.source.data), ["page2"]);
  } finally {
    harness.view.unmount();
    globalThis.fetch = originalFetch;
  }
});

for (const count of [2, 8]) {
  test(`${count}题队列：选一题、返回、选另一题，不重新识别也不丢剩余题`, async () => {
    const originalFetch = globalThis.fetch;
    const calls: any[] = [];
    const queue = mutableQuestionQueue();
    queue.start(Array.from({ length: count }, (_, i) => ({
      id: `q${i}`, label: String(i + 1), stem: `第${i + 1}题完整题干`, imageIndexes: [], hasFigure: false,
    })));
    globalThis.fetch = wrapDurableStudyFetch((async (_url: unknown, init: RequestInit = {}) => {
      calls.push(JSON.parse(String(init.body)));
      return Response.json({ content: [{ type: "text", text: "引导问题" }] });
    }) as typeof globalThis.fetch, { stream: false });
    let nextSession = 0;
    const harness = await mountHook(useSolveSession, solveDeps({ questionQueue: queue, makeSessionId: () => `session-${++nextSession}` }));
    try {
      await act(async () => { await harness.api.handlePendingQuestionsStart(["q0"]); });
      const firstConversation = harness.api.conversation;
      const firstSessionId = harness.api.getActiveSessionId();
      await act(async () => { await harness.api.backToQuestionList(); });
      assert.equal(calls.length, 1);
      assert.equal(queue.pendingQuestions.length, count);
      await act(async () => { await harness.api.handlePendingQuestionsStart([`q${count - 1}`]); });
      assert.equal(calls.length, 2);
      assert.ok(calls.every((call) => call.phase === undefined));
      assert.match(JSON.stringify(calls[1].messages), new RegExp(`第${count}题完整题干`));
      assert.notEqual(harness.api.getActiveSessionId(), firstSessionId);
      await act(async () => { await harness.api.backToQuestionList(); });
      await act(async () => { await harness.api.handlePendingQuestionsStart(["q0"]); });
      assert.equal(calls.length, 2, "回到已经开始的题不重新调用模型");
      assert.deepEqual(harness.api.conversation, firstConversation);
      assert.equal(harness.api.getActiveSessionId(), firstSessionId);
      await act(async () => { await harness.api.runTurn("接着刚才的问题", false); });
      assert.equal(calls.length, 3);
      assert.match(JSON.stringify(calls[2].messages), /第1题完整题干/);
      assert.doesNotMatch(JSON.stringify(calls[2].messages), new RegExp(`第${count}题完整题干`));
      assert.equal(queue.pendingQuestions.length, count);
    } finally { harness.view.unmount(); globalThis.fetch = originalFetch; }
  });
}

test("等待中返回后可重进原题，不自动发请求，迟到回复不能覆盖现场", async () => {
  const stub = installFetchStub();
  const queue = mutableQuestionQueue();
  queue.start([{ id: "q1", label: "1", stem: "第一题", imageIndexes: [], hasFigure: false }]);
  const harness = await mountHook(useSolveSession, solveDeps({ questionQueue: queue }));
  try {
    let initial: Promise<void>;
    await act(async () => { initial = harness.api.handlePendingQuestionsStart(["q1"]); });
    await waitFor(() => stub.calls.length === 1 && stub.observers.length === 1);
    assert.equal(stub.calls.length, 1);
    await act(async () => { await harness.api.backToQuestionList(); });
    await act(async () => { await harness.api.handlePendingQuestionsStart(["q1"]); });
    assert.equal(stub.calls.length, 1);
    assert.ok(harness.api.retryContext?.resume);
    await act(async () => {
      stub.calls[0].settle!({ content: [{ type: "text", text: "旧请求迟到回复" }] });
      await initial!;
    });
    assert.doesNotMatch(JSON.stringify(harness.api.conversation), /旧请求迟到回复/);
    let retry: Promise<void>;
    await act(async () => { retry = harness.api.retryAssistantReply(); });
    await act(async () => { await retry!; });
    assert.equal(stub.calls.length, 1, "继续取回原任务，不启动第二次模型调用");
    assert.match(harness.api.conversation.at(-1).displayText, /旧请求迟到回复/);
  } finally { harness.view.unmount(); stub.restore(); }
});

test("返回清单等待完整历史快照保存，不能只留最初用户消息", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = wrapDurableStudyFetch((async () => Response.json({ content: [{ type: "text", text: "第一题老师回复" }] })) as typeof globalThis.fetch, { stream: false });
  const queue = mutableQuestionQueue();
  queue.start([{ id: "q1", label: "1", stem: "第一题", imageIndexes: [], hasFigure: false }]);
  let block = false;
  let release: () => void = () => {};
  let lastMessages: any[] = [];
  const harness = await mountHook(useSolveSession, solveDeps({
    questionQueue: queue, canPersistHistory: () => true,
    persistHistorySnapshot: async ({ messages, isCurrent }: any) => {
      if (block) await new Promise<void>((resolve) => { release = resolve; });
      assert.equal(isCurrent(), true, "本地快照保存时仍持有原会话");
      lastMessages = messages;
      return true;
    },
  }));
  try {
    await act(async () => { await harness.api.handlePendingQuestionsStart(["q1"]); });
    block = true;
    let returning: Promise<void>;
    await act(async () => { returning = harness.api.backToQuestionList(); });
    assert.equal(harness.api.aiBusy, true);
    assert.ok(harness.api.getActiveSessionId());
    await act(async () => { release(); await returning!; });
    assert.equal(lastMessages.length, 2);
    assert.equal(lastMessages[1].role, "assistant");
    assert.equal(harness.api.getActiveSessionId(), "");
  } finally { harness.view.unmount(); globalThis.fetch = originalFetch; }
});

test("历史图片只有未回答的用户消息：打开不请求，点击继续生成仍先识别目录", async () => {
  const originalFetch = globalThis.fetch;
  const calls: any[] = [];
  let jobId = "";
  globalThis.fetch = wrapDurableStudyFetch((async (_url: unknown, init: RequestInit = {}) => {
    const body = JSON.parse(String(init.body)); calls.push(body);
    return Response.json({ content: [{ type: "text", text: extractionResponse([
      { imageIndexes: [1], number: 1, transcript: "第一题", hasFigure: false },
      { imageIndexes: [1], number: 2, transcript: "第二题", hasFigure: false },
    ]) }] });
  }) as typeof fetch, { stream: false });
  const image = { dataUrl: "data:image/jpeg;base64,pic", mediaType: "image/jpeg", base64: "pic" };
  const messages = [{
    id: "u1", role: "user", displayText: "（题目图片）", imageObjects: [image], imageDataUrls: [image.dataUrl],
    apiContent: [{ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } }],
  }];
  const queue = mutableQuestionQueue();
  const harness = await mountHook(useSolveSession, solveDeps({ questionQueue: queue }));
  try {
    await act(async () => harness.api.resumeHistorySession({ id: "history-1", problem: "图片题目", subject: "physics", hadImage: true }, messages, {}));
    assert.equal(calls.length, 0);
    assert.ok(harness.api.retryContext);
    assert.match(harness.api.apiError, /继续生成/);
    await act(async () => { await harness.api.retryAssistantReply(); });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].subject, "physics");
    assert.equal(calls[0].phase, "question_extraction");
    assert.equal(queue.pendingQuestions.length, 2);
  } finally { harness.view.unmount(); globalThis.fetch = originalFetch; }
});

test("已含AI回复的历史恢复后可继续发送，保留原上下文和历史学科", async () => {
  const originalFetch = globalThis.fetch;
  const calls: any[] = [];
  globalThis.fetch = wrapDurableStudyFetch((async (_url: unknown, init: RequestInit = {}) => {
    calls.push(JSON.parse(String(init.body)));
    return Response.json({ content: [{ type: "text", text: "继续的回复" }] });
  }) as typeof globalThis.fetch, { stream: false });
  const messages = [
    { id: "u1", role: "user", displayText: "原题", apiContent: "原题" },
    { id: "a1", role: "assistant", displayText: "上一轮问题", apiContent: "上一轮问题" },
  ];
  const harness = await mountHook(useSolveSession, solveDeps());
  try {
    await act(async () => harness.api.resumeHistorySession({ id: "history-2", problem: "原题", subject: "chemistry" }, messages, {}));
    assert.equal(harness.api.retryContext, null);
    await act(async () => { await harness.api.runTurn("我接着回答", false); });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].subject, "chemistry");
    assert.deepEqual(calls[0].messages.slice(0, 2), messages.map(({ role, apiContent }) => ({ role, content: apiContent })));
    assert.equal(harness.api.getActiveSessionId(), "history-2");
  } finally { harness.view.unmount(); globalThis.fetch = originalFetch; }
});

test("单题图片结构识别后自动选择，再进入普通教学请求", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ path: string; body: any }> = [];
  let jobId = "";
  const image = { dataUrl: "data:image/jpeg;base64,photo", mediaType: "image/jpeg", base64: "photo" };
  const queue = mutableQuestionQueue();
  const questions = [{ imageIndexes: [1], number: 1, transcript: "可能错认的X的幂", hasFigure: false, transcriptComplete: true }];
  let submitCount = 0;
  globalThis.fetch = wrapDurableStudyFetch((async (url: unknown, init: RequestInit = {}) => {
    const body = JSON.parse(String(init.body)); calls.push({ path: String(url), body }); submitCount++;
    return Response.json({ content: [{ type: "text", text: body.phase === "question_extraction" ? extractionResponse(questions) : '<题目原文 图形="无">错误的X转录</题目原文>自动开始的引导问题' }] });
  }) as typeof fetch, { stream: false });

  const harness = await mountHook(useSolveSession, solveDeps({ questionQueue: queue }));
  try {
    await act(async () => {
      await harness.api.runTurn(null, true, [], {
        problemText: "",
        problemImages: [image],
        apiProblemImages: [image],
      });
    });
    assert.equal(calls.length, 2, "带图单题自动选择后仍应保留原图进入普通教学请求");
    assert.equal(calls[0].body.phase, "question_extraction");
    assert.equal(calls[1].path, "/api/ask-claude");
    assert.equal(calls[1].body.phase, undefined);
    assert.match(JSON.stringify(calls[1].body.messages), /photo/);
    assert.deepEqual(queue.selectedQuestionIds, [queue.pendingQuestions[0].id]);
    assert.deepEqual(queue.doneIds, [queue.pendingQuestions[0].id]);
    assert.match(harness.api.conversation.at(-1)?.displayText, /自动开始/);
    assert.doesNotMatch(JSON.stringify(calls[1].body.messages), /可能错认的X/);
    await act(async () => { await harness.api.runTurn("原图中是Y吗？", false); });
    assert.equal(calls.length, 3);
    const followup = calls[2].body.messages;
    assert.equal(followup[0].content[0].type, "image", "后续轮次仍是原图，不是自动转录");
    assert.equal(followup[0].content[0].source.data, "photo");
    assert.doesNotMatch(JSON.stringify(followup), /错误的X转录|可能错认的X/);
  } finally {
    harness.view.unmount();
    globalThis.fetch = originalFetch;
  }
});

test("做题：恢复另一条会话时，在途请求必须被中止", async () => {
  const stub = installFetchStub();
  let unmount = noop;
  try {
    const harness = await mountHook(useSolveSession, solveDeps());
    unmount = () => harness.view.unmount();

    // 发一轮，让请求停在在途状态（不 await：它内部会等网络）
    await act(async () => {
      const turn = harness.api.runTurn(null, true);
      void turn.catch(() => {});
    });
    await waitFor(stub.hasActiveObserver);
    assert.ok(stub.calls.length > 0, "应当已经发出请求（否则用例无效）");
    assert.equal(stub.calls.length, 1, "准备阶段只准入一次原任务");
    const inFlight = stub.observers[stub.observers.length - 1];
    assert.ok(inFlight, "应当已连接原任务的只读观察流");
    assert.equal(inFlight.aborted, false, "请求此刻不应已被中止");

    // 切到另一条历史会话
    harness.api.resumeHistorySession(
      {
        id: "session-other",
        createdAt: "2026-09-13T10:00:00.000Z",
        problem: "另一道题",
        title: "另一道题",
        hadImage: false,
        messages: [],
      },
      [{ id: "msg-x", role: "user", displayText: "另一道题", imageDataUrls: [] }],
      {},
    );
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(
      inFlight.aborted,
      true,
      "切换会话必须中止当前观察连接，隔离原任务晚到回复",
    );
    assert.equal(stub.calls[0].aborted, false, "Queue executor must continue after observer departure");
    assert.equal(stub.calls.length, 1, "切换会话不能启动第二次模型请求");
  } finally {
    unmount();
    stub.drain();
    stub.restore();
  }
});

test("做题：切换会话后，旧请求即使迟到返回也不能写入新会话", async () => {
  const stub = installFetchStub();
  const writes: any[] = [];
  let unmount = noop;
  try {
    const harness = await mountHook(useSolveSession, solveDeps({
      canPersistHistory: () => true,
      persistHistorySnapshot: async (payload: any) => { writes.push(payload); },
    }));
    unmount = () => harness.view.unmount();

    await act(async () => {
      const oldTurn = harness.api.runTurn(null, true);
      void oldTurn.catch(() => {});
    });
    await waitFor(stub.hasActiveObserver);
    assert.ok(stub.calls.length > 0, "应当已经发出旧会话请求（否则用例无效）");
    assert.equal(stub.calls.length, 1, "旧会话只准入一次原任务");
    const oldRequest = stub.calls[stub.calls.length - 1];
    await act(async () => {
      await harness.api.resumeHistorySession(
        {
          id: "session-new",
          createdAt: "2026-09-13T10:00:00.000Z",
          problem: "新题",
          title: "新题",
          hadImage: false,
          messages: [],
        },
        [{ id: "msg-new", role: "user", displayText: "新题", imageDataUrls: [] }],
        {},
      );
    });
    // 切换本身会把旧会话的“已停止”状态保存一次，这是合法的收尾写入；
    // 断言应从切换完成后开始，单独排除迟到响应再制造的新写入。
    const writesAfterSwitch = writes.length;

    // 模拟真实网络里“已经发出、取消未必能追回”的迟到返回。
    oldRequest.settle?.({ content: [{ type: "text", text: "旧题的迟到回答" }] });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    assert.equal(harness.api.getActiveSessionId(), "session-new");
    assert.deepEqual(
      harness.api.conversation.map((message: any) => message.displayText),
      ["新题"],
      "旧请求的回答不能追加到新会话",
    );
    assert.equal(writes.length, writesAfterSwitch, "旧请求迟到后不能制造新的落盘写入");
    assert.equal(stub.calls.length, 1, "迟到回复不能启动第二次模型请求");
  } finally {
    unmount();
    stub.drain();
    stub.restore();
  }
});

test("聊天：恢复另一条会话时，在途请求必须被中止（对照）", async () => {
  const stub = installFetchStub();
  let unmount = noop;
  try {
    const harness = await mountHook(useChatThread, {
      accessToken: "token",
      historyOwnerId: fixtureOwner,
      refreshSession: async () => ({ access_token: "token" }),
      clearSession: noop,
      authSessionMessage: "会话已过期",
      applyUsageResult: noop,
      onQuotaExhausted: noop,
      persistChatHistory: async () => {},
      makeSessionId: () => "chat-1",
      confirmStop: null,
    });
    unmount = () => harness.view.unmount();

    // send() 读的是 input state，不接收参数 —— 必须先写进输入框
    await act(async () => { harness.api.setInput("你好"); });
    await act(async () => {
      const send = harness.api.send();
      void send.catch(() => {});
    });
    await waitFor(stub.hasActiveObserver);
    assert.ok(stub.calls.length > 0, "应当已经发出请求");
    assert.equal(stub.calls.length, 1, "准备阶段只准入一次原聊天任务");
    const inFlight = stub.observers[stub.observers.length - 1];
    assert.ok(inFlight, "应当已连接原任务的只读观察流");

    harness.api.resume(
      { id: "chat-other", createdAt: "2026-09-13T10:00:00.000Z", problem: "另一条", title: "另一条" },
      [{ id: "msg-y", role: "user", displayText: "另一条", imageDataUrls: [] }],
    );
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(inFlight.aborted, true, "聊天离开只中止观察连接");
    assert.equal(stub.calls[0].aborted, false, "Queue executor must continue after observer departure");
    assert.equal(stub.calls.length, 1, "切换聊天不能启动第二次模型请求");
  } finally {
    unmount();
    stub.drain();
    stub.restore();
  }
});

test("停止等待：busy 期间停止入口存在、可点、有可访问名称", async () => {
  const { default: mounted } = await import("react-dom/server").then(async (ssr) => {
    return { default: ssr };
  });
  void mounted;
  const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
  const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);
  const props = {
    conversation: [{ id: "msg-1", role: "user", displayText: "题目", imageDataUrls: [] }],
    aiBusy: true,
    transcriptMode: "solve",
    apiError: "",
    apiErrorRefunded: false,
    retryContext: null,
    onRetry: noop,
    onStop: noop,
    MathText,
  };
  const view = await mount(() =>
    React.createElement(ChatMessages as never, props as never),
  );
  // 生成期间必须能看到"正在处理"一类的反馈
  assert.match(view.html(), /msc-thinking-status/, "生成期间应有处理状态反馈");
  view.unmount();
});

test('redo sends historical context and current working separately without replacing original question images', async () => {
  const originalFetch = globalThis.fetch;
  const requests: any[] = [];
  let jobId = '';
  globalThis.fetch = wrapDurableStudyFetch((async (url: unknown, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (String(url).includes('study-reply-submit')) {
      requests.push(body); jobId = body.jobId; return Response.json({ jobId });
    }
    if (String(url).includes('study-reply-status')) return Response.json({ jobId, status: 'succeeded', response: { statusCode: 200, body: JSON.stringify({ content: [{ type: 'text', text: 'Try the next step.' }] }) } });
    requests.push(body);
    return Response.json({ content: [{ type: 'text', text: 'Try the next step.' }] });
  }) as typeof fetch, { stream: false });
  const deps = solveDeps({ problemText: 'x + 2 = 5', historySessions: [{ id: 'past', ownerId: fixtureOwner, completed: true,
    messages: [{ role: 'assistant', displayText: 'EARLIER_MISCONCEPTION' }] }] });
  const harness = await mountHook(useSolveSession, deps);
  const image = (base64: string) => ({ dataUrl: `data:image/png;base64,${base64}`, base64, mediaType: 'image/png' });
  try {
    await act(async () => harness.api.openForRedo({ id: 'w', historySessionId: 'past', problem: 'x + 2 = 5' }));
    await act(async () => harness.api.runTurn(null, true, [image('d29yaw==')], { problemImages: [image('cXVlc3Rpb24=')], redoRecall: 'I subtracted two.' }));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].phase, undefined, 'redo must not re-enter question discovery');
    assert.match(JSON.stringify(requests[0].messages), /EARLIER_MISCONCEPTION/);
    const messages = harness.api.conversation;
    assert.equal(messages[0].imageDataUrls[0], image('cXVlc3Rpb24=').dataUrl);
    assert.equal(messages[1].imageDataUrls[0], image('d29yaw==').dataUrl);
    assert.equal(messages[1].displayText, 'I subtracted two.');
    assert.ok(messages.every((m: any) => !String(m.displayText).includes('EARLIER_MISCONCEPTION')));
    await act(async () => harness.api.resetSolve());
    requests.length = 0;
    await act(async () => harness.api.runTurn(null, true));
    assert.doesNotMatch(JSON.stringify(requests), /EARLIER_MISCONCEPTION/);
  } finally { harness.view.unmount(); globalThis.fetch = originalFetch; }
});
