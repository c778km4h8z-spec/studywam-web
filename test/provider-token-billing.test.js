import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  QWEN_38_FLASH_MAX_COMPLETION_TOKENS,
  QWEN_37_FLASH_MAX_COMPLETION_TOKENS,
  TokenPricingError,
  affordableProviderOutputBudget,
  calculateProviderCredits,
  estimateProviderReservation,
  normalizeProviderUsage,
  resolveProviderTokenPricing,
} from "../shared/providerTokenBilling.ts";
import { DEEPSEEK_V41_FLASH_MODEL } from "../shared/deepseekModels.ts";
import { TOKENS_PER_CREDIT } from "../shared/tokenCreditConstants.ts";

const providerBillingSql = readFileSync(
  new URL("../supabase_provider_token_billing_v2.sql", import.meta.url),
  "utf8"
);

test("DeepSeek 默认费率使用统一的 24K 基准，并保留五类 token 的统一权重", () => {
  const pricing = resolveProviderTokenPricing("deepseek", DEEPSEEK_V41_FLASH_MODEL, {});
  assert.equal(TOKENS_PER_CREDIT, 24_576);

  for (const field of [
    "inputTokens",
    "cachedInputTokens",
    "outputTokens",
    "reasoningTokens",
    "imageTokens",
  ]) {
    const usage = {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      imageTokens: 0,
      providerUsageAvailable: true,
      imageTokensReported: true,
      promptTokens: 0,
      completionTokens: 0,
      [field]: TOKENS_PER_CREDIT,
    };
    assert.equal(calculateProviderCredits(usage, pricing), 1, field);
  }
});

test("24K 基准只改变共同换算尺度，不改变 Qwen 的现有相对权重", () => {
  const pricing = resolveProviderTokenPricing("qwen", "qwen3.8-flash", {});
  assert.equal(pricing.rates.inputPerToken, 0.25 / TOKENS_PER_CREDIT);
  assert.equal(pricing.rates.cachedInputPerToken, 0.05 / TOKENS_PER_CREDIT);
  assert.equal(pricing.rates.outputPerToken, 1 / TOKENS_PER_CREDIT);
  assert.equal(pricing.rates.reasoningPerToken, 1 / TOKENS_PER_CREDIT);
  assert.equal(pricing.rates.imagePerToken, 0.25 / TOKENS_PER_CREDIT);
});

test("38,393 raw token 按当前公式在 24K 基准下向上取整为 2 credits", () => {
  const pricing = resolveProviderTokenPricing("deepseek", DEEPSEEK_V41_FLASH_MODEL, {});
  const usage = normalizeProviderUsage("deepseek", {
    prompt_tokens: 11_013,
    completion_tokens: 27_380,
    prompt_tokens_details: { cached_tokens: 2_816 },
  });

  assert.equal(
    calculateProviderCredits(usage, pricing),
    Math.ceil(38_393 / TOKENS_PER_CREDIT)
  );
});

test("Qwen usage 使用自身的缓存、图片、可见输出和推理 token 字段", () => {
  const usage = normalizeProviderUsage("qwen", {
    prompt_tokens: 1_200,
    completion_tokens: 800,
    prompt_tokens_details: { cached_tokens: 200, image_tokens: 100 },
    completion_tokens_details: { reasoning_tokens: 500 },
  }, { imageCount: 1 });

  assert.deepEqual(usage, {
    inputTokens: 900,
    cachedInputTokens: 200,
    outputTokens: 300,
    reasoningTokens: 500,
    imageTokens: 100,
    providerUsageAvailable: true,
    imageTokensReported: true,
    promptTokens: 1_200,
    completionTokens: 800,
  });
});

test("Qwen 费率只从自己的环境变量读取，不会回退到 DeepSeek 费率", () => {
  const pricing = resolveProviderTokenPricing("qwen", "qwen3.8-flash", {
    DEEPSEEK_OUTPUT_CREDITS_PER_1K: "999",
    QWEN3_8_FLASH_INPUT_CREDITS_PER_1K: "1",
    QWEN3_8_FLASH_CACHED_INPUT_CREDITS_PER_1K: "0.2",
    QWEN3_8_FLASH_OUTPUT_CREDITS_PER_1K: "4",
    QWEN3_8_FLASH_REASONING_CREDITS_PER_1K: "5",
    QWEN3_8_FLASH_IMAGE_CREDITS_PER_1K: "2",
  });
  const charged = calculateProviderCredits({
    inputTokens: 1_000,
    cachedInputTokens: 1_000,
    outputTokens: 1_000,
    reasoningTokens: 1_000,
    imageTokens: 1_000,
    providerUsageAvailable: true,
    imageTokensReported: true,
    promptTokens: 3_000,
    completionTokens: 2_000,
  }, pricing);

  assert.equal(pricing.provider, "qwen");
  assert.equal(pricing.rates.outputPerToken, 0.004);
  assert.equal(charged, 13);
});

