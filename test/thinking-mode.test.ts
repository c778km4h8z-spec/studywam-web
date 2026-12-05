import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { SseParser } from "../shared/sse.ts";
import { createStudyStreamingBody, STUDY_STREAM_HEARTBEAT_MS } from "../shared/studyStreaming.ts";
import * as workerAI from "../cloudflare/api/ai/study-answer.js";

process.env.DEEPSEEK_API_KEY = "test-deepseek-key";
const USER = "11111111-1111-4111-8111-111111111111";

function streamingHandler(implementation: any, { now }: { now?: () => number } = {}) {
  const usage = {
    ok: true, access_mode: "subscription", unlocked: false, plan_key: "pro", plan_label: "Pro",
    quota_limit: 300, quota_used: 10, remaining: 290, topup_balance: 0, topup_granted: 0, model_usage: {},
    period_ends_at: null, model_allowed: true, reason: null, used_topup: false, reserved_credits: 12,
  };
  const client = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === "reserve_provider_token_usage") return { data: [{ ...usage, reservation_key: args.p_reservation_key }], error: null };
      if (name === "mark_deepseek_provider_started") return { data: [{ ok: true, status: "provider_started", reservation_key: args.p_reservation_key }], error: null };
      if (name === "record_deepseek_provider_usage") return { data: [{ ok: true, status: "provider_completed", reservation_key: args.p_reservation_key }], error: null };
      if (name === "settle_deepseek_token_usage") {
        return { data: [{ ok: true, status: "settled", reservation_key: args.p_reservation_key, charged_credits: 1, released_credits: 11,
          quota_used: 11, topup_balance: 0, used_count: 1, model_usage: { default: 1 }, reason: null }], error: null };
      }
      if (name === "release_deepseek_token_usage") return { data: [{ ok: true, status: "released", reservation_key: args.p_reservation_key }], error: null };
      throw new Error(`unexpected RPC ${name}`);
    },
  };
  let providerRequest: Record<string, any> | undefined;
  const upstream = [
    "data: {\"id\":\"s1\",\"choices\":[{\"delta\":{\"content\":\"先看\"},\"finish_reason\":null}]}\n\n",
    "data: {\"id\":\"s1\",\"choices\":[{\"delta\":{\"content\":\"这里\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":4,\"completion_tokens\":3}}\n\n",
    "data: [DONE]\n\n",
  ].join("");
  const handler = implementation.createAskClaudeHandler({
    env: { DEEPSEEK_API_KEY: "test-deepseek-key" },
    getClient: () => client,
    requireUser: async () => ({ id: USER, user_metadata: {} }),
    unlimitedMode: false,
    getProductMode: async () => "subscriptions",
    assertModeFeature: async () => {},
    tokenPricingForModel: () => ({
      provider: "deepseek", model: "deepseek-flash",
      rates: { inputPerToken: 1 / 24_000, cachedInputPerToken: 1 / 24_000, outputPerToken: 1 / 24_000, reasoningPerToken: 1 / 24_000, imagePerToken: 1 / 24_000 },
      imageTokenReservePerImage: 4096, maxCompletionTokens: 384_000,
    }),
    ...(now ? { now } : {}),
    fetchImpl: async (_input: RequestInfo | URL, init?: RequestInit) => {
      providerRequest = JSON.parse(String(init?.body));
      return new Response(upstream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    },
  });
  const call = (body: Record<string, unknown>) => handler({
    httpMethod: "POST",
    body: JSON.stringify({ subject: "math", mode: "solve", modelKey: "default", messages: [{ role: "user", content: "一道题" }], ...body }),
  });
  return { call, provider: () => providerRequest };
}

/** 准备阶段已用掉 30 秒：旧的 26 秒同步预算会直接放弃，流式文字回答不应再受它限制。 */
const slowPreparation = () => {
  let calls = 0;
  return () => (calls++ === 0 ? 0 : 30_000);
};

test("Worker：流式文字回答不再受旧的 26 秒同步预算限制，并按开关关闭思考", async () => {
  const { call, provider } = streamingHandler(workerAI, { now: slowPreparation() });
  const result: any = await call({ stream: true, thinking: false });
  assert.equal(result.statusCode, 200);
  const parser = new SseParser();
  const events = parser.push(await new Response(result.body).text()).concat(parser.end());
  assert.deepEqual(events.map((event) => event.event), ["start", "delta", "delta", "usage", "done"]);
  assert.deepEqual(provider()?.thinking, { type: "disabled" });
  assert.ok(workerAI.DEEPSEEK_STREAM_TIME_BUDGET_MS >= 5 * 60_000);
});

test("非流式请求仍保留原来的同步预算（准备阶段超时直接提示重新发送）", async () => {
  for (const implementation of [workerAI]) {
    const { call } = streamingHandler(implementation, { now: slowPreparation() });
    const result: any = await call({ thinking: false });
    assert.equal(result.statusCode, 504);
    assert.equal(JSON.parse(result.body).reason, "sync_budget_exhausted");
  }
});

test("流式回答在等待第一个字时发送心跳注释，客户端解析时忽略", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const body = createStudyStreamingBody({
      requestId: "heartbeat-test",
      providerStream: async function* () {
        await waiting;
        yield { text: "答案", usage: { prompt_tokens: 1, completion_tokens: 1 }, finishReason: "stop" };
      },
      onComplete: async () => ({}),
      onFailure: async () => undefined,
    });
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let text = decoder.decode((await reader.read()).value);
    assert.match(text, /event: start/);
    mock.timers.tick(STUDY_STREAM_HEARTBEAT_MS);
    text += decoder.decode((await reader.read()).value);
    assert.match(text, /: heartbeat\n\n/);
    release();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value);
    }
    const parser = new SseParser();
    const events = parser.push(text).concat(parser.end());
    assert.deepEqual(events.map((event) => event.event), ["start", "delta", "done"]);
  } finally {
    mock.timers.reset();
  }
});
