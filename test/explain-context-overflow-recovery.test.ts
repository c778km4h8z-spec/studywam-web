import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { wrapDurableStudyFetch, persistFixtureExplainHistory } from "./support-durable-study.ts";
import { encodeSseEvent } from "../shared/sse.ts";

/*
 * P1 补丁验收要求的行为测试：Context Planner 撞到 provider_context_overflow
 * 时的自动降级，必须挂载**真实的** useExplainSession，只把网络出口
 * （globalThis.fetch）换成脚本化的假实现——验证的是"真的发生了什么请求、
 * 多少次、内容是什么"，不是源码里有没有某个函数名。
 *
 * 用真实的 planExplainCheck（和 checkExplain 内部用的同一套真实反馈/标题
 * 指令文案）去找一个"确实会产生 N 段"的讲解长度，而不是凭空猜一个字符数——
 * 这样测试对 DEEPSEEK_FLASH_CONTEXT_WINDOW_TOKENS 之类常量的改动天然健壮。
 */

const vite = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "silent",
});

const { default: useExplainSession } = await vite.ssrLoadModule("/src/explain/useExplainSession.ts");
const { planExplainCheck, CONTEXT_OVERFLOW_SHRINK_FACTOR, CONTEXT_OVERFLOW_MAX_LOCAL_SPLITS } =
  await vite.ssrLoadModule("/src/explain/contextPlanner.ts");
const { explainFeedbackInstructionFor } = await vite.ssrLoadModule("/src/explain/prompts.ts");
const { HISTORY_TITLE_INSTRUCTION } = await vite.ssrLoadModule("/src/history.ts");

test.after(async () => {
  await vite.close();
});

const REAL_FEEDBACK_INSTRUCTION = explainFeedbackInstructionFor("math");

/**
 * 每一行都带一个全局唯一的行号，任何一小段前缀（哪怕只有二三十个字符）都
 * 能当作"这段原文来自哪里"的可靠指纹——不像单一重复字符，任何切片都长得
 * 一样，没法区分究竟来自哪一段。
 */
function buildUniqueExplanation(approxChars: number): string {
  const line = (i: number) => `第${i}句讲解内容，用来撑住长度以确保触发分段规划。`;
  const lineCount = Math.max(1, Math.ceil(approxChars / (line(0).length + 1)));
  return Array.from({ length: lineCount }, (_, i) => line(i)).join("\n");
}

/** 讲题检查用的最小 plan 输入；只关心讲解长度，反馈/标题指令用真实文案。 */
function planFor(explanation: string, budgetScale?: number) {
  return planExplainCheck({
    problem: "题目",
    explanation,
    historyReference: "",
    stuckPoint: "",
    imageCount: 0,
    feedbackInstruction: REAL_FEEDBACK_INSTRUCTION,
    titleInstruction: HISTORY_TITLE_INSTRUCTION,
    budgetScale,
  });
}

/** 用真实 planner 搜出一个"这个长度会产生 targetSegmentCount 段"的讲解，而不是凭空猜字符数。 */
function findExplanationWithSegmentCount(
  targetSegmentCount: number,
  { startChars, stepChars, maxTries = 80 }: { startChars: number; stepChars: number; maxTries?: number },
): { explanation: string; segments: Array<{ startOffset: number; endOffset: number; text: string }> } {
  let chars = startChars;
  for (let attempt = 0; attempt < maxTries; attempt += 1) {
    const explanation = buildUniqueExplanation(chars);
    const plan = planFor(explanation);
    if (plan.mode === "chunked" && plan.segments.length === targetSegmentCount) {
      return { explanation, segments: plan.segments };
    }
    chars += stepChars;
  }
  throw new Error(`没能找到产生 ${targetSegmentCount} 段的讲解长度（试到 ${chars} 字符）`);
}

/** 找一个"budgetScale=1 时 direct，缩到 CONTEXT_OVERFLOW_SHRINK_FACTOR 时 chunked"的讲解长度。 */
function findExplanationThatOverflowsIntoChunked(
  { startChars, stepChars, maxTries = 80 }: { startChars: number; stepChars: number; maxTries?: number },
): string {
  let chars = startChars;
  for (let attempt = 0; attempt < maxTries; attempt += 1) {
    const explanation = buildUniqueExplanation(chars);
    const atFullBudget = planFor(explanation);
    const atShrunkBudget = planFor(explanation, CONTEXT_OVERFLOW_SHRINK_FACTOR);
    if (atFullBudget.mode === "direct" && atShrunkBudget.mode === "chunked") return explanation;
    chars += stepChars;
  }
  throw new Error(`没能找到"满预算 direct、收紧后 chunked"的讲解长度（试到 ${chars} 字符）`);
}

