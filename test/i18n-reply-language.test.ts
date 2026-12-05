import test from "node:test";
import assert from "node:assert/strict";
import * as workerAI from "../cloudflare/api/ai/study-answer.js";
import { replyLanguageRule } from "../shared/replyLanguage.ts";
import { formatBatchCheckResult } from "../shared/batchCheck.ts";
import { correctAnswerClarificationText, CORRECT_ANSWER_CLARIFICATION_TEXT } from "../shared/solveReply.ts";

process.env.DEEPSEEK_API_KEY = "test-deepseek-key";
const USER = "11111111-1111-4111-8111-111111111111";
// The only thing after the reply-language rule is the hour-rounded clock line (F16 S1); pin it: 13:10 UTC is 21:10 in Asia/Shanghai.
const CLOCK_NOW = Date.parse("2026-10-23T13:10:00Z");
const CLOCK_PARAGRAPH = "\n\nNow: Friday 2026-10-23, around 21:00 (Asia/Shanghai).";

test("回答语言由模型按学生判断，界面语言只是还没写字时的默认，协议部分不翻译", () => {
  for (const [locale, ui] of [["zh", "中文"], [undefined, "中文"], ["fr", "中文"], ["en", "英文"]] as const) {
    const rule = replyLanguageRule(locale);
    assert.match(rule, /不按界面语言写死，由你根据学生来判断/);
    assert.match(rule, /中英混用/);
    assert.match(rule, new RegExp(`用界面语言（${ui}）`));
    assert.match(rule, /<node-evaluation>/);
    assert.match(rule, /JSON 的键名/);
    assert.match(rule, /标题：/);
    assert.match(rule, /完整的 \$\.\.\.\$ 行内公式/);
  }
});

function handlerFor(implementation: any) {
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
  const requests: Record<string, any>[] = [];
  const upstream = [
    "data: {\"id\":\"s1\",\"choices\":[{\"delta\":{\"content\":\"Look here\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":4,\"completion_tokens\":3}}\n\n",
    "data: [DONE]\n\n",
  ].join("");
  const handler = implementation.createAskClaudeHandler({
    env: { DEEPSEEK_API_KEY: "test-deepseek-key" },
    getClient: () => client,
    requireUser: async () => ({ id: USER, user_metadata: {} }),
    unlimitedMode: false,
    now: () => CLOCK_NOW,
    getProductMode: async () => "subscriptions",
    assertModeFeature: async () => {},
    tokenPricingForModel: () => ({
      provider: "deepseek", model: "deepseek-flash",
      rates: { inputPerToken: 1 / 24_000, cachedInputPerToken: 1 / 24_000, outputPerToken: 1 / 24_000, reasoningPerToken: 1 / 24_000, imagePerToken: 1 / 24_000 },
      imageTokenReservePerImage: 4096, maxCompletionTokens: 384_000,
    }),
    fetchImpl: async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      return new Response(upstream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    },
  });
  const call = (headers: Record<string, string>) => handler({
    httpMethod: "POST",
    headers,
    body: JSON.stringify({ subject: "math", mode: "solve", modelKey: "default", messages: [{ role: "user", content: "一道题" }] }),
  });
  const system = () => String(requests.at(-1)?.messages?.find((message: any) => message.role === "system")?.content || "");
  return { call, system };
}

for (const [name, implementation] of [["Worker", workerAI]] as const) {
  test(`${name}：每个请求的系统提示词末尾都有回答语言要求，界面语言只决定默认`, async () => {
    const { call, system } = handlerFor(implementation);
    await call({ "x-studywam-locale": "en" });
    assert.ok(system().endsWith(replyLanguageRule("en") + CLOCK_PARAGRAPH));
    assert.match(system(), /用界面语言（英文）/);
    await call({});
    assert.ok(system().endsWith(replyLanguageRule("zh") + CLOCK_PARAGRAPH));
  });
}

test("批量找错题汇总与「看起来做对了」按语言写出", () => {
  const result = {
    allClear: false, complete: true, imageCount: 2,
    issues: [{ number: 3, imageIndex: 2, errorType: "calculation", confidence: "high" }],
    unreadable: [],
  } as any;
  assert.equal(formatBatchCheckResult(result, "zh"), "第 2 张 · 第 3 题 可能是计算错误\n其余题目看起来没问题");
  assert.equal(formatBatchCheckResult(result, "en"), "Image 2 · Question 3: Possibly a calculation error\nThe rest look fine");
  assert.equal(formatBatchCheckResult({ ...result, allClear: true }, "en"), "Everything on this page looks right");
  assert.equal(correctAnswerClarificationText("zh"), CORRECT_ANSWER_CLARIFICATION_TEXT);
  assert.doesNotMatch(correctAnswerClarificationText("en"), /[一-鿿]/);
});