test("未知 provider/model 必须 fail closed，不能静默使用别家的价格", () => {
  assert.throws(
    () => resolveProviderTokenPricing("qwen", "qwen-unconfigured", {}),
    TokenPricingError
  );
  assert.throws(
    () => resolveProviderTokenPricing("unknown", "whatever", {}),
    TokenPricingError
  );
});

test("Qwen reservation 不会把 384K 的 DeepSeek 输出上限带入后台任务", () => {
  const pricing = resolveProviderTokenPricing("qwen", "qwen3.8-flash", {});
  const estimate = estimateProviderReservation({
    system: "系统提示",
    messages: [{ content: "一道题" }],
    imageCount: 0,
    maxTokens: 384_000,
    pricing,
  });
  const budget = affordableProviderOutputBudget({
    reservedCredits: estimate.reservedCredits,
    inputTokenEstimate: estimate.inputTokenEstimate,
    imageTokenEstimate: estimate.imageTokenEstimate,
    pricing,
    providerMaxTokens: 384_000,
  });

  assert.equal(estimate.outputTokenEstimate, QWEN_38_FLASH_MAX_COMPLETION_TOKENS);
  assert.equal(budget.maxTokens, QWEN_38_FLASH_MAX_COMPLETION_TOKENS);
  assert.equal(QWEN_37_FLASH_MAX_COMPLETION_TOKENS, QWEN_38_FLASH_MAX_COMPLETION_TOKENS);
});

test("provider migration 记录实际 provider/model，并且不向浏览器开放 RPC", () => {
  assert.match(providerBillingSql, /add column if not exists provider_model text/);
  assert.match(providerBillingSql, /check \(provider in \('deepseek', 'qwen'\)\)/);
  assert.match(providerBillingSql, /create or replace function public\.reserve_provider_token_usage/);
  assert.match(providerBillingSql, /provider = normalized_provider/);
  assert.match(providerBillingSql, /provider_model = normalized_provider_model/);
  assert.match(providerBillingSql, /revoke all on function public\.reserve_provider_token_usage[\s\S]*from public, anon, authenticated/);
  assert.match(providerBillingSql, /grant execute on function public\.reserve_provider_token_usage[\s\S]*to service_role/);
});

test("联网搜索 / 读页按次折成额度：加在 token 之后再取整，次数随用量保存", async () => {
  const { calculateProviderCredits, withWebToolCalls, webToolCallsFrom, WEB_TOOL_CREDITS_PER_CALL, WEB_TOOL_USAGE_KEY } = await import("../shared/providerTokenBilling.ts");
  const pricing = { provider: "deepseek", model: "m", rates: { inputPerToken: 1 / 24576, cachedInputPerToken: 1 / 24576, outputPerToken: 1 / 24576, reasoningPerToken: 1 / 24576, imagePerToken: 1 / 24576 }, imageTokenReservePerImage: 0, maxCompletionTokens: 1000 };
  const usage = { inputTokens: 24576 * 2, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, imageTokens: 0 };
  assert.equal(calculateProviderCredits(usage, pricing), 2);
  assert.equal(calculateProviderCredits(usage, pricing, 3 * WEB_TOOL_CREDITS_PER_CALL), 3);
  const tagged = withWebToolCalls({ prompt_tokens: 1 }, 3);
  assert.equal(tagged[WEB_TOOL_USAGE_KEY], 3);
  assert.equal(webToolCallsFrom(tagged), 3);
  assert.equal(webToolCallsFrom({ [WEB_TOOL_USAGE_KEY]: 999 }), 10, "A stored count is capped");
  assert.equal(webToolCallsFrom(null), 0);
  assert.equal(withWebToolCalls(null, 3), null, "No usage, nothing to tag");
  assert.deepEqual(withWebToolCalls({ prompt_tokens: 1 }, 0), { prompt_tokens: 1 });
});