type ScriptedResponse = { ok: boolean; status?: number; body: unknown };

/** 按内容分发响应；calls 记录每次请求实际发出的正文内容，供断言复核。 */
function installScriptedFetchStub(script: (call: { index: number; content: string }) => ScriptedResponse, context?: TestContext) {
  const calls: Array<{ content: string; stream: boolean }> = [];
  const original = globalThis.fetch;
  const originalTimer = globalThis.setTimeout;
  // These synchronous scripts test planning and receipts, not polling time.
  // Keep admission/status requests and the real request/test deadlines; only
  // fast-forward idle observer backoff. Timing/reload cases do not opt in.
  const pollingTimer = context?.mock.method(globalThis, "setTimeout", ((callback: (...args: any[]) => void, delay?: number, ...args: any[]) =>
    originalTimer(callback, delay === 1500 ? 0 : delay, ...args)) as typeof setTimeout);
  globalThis.fetch = wrapDurableStudyFetch((async (_url: unknown, init: RequestInit = {}) => {
    const parsedBody = init.body ? JSON.parse(String(init.body)) : {};
    const content = typeof parsedBody?.messages?.[0]?.content === "string" ? parsedBody.messages[0].content : "";
    const index = calls.length;
    calls.push({ content, stream: parsedBody.stream === true });
    const step = script({ index, content });
    return Response.json(step.body, { status: step.status ?? (step.ok ? 200 : 502) });
  }) as typeof globalThis.fetch, { stream: body => !String(body.messages?.[0]?.content || "").includes("正在分段检查") });
  return { calls, restore: () => { globalThis.fetch = original; pollingTimer?.mock.restore(); } };
}

const OVERFLOW_BODY = { error: "context overflow", reason: "provider_context_overflow" };

function chunkFeedbackBody(correct: string[], missed: string[], annotations: unknown[] = []) {
  return { text: JSON.stringify({ correct, missed, annotations }), usage: { promptTokens: 10, completionTokens: 10 } };
}
function aggregateFeedbackBody(verdict: string) {
  return {
    text: `${JSON.stringify({ verdict, correct: [], missed: [], next: "继续加油", score: { earned: 3, total: 4 } })}\n标题：讲题检查`,
    usage: { promptTokens: 10, completionTokens: 10 },
  };
}

let harnessCount = 0;
async function mountExplainHook(overrides: Record<string, unknown> = {}) {
  let api: any = null;
  const ownerId = typeof overrides.historyOwnerId === "string" ? overrides.historyOwnerId : `overflow-owner-${++harnessCount}`;
  const { persistExplainHistory, ...rest } = overrides;
  const Probe = () => {
    api = useExplainSession({
      accessToken: "token",
      historyOwnerId: ownerId,
      refreshSession: async () => ({ access_token: "token" }),
      clearSession: () => {},
      authSessionMessage: "会话过期",
      subject: "math",
      applyUsageResult: () => {},
      canPersistHistory: () => true,
      persistExplainHistory: async (payload: any) => {
        if (typeof persistExplainHistory === "function" && await persistExplainHistory(payload) === false) return false;
        return persistFixtureExplainHistory(ownerId, payload);
      },
      makeSessionId: () => "explain-session-1",
      confirmStop: (run: () => void) => run(),
      maxImagesThisTurn: 4,
      ...rest,
    });
    return null;
  };
  const view = await mount(() => React.createElement(Probe));
  return { view, ownerId, get api() { return api; } };
}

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

// ── Case A：direct 撞限自动转 chunked，不会无限撞墙 ──────────────────────

