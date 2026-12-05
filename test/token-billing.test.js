import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  affordableDeepSeekOutputBudget,
  calculateDeepSeekCredits,
  DEFAULT_DEEPSEEK_TOKEN_RATES,
  DEEPSEEK_MAX_OUTPUT_TOKENS,
  estimateDeepSeekReservation,
  mergeDeepSeekProviderUsage,
  normalizeDeepSeekUsage,
  readDeepSeekTokenRates,
} from "../shared/tokenBilling.ts";
import { TOKENS_PER_CREDIT } from "../shared/tokenCreditConstants.ts";

const tokenBillingSql = readFileSync(
  new URL("../supabase_deepseek_token_billing.sql", import.meta.url),
  "utf8"
);

test("旧 DeepSeek 兼容费率也使用统一的 24K 基准", () => {
  assert.equal(TOKENS_PER_CREDIT, 24_576);
  assert.deepEqual(DEFAULT_DEEPSEEK_TOKEN_RATES, {
    inputPerToken: 1 / TOKENS_PER_CREDIT,
    outputPerToken: 1 / TOKENS_PER_CREDIT,
    reasoningPerToken: 1 / TOKENS_PER_CREDIT,
    imagePerToken: 1 / TOKENS_PER_CREDIT,
  });

  const usage = normalizeDeepSeekUsage({
    prompt_tokens: 11_013,
    completion_tokens: 27_380,
    prompt_tokens_details: { cached_tokens: 2_816 },
  });
  assert.equal(
    calculateDeepSeekCredits(usage),
    Math.ceil(38_393 / TOKENS_PER_CREDIT)
  );
});

test("DeepSeek usage 会把推理 token 与可见输出 token 分开", () => {
  const usage = normalizeDeepSeekUsage(
    {
      prompt_tokens: 100,
      completion_tokens: 50,
      completion_tokens_details: { reasoning_tokens: 20 },
      prompt_tokens_details: { image_tokens: 12 },
    },
    { imageCount: 1 }
  );

  assert.deepEqual(usage, {
    inputTokens: 88,
    outputTokens: 30,
    reasoningTokens: 20,
    imageTokens: 12,
    providerUsageAvailable: true,
    imageTokensReported: true,
    promptTokens: 100,
    completionTokens: 50,
  });
});

test("DeepSeek credit 使用统一加法成本公式并向上取整", () => {
  const usage = normalizeDeepSeekUsage({
    prompt_tokens: 100,
    completion_tokens: 50,
    completion_tokens_details: { reasoning_tokens: 20 },
    image_tokens: 10,
  }, { imageCount: 1 });
  const rates = {
    inputPerToken: 0.01,
    outputPerToken: 0.02,
    reasoningPerToken: 0.03,
    imagePerToken: 0.04,
  };

  // 90×.01 + 30×.02 + 20×.03 + 10×.04 = 2.5，向上取整为 3。
  assert.equal(calculateDeepSeekCredits(usage, rates), 3);
});

test("预扣估算覆盖完整输出上限，文字按上界估算且不计算 base64 字符串", () => {
  const estimate = estimateDeepSeekReservation({
    system: "系统提示",
    messages: [{ role: "user", content: [{ type: "text", text: "题目" }, { type: "image", source: { data: "很长的 base64" } }] }],
    imageCount: 2,
    maxTokens: DEEPSEEK_MAX_OUTPUT_TOKENS,
  });

  assert.equal(estimate.outputTokenEstimate, DEEPSEEK_MAX_OUTPUT_TOKENS);
  assert.equal(estimate.inputTokenEstimate, "系统提示题目".length);
  assert.equal(estimate.imageTokenEstimate, 8192);
  assert.ok(estimate.reservedCredits >= 2);
});

test("3 credit 生成较小动态预算，16 credit 可恢复完整 384K 上限", () => {
  const estimate = estimateDeepSeekReservation({
    system: "系统提示",
    messages: [{ role: "user", content: "一道题" }],
    imageCount: 0,
  });
  const threeCredits = affordableDeepSeekOutputBudget({
    reservedCredits: 3,
    inputTokenEstimate: estimate.inputTokenEstimate,
    imageTokenEstimate: estimate.imageTokenEstimate,
  });
  const sixteenCredits = affordableDeepSeekOutputBudget({
    reservedCredits: 16,
    inputTokenEstimate: estimate.inputTokenEstimate,
    imageTokenEstimate: estimate.imageTokenEstimate,
  });

  assert.ok(threeCredits.maxTokens > 70_000);
  assert.ok(threeCredits.maxTokens < DEEPSEEK_MAX_OUTPUT_TOKENS);
  assert.equal(sixteenCredits.maxTokens, DEEPSEEK_MAX_OUTPUT_TOKENS);
});

