import nodeTest from "node:test";
import assert from "node:assert/strict";
import { encodeSseEvent, SseParser } from "../shared/sse.ts";
import { createStudyStreamingBody, createThinkingRunTracker, type NormalizedStreamDelta } from "../shared/studyStreaming.ts";
import { collectStudyStream } from "../shared/collectStudyStream.ts";
import { createStudyJobStream } from "../shared/studyJobStream.ts";
import { streamWithMemoryTools } from "../cloudflare/api/memory/tools.ts";
import * as workerProvider from "../cloudflare/api/ai/deepseek-billing.js";
import * as workerAI from "../cloudflare/api/ai/study-answer.js";
import { readStudyApiStream } from "../src/ai/studyApi.ts";

// 思考进度只传「正在思考」这一事实（docs/THINKING_PROGRESS_PLAN.md）。
// 推理原文里常常直接写着答案，任何响应都不能带出去。
const SECRET = "推理原文：答案是 x=3";

function sseBody(value: string): ReadableStream<Uint8Array> {
  return new Response(value).body as ReadableStream<Uint8Array>;
}

async function events(body: ReadableStream<Uint8Array>) {
  const raw = await new Response(body).text();
  const parser = new SseParser();
  return { raw, events: parser.push(raw).concat(parser.end()) };
}

function upstream(chunks: Array<{ reasoning?: string; content?: string; finish?: string }>) {
  return chunks.map(({ reasoning, content, finish }) => `data: ${JSON.stringify({
    id: "req-thinking",
    choices: [{
      delta: { ...(reasoning ? { reasoning_content: reasoning } : {}), ...(content ? { content } : {}) },
      finish_reason: finish || null,
    }],
    ...(finish ? { usage: { prompt_tokens: 4, completion_tokens: 6 } } : {}),
  })}\n\n`).join("") + "data: [DONE]\n\n";
}

nodeTest("思考信号：一段连续推理只算一次，出现可见文字后结束，续写重新推理再算一次", () => {
  const started = createThinkingRunTracker();
  const run = (deltas: NormalizedStreamDelta[]) => deltas.map((delta) => started(delta));
  assert.deepEqual(run([
    { thinking: true, reasoning: "a" },
    { thinking: true, reasoning: "b" },
    { text: "先" },
    { thinking: true, reasoning: "c" },
    { text: "看" },
    { usage: {}, finishReason: "stop" },
  ]), [true, false, false, true, false, false]);
});

nodeTest("模型流解析把推理片段标成 thinking，可见文字不混入推理", async () => {
  const deltas: any[] = [];
  for await (const delta of workerProvider.streamDeepSeek([{ role: "user", content: "题" }], "引导", {
    apiKey: "test-key",
    fetchImpl: async () => new Response(sseBody(upstream([
      { reasoning: SECRET },
      { content: "我们先看看", finish: "stop" },
    ])), { status: 200 }),
  })) deltas.push(delta);
  assert.equal(deltas[0].thinking, true);
  assert.equal(deltas.filter((delta) => delta.text).map((delta) => delta.text).join(""), "我们先看看");
  assert.equal(deltas.some((delta) => delta.thinking && delta.text), false);
});

nodeTest("SSE 在第一个字之前发空的 thinking 事件，推理原文不出现在响应里", async () => {
  const body = createStudyStreamingBody({
    requestId: "thinking-test",
    providerStream: async function* () {
      yield { thinking: true, reasoning: SECRET };
      yield { thinking: true, reasoning: SECRET };
      yield { text: "先看" };
      yield { thinking: true, reasoning: SECRET };
      yield { text: "这里", usage: { completion_tokens: 3 }, finishReason: "stop" };
    },
    onComplete: async (state) => {
      assert.equal(state.text, "先看这里");
      return undefined;
    },
  });
  const { raw, events: parsed } = await events(body);
  assert.deepEqual(parsed.map((event) => event.event), ["start", "thinking", "delta", "thinking", "delta", "done"]);
  assert.deepEqual(parsed.filter((event) => event.event === "thinking").map((event) => JSON.parse(event.data)), [{}, {}]);
  assert.equal(raw.includes("x=3"), false);
  assert.equal(raw.includes("reasoning"), false);
});

nodeTest("没有推理片段（关闭思考）时不发 thinking 事件", async () => {
  const body = createStudyStreamingBody({
    providerStream: async function* () {
      yield { text: "好", finishReason: "stop" };
    },
    onComplete: async () => undefined,
  });
  const { events: parsed } = await events(body);
  assert.deepEqual(parsed.map((event) => event.event), ["start", "delta", "done"]);
});

nodeTest("带图任务的收集器每段推理通知一次，结果里没有推理原文", async () => {
  let thinkingCalls = 0;
  const data = await collectStudyStream((async function* () {
    yield { thinking: true, reasoning: SECRET };
    yield { thinking: true, reasoning: SECRET };
    yield { text: "先看这里", finishReason: "stop" };
  })(), () => {}, undefined, () => { thinkingCalls += 1; });
  assert.equal(thinkingCalls, 1);
  assert.equal(JSON.stringify(data).includes("x=3"), false);
});