test("Case A：direct 请求撞到上下文超限，自动重新规划成 chunked 并最终成功", async (t) => {
  const explanation = findExplanationThatOverflowsIntoChunked({ startChars: 900_000, stepChars: 30_000 });
  const chunkedPlan = planFor(explanation, CONTEXT_OVERFLOW_SHRINK_FACTOR);
  if (chunkedPlan.mode !== "chunked") throw new Error("测试前提不满足");
  const expectedChunkCalls = chunkedPlan.segments.length;

  const stub = installScriptedFetchStub(({ index }) => {
    if (index === 0) return { ok: false, body: OVERFLOW_BODY }; // 第一次 direct 请求撞限
    if (index <= expectedChunkCalls) return { ok: true, body: chunkFeedbackBody(["讲对了"], []) };
    return { ok: true, body: aggregateFeedbackBody("整体思路正确") };
  }, t);
  const harness = await mountExplainHook();
  try {
    await act(async () => { harness.api.setProblem("题目"); harness.api.setText(explanation); });
    await withTimeout(act(async () => { await harness.api.checkExplain(); }), 30_000, "checkExplain");

    assert.equal(harness.api.error, "", `不应该报错：${harness.api.error}`);
    assert.ok(harness.api.feedback, "应该拿到最终反馈");
    assert.match(harness.api.feedback, /整体思路正确/);
    // 一次 direct 撞限 + N 次分段 + 1 次汇总；没有第二次 direct 请求
    // （没有"无限撞同一堵墙"）。
    assert.equal(stub.calls.length, 1 + expectedChunkCalls + 1);
    assert.deepEqual(stub.calls.map(call => call.stream), [true, ...Array(expectedChunkCalls).fill(false), true]);
    // 第一次请求确实是"完整讲解一次发完"的 direct 请求，不是分段/汇总请求。
    assert.match(stub.calls[0].content, /我的思路讲解：/);
    assert.ok(stub.calls[0].content.includes(explanation));
  } finally {
    stub.restore();
    harness.view.unmount();
  }
});

// ── Case B + D：分段执行途中撞限，只重拆那一段；全局坐标/去重仍然正确 ──────

test("Case B+D：某个 chunk 撞限时只重拆那一段，前后已成功的段不会被重新请求，annotation 换算到全文坐标仍然准确", async (t) => {
  const { explanation, segments } = findExplanationWithSegmentCount(3, { startChars: 2_800_000, stepChars: 150_000 });
  const [seg1, seg2, seg3] = segments;

  // 每一段起始处的一小段前缀天然唯一（带着这一段第一行的行号），足够当作
  // "这次请求处理的是哪一段"的指纹，不需要额外注入标记文本。
  const seg1Mark = seg1.text.slice(0, 30);
  const seg3Mark = seg3.text.slice(0, 30);
  let seg2OriginalConsumed = false;

  const stub = installScriptedFetchStub(({ content }) => {
    if (content.includes(seg1Mark)) {
      return {
        ok: true,
        body: chunkFeedbackBody(
          ["段1讲对了"], [],
          [{ quote: seg1Mark, start: 0, end: seg1Mark.length, comment: "段1批注", kind: "strength" }],
        ),
      };
    }
    if (content.includes(seg3Mark)) {
      return {
        ok: true,
        body: chunkFeedbackBody(
          ["段3讲对了"], [],
          [{ quote: seg3Mark, start: 0, end: seg3Mark.length, comment: "段3批注", kind: "strength" }],
        ),
      };
    }
    if (content.includes("已经分段检查过")) {
      return { ok: true, body: aggregateFeedbackBody("三段都检查完了") };
    }
    // 段 2 原始大小（不含 seg1Mark/seg3Mark，也不是汇总请求）：第一次撞限，
    // 之后同样特征的请求都当作重拆后的子段，直接放行。
    if (!seg2OriginalConsumed && content.length >= seg2.text.length - 5) {
      seg2OriginalConsumed = true;
      return { ok: false, body: OVERFLOW_BODY };
    }
    return { ok: true, body: chunkFeedbackBody(["段2的一部分讲对了"], []) };
  }, t);

  const harness = await mountExplainHook();
  try {
    await act(async () => { harness.api.setProblem("题目"); harness.api.setText(explanation); });
    await withTimeout(act(async () => { await harness.api.checkExplain(); }), 30_000, "checkExplain");

    assert.equal(harness.api.error, "", `不应该报错：${harness.api.error}`);
    assert.ok(harness.api.feedback, "应该拿到最终反馈");

    // 段 1、段 3 各自只被请求过一次：不会因为段 2 撞限重拆而被重新处理、
    // 重新计费。
    const seg1Calls = stub.calls.filter((call) => call.content.includes(seg1Mark));
    const seg3Calls = stub.calls.filter((call) => call.content.includes(seg3Mark));
    assert.equal(seg1Calls.length, 1, "段 1 应该只被请求一次");
    assert.equal(seg3Calls.length, 1, "段 3 应该只被请求一次");

    // 段 2 至少经历了"原始大小撞限一次 + 至少一次重拆后的子段成功"。
    const aggregateCalls = stub.calls.filter((call) => call.content.includes("已经分段检查过"));
    assert.equal(aggregateCalls.length, 1);
    const seg2RelatedCalls = stub.calls.length - seg1Calls.length - seg3Calls.length - aggregateCalls.length;
    assert.ok(seg2RelatedCalls >= 2, "段 2 应该经历了撞限 + 至少一次重拆后的子段请求");

    // Case D：annotation 坐标换算到全文位置仍然精确对应原文这句话，
    // 不受段 2 的边界方案换过一次影响。
    const feedback = JSON.parse(harness.api.feedback);
    assert.equal(feedback.annotations.length, 2);
    const bySeg1 = feedback.annotations.find((item: any) => item.comment === "段1批注");
    const bySeg3 = feedback.annotations.find((item: any) => item.comment === "段3批注");
    assert.ok(bySeg1 && bySeg3);
    assert.equal(explanation.slice(bySeg1.start, bySeg1.end), seg1Mark);
    assert.equal(explanation.slice(bySeg3.start, bySeg3.end), seg3Mark);
    assert.equal(bySeg1.start, seg1.startOffset);
    assert.equal(bySeg3.start, seg3.startOffset);

    // 去重：correct 列表里不应该出现完全重复的字符串。
    const correctList = feedback.correct as string[];
    assert.equal(new Set(correctList).size, correctList.length);
  } finally {
    stub.restore();
    harness.view.unmount();
  }
});