test("固定输入成本已经超过预扣额度时不调用模型", () => {
  const budget = affordableDeepSeekOutputBudget({
    reservedCredits: 1,
    inputTokenEstimate: 40_000,
    imageTokenEstimate: 0,
  });

  assert.equal(budget.maxTokens, 0);
});

test("重复请求的 provider usage 会累加，用于把重试成本一起结算", () => {
  const merged = mergeDeepSeekProviderUsage(
    {
      prompt_tokens: 10,
      completion_tokens: 20,
      completion_tokens_details: { reasoning_tokens: 8 },
    },
    {
      prompt_tokens: 12,
      completion_tokens: 5,
      completion_tokens_details: { reasoning_tokens: 2 },
    }
  );

  assert.equal(merged.prompt_tokens, 22);
  assert.equal(merged.completion_tokens, 25);
  assert.equal(merged.completion_tokens_details.reasoning_tokens, 10);
});

test("空的环境变量不会把内部单价意外变成零", () => {
  assert.deepEqual(readDeepSeekTokenRates({
    DEEPSEEK_INPUT_CREDITS_PER_1K: "",
    DEEPSEEK_OUTPUT_CREDITS_PER_1K: "",
    DEEPSEEK_REASONING_CREDITS_PER_1K: "",
    DEEPSEEK_IMAGE_CREDITS_PER_1K: "",
  }), DEFAULT_DEEPSEEK_TOKEN_RATES);
});

test("数据库会按余额缩小预扣，并保护已经开始的供应商请求", () => {
  assert.match(tokenBillingSql, /actual_reserved_credits := least\(/);
  assert.match(tokenBillingSql, /effective_plan := public\.resolve_effective_plan_key\(p_target_user_id\)/);
  assert.match(tokenBillingSql, /effective_model_allowed :=/);
  assert.match(tokenBillingSql, /create or replace function public\.mark_deepseek_provider_started/);
  assert.match(tokenBillingSql, /create or replace function public\.record_deepseek_provider_usage/);
  assert.match(tokenBillingSql, /create or replace function public\.reconcile_pending_deepseek_usage/);
  assert.match(tokenBillingSql, /status = 'provider_started'/);
  assert.match(tokenBillingSql, /status = 'provider_completed'/);
  assert.match(
    tokenBillingSql,
    /where user_id = target_user_id\s+and status = 'reserved'\s+and expires_at <= now\(\)/
  );
});

test("预扣时顺带回收上一轮未结算的用量，避免客户端每次请求都单独调用 reconcile", () => {
  const reserveFnMatch = tokenBillingSql.match(
    /create or replace function public\.reserve_deepseek_token_usage\([\s\S]*?\nend;\n\$\$;/
  );
  assert.ok(reserveFnMatch, "应该能找到 reserve_deepseek_token_usage 的完整函数体");
  assert.match(
    reserveFnMatch[0],
    /perform public\.reconcile_pending_deepseek_usage\(p_target_user_id/
  );
});

test("实际费用超出预扣时数据库记录真实用量并全额退款", () => {
  assert.match(tokenBillingSql, /if p_charged_credits > ledger\.reserved_credits then/);
  assert.match(tokenBillingSql, /status = 'over_budget'/);
  assert.match(tokenBillingSql, /calculated_credits = p_charged_credits/);
  assert.match(tokenBillingSql, /released_credits = ledger_update\.reserved_credits/);
  assert.match(tokenBillingSql, /'actual_charge_exceeds_reservation'/);
});

test("真实 usage 会在扣款前持久化，provider_completed 不会被过期或失败释放", () => {
  assert.match(tokenBillingSql, /provider_completed_at = now\(\)/);
  assert.match(tokenBillingSql, /calculated_credits = p_calculated_credits/);
  assert.match(
    tokenBillingSql,
    /if ledger\.status = 'provider_completed' then[\s\S]*p_charged_credits := coalesce\(ledger\.calculated_credits, ledger\.reserved_credits\)/
  );
  assert.match(
    tokenBillingSql,
    /if ledger\.status not in \('reserved', 'provider_started'\) then/
  );
  assert.match(
    tokenBillingSql,
    /where ledger_row\.user_id = p_target_user_id\s+and ledger_row\.status = 'provider_completed'/
  );
});