nodeTest("带图任务流把 thinking 转成空事件", async () => {
  const body = createStudyJobStream({
    jobId: "job-thinking",
    run: async (emit, _signal, thinking) => {
      thinking();
      emit("先看这里");
      return { usage: null, content: [{ type: "text", text: "先看这里" }] };
    },
  });
  const { raw, events: parsed } = await events(body);
  assert.deepEqual(parsed.map((event) => event.event), ["start", "thinking", "delta", "usage", "done"]);
  assert.equal(parsed[1].data, "{}");
  assert.equal(raw.includes("x=3"), false);
});

nodeTest("记忆工具包装只交出 thinking 标记，推理原文留在服务端", async () => {
  const out: any[] = [];
  for await (const delta of streamWithMemoryTools({
    stream: async function* () {
      yield { reasoning: SECRET, thinking: true };
      yield { text: "先看这里", finishReason: "stop" };
    } as any,
    messages: [],
    system: "",
    options: {},
    session: { definitions: [], execute: async () => ({ forModel: {} }) } as any,
  })) out.push(delta);
  assert.equal(out[0].thinking, true);
  assert.equal(JSON.stringify(out).includes("x=3"), false);
});

nodeTest("线上回答接口：模型先推理再回答时，SSE 有 thinking 且不含推理原文，计费照常", async () => {
  const rpcCalls: string[] = [];
  const client = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push(name);
      if (name === "reserve_provider_token_usage") {
        return { data: [{ ok: true, access_mode: "subscription", unlocked: false, plan_key: "pro", plan_label: "Pro",
          quota_limit: 300, quota_used: 10, remaining: 290, topup_balance: 0, topup_granted: 0, model_usage: {},
          period_ends_at: null, model_allowed: true, reason: null, used_topup: false,
          reservation_key: args.p_reservation_key, reserved_credits: 12 }], error: null };
      }
      if (name === "mark_deepseek_provider_started") return { data: [{ ok: true, status: "provider_started", reservation_key: args.p_reservation_key }], error: null };
      if (name === "record_deepseek_provider_usage") return { data: [{ ok: true, status: "provider_completed", reservation_key: args.p_reservation_key }], error: null };
      if (name === "settle_deepseek_token_usage") {
        return { data: [{ ok: true, status: "settled", reservation_key: args.p_reservation_key, charged_credits: 1,
          released_credits: 11, quota_used: 11, topup_balance: 0, used_count: 1, model_usage: { default: 1 }, reason: null }], error: null };
      }
      throw new Error(`unexpected RPC ${name}`);
    },
  };
  const handler = workerAI.createAskClaudeHandler({
    env: { DEEPSEEK_API_KEY: "test-deepseek-key" },
    getClient: () => client,
    requireUser: async () => ({ id: "11111111-1111-4111-8111-111111111111", user_metadata: {} }),
    unlimitedMode: false,
    getProductMode: async () => "subscriptions",
    assertModeFeature: async () => {},
    tokenPricingForModel: () => ({
      provider: "deepseek",
      model: "deepseek-flash",
      rates: { inputPerToken: 1 / 24_000, cachedInputPerToken: 1 / 24_000, outputPerToken: 1 / 24_000, reasoningPerToken: 1 / 24_000, imagePerToken: 1 / 24_000 },
      imageTokenReservePerImage: 4096,
      maxCompletionTokens: 384_000,
    }),
    fetchImpl: async () => new Response(sseBody(upstream([
      { reasoning: SECRET },
      { reasoning: SECRET },
      { content: "先看" },
      { content: "这里", finish: "stop" },
    ])), { status: 200 }),
  } as any);
  const result: any = await handler({
    httpMethod: "POST",
    body: JSON.stringify({ subject: "math", mode: "solve", modelKey: "default", stream: true, messages: [{ role: "user", content: "一道题" }] }),
  } as any);
  assert.equal(result.statusCode, 200);
  const { raw, events: parsed } = await events(result.body);
  assert.deepEqual(parsed.map((event) => event.event), ["start", "thinking", "delta", "delta", "usage", "done"]);
  assert.equal(raw.includes("x=3"), false);
  assert.equal(rpcCalls.filter((name) => name === "settle_deepseek_token_usage").length, 1);
});

nodeTest("现有前端忽略 thinking 事件，回答文字不受影响", async () => {
  const protocol = [
    encodeSseEvent("start", { requestId: "client-thinking" }),
    encodeSseEvent("thinking", {}),
    encodeSseEvent("delta", { text: "先看这里" }),
    encodeSseEvent("done", { finishReason: "stop" }),
  ].join("");
  const result = await readStudyApiStream("/api/ask-claude", "token", {
    fetchImpl: async () => new Response(sseBody(protocol), { status: 200 }),
    onDelta: () => {},
  }, { method: "POST" });
  assert.equal(result.text, "先看这里");
});