// ── Case C：局部撞限连续失败超过上限，受控放弃，不会无限递归 ────────────────

test("Case C：某一段连续撞限超过 CONTEXT_OVERFLOW_MAX_LOCAL_SPLITS 次后受控放弃，不会无限拆分", async (t) => {
  const { explanation } = findExplanationWithSegmentCount(2, { startChars: 1_600_000, stepChars: 100_000 });
  // 让每一次分段请求都撞限，逼这一段（第一段）一路拆到上限。
  const stub = installScriptedFetchStub(() => ({ ok: false, body: OVERFLOW_BODY }), t);
  const harness = await mountExplainHook();
  try {
    await act(async () => { harness.api.setProblem("题目"); harness.api.setText(explanation); });
    await withTimeout(act(async () => { await harness.api.checkExplain(); }), 30_000, "checkExplain");

    assert.equal(harness.api.feedback, "", "达到上限后放弃，不能展示半截结果");
    assert.match(harness.api.error, /超出了模型单次能处理的长度/);
    // 初始尝试 + CONTEXT_OVERFLOW_MAX_LOCAL_SPLITS 次重拆后的尝试，
    // 之后必须停止（不是无限重试/无限递归）。
    assert.equal(stub.calls.length, 1 + CONTEXT_OVERFLOW_MAX_LOCAL_SPLITS);
  } finally {
    stub.restore();
    harness.view.unmount();
  }
});

test("E8 真实讲题 hook 的发送、最终反馈与本地保存使用同一请求计时", async () => {
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: () => "1" } });
  const events: Array<{ stage: string; spanId: string; elapsedMs: number }> = [];
  const debug = console.debug;
  console.debug = event => { if (event?.kind === "study_timing") events.push(event); };
  const stub = installScriptedFetchStub(() => ({ ok: true, body: aggregateFeedbackBody("思路正确") }));
  let saves = 0;
  const harness = await mountExplainHook({ persistExplainHistory: async (payload: any) => {
    saves++;
    if (payload.generationStatus === "incomplete") assert.equal(events.some(e => e.stage === "first_answer_received"), false);
    else assert.equal(events.some(e => e.stage === "response_complete"), true);
    await new Promise(resolve => setTimeout(resolve, 5));
    return true;
  } });
  try {
    await act(async () => { harness.api.setProblem("测试题"); harness.api.setText("我的思路"); });
    await act(async () => { await harness.api.checkExplain(); });
    assert.equal(harness.api.error, "");
    assert.equal(saves, 2, "the canonical incomplete history exists before admission and the final answer is saved afterwards");
    const stages = events.map(e => e.stage);
    for (const stage of ["send_click", "context_ready", "request_attempt", "first_answer_received", "response_complete", "save_complete"]) assert.ok(stages.includes(stage), stage);
    assert.equal(new Set(events.map(e => e.spanId)).size, 1);
    assert.ok(stages.indexOf("first_answer_received") < stages.indexOf("response_complete"));
    assert.ok(stages.indexOf("save_complete") > stages.indexOf("first_answer_received"));
  } finally {
    stub.restore(); harness.view.unmount(); console.debug = debug;
    if (storageDescriptor) Object.defineProperty(globalThis, "sessionStorage", storageDescriptor);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});

test("a multi-call first check survives unmount and reload without re-running completed chunks or its aggregate", async () => {
  const { explanation, segments } = findExplanationWithSegmentCount(2, { startChars: 1_600_000, stepChars: 100_000 });
  const original = globalThis.fetch;
  const providerCalls: Array<{ jobId: string; stream: boolean }> = [];
  let aggregateChannel: ReadableStreamDefaultController<Uint8Array> | undefined;
  const full = JSON.stringify({ verdict: "All chunks survived", correct: [], missed: [], next: "Compare the constant", score: [3, 4], annotations: [] });
  const transport = wrapDurableStudyFetch(async (_url, init = {}) => {
    const body = JSON.parse(String(init.body));
    providerCalls.push({ jobId: body.jobId, stream: body.stream });
    if (!body.stream) return Response.json(chunkFeedbackBody(["Completed chunk finding"], []));
    return new Response(new ReadableStream<Uint8Array>({ start(channel) {
      aggregateChannel = channel;
      channel.enqueue(new TextEncoder().encode(encodeSseEvent("start", { requestId: body.jobId })));
    } }), { headers: { "Content-Type": "text/event-stream" } });
  }, { stream: body => !String(body.messages?.[0]?.content || "").includes("正在分段检查") });
  globalThis.fetch = transport;
  const first = await mountExplainHook();
  let restored: Awaited<ReturnType<typeof mountExplainHook>> | undefined;
  let firstRun!: Promise<void>;
  const waitFor = async (condition: () => boolean) => {
    for (let index = 0; index < 2000 && !condition(); index++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 4)); });
    assert.ok(condition(), "durable lifecycle condition within 8s");
  };
  try {
    await act(async () => { first.api.setProblem("题目"); first.api.setText(explanation); });
    await act(async () => { firstRun = first.api.checkExplain(); });
    await waitFor(() => !!aggregateChannel);
    assert.equal(providerCalls.length, segments.length + 1);
    const aggregateId = providerCalls.at(-1)!.jobId;
    const firstObservers = transport.calls.filter(call => call.path === `/api/study-reply-stream?jobId=${aggregateId}`).length;
    const split = full.indexOf("survived") + "survived".length;
    aggregateChannel!.enqueue(new TextEncoder().encode(encodeSseEvent("delta", { text: full.slice(0, split) })));
    await waitFor(() => first.api.checkPreview?.text?.includes("survived"));
    first.view.unmount();
    await firstRun;
    assert.equal(transport.jobs.get(aggregateId)!.status, "running", "unmount only disconnects the browser observer");
    restored = await mountExplainHook({ historyOwnerId: first.ownerId });
    await waitFor(() => transport.calls.filter(call => call.path === `/api/study-reply-stream?jobId=${aggregateId}`).length > firstObservers);
    assert.equal(providerCalls.length, segments.length + 1, "all completed chunk receipts and the admitted aggregate are reused after reload");
    await act(async () => {
      aggregateChannel!.enqueue(new TextEncoder().encode(encodeSseEvent("delta", { text: full.slice(split) })));
      aggregateChannel!.enqueue(new TextEncoder().encode(encodeSseEvent("done", { finishReason: "stop" })));
      aggregateChannel!.close();
    });
    await waitFor(() => !restored!.api.busy && !!restored!.api.feedback);
    assert.match(restored.api.feedback, /All chunks survived/);
    assert.equal(restored.api.error, "");
    assert.equal(new Set(providerCalls.map(call => call.jobId)).size, providerCalls.length);
    assert.equal([...transport.jobs.values()].every(job => job.providerCalls === 1), true);
    assert.equal(providerCalls.filter(call => call.stream).length, 1, "the aggregate executor was admitted exactly once");
  } finally { restored?.view.unmount(); globalThis.fetch = original; }
});
