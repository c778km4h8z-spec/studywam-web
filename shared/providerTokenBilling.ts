// 供应商无关的 token 用量与 credit 规则。
//
// 浏览器不使用本文件；它只由 Netlify Functions 在服务器端做预扣与结算。
// 数据库中的 RPC 还保留历史的 `deepseek` 名称以兼容已执行的迁移，但每次计算
// 必须显式带上 provider + model，不能把其他 provider 的 usage 套进 DeepSeek 的规则。

import { DEEPSEEK_V41_FLASH_MODEL } from "./deepseekModels.ts";
import { TOKENS_PER_CREDIT } from "./tokenCreditConstants.ts";

export type TokenUsageProvider = "deepseek" | "qwen";

export interface TokenUsageRates {
  inputPerToken: number;
  cachedInputPerToken: number;
  outputPerToken: number;
  reasoningPerToken: number;
  imagePerToken: number;
}

export interface NormalizedProviderUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  imageTokens: number;
  providerUsageAvailable: boolean;
  imageTokensReported: boolean;
  promptTokens: number;
  completionTokens: number;
}

export interface ProviderTokenPricing {
  provider: TokenUsageProvider;
  model: string;
  rates: TokenUsageRates;
  imageTokenReservePerImage: number;
  maxCompletionTokens: number;
}

export interface TokenReservationEstimate {
  reservedCredits: number;
  inputTokenEstimate: number;
  imageTokenEstimate: number;
  outputTokenEstimate: number;
}

export interface AffordableOutputBudget {
  maxTokens: number;
  fixedCreditEstimate: number;
  outputCreditBudget: number;
}

export class TokenPricingError extends Error {
  code = "token_pricing_missing";
}

export const DEEPSEEK_MAX_COMPLETION_TOKENS = 384_000;
export const QWEN_38_FLASH_MAX_COMPLETION_TOKENS = 16_384;
// 保留旧型号的上限，供已经创建但尚未完成的历史任务结算/恢复。
export const QWEN_37_FLASH_MAX_COMPLETION_TOKENS = 16_384;

const tokenCreditRate = (weight = 1) => weight / TOKENS_PER_CREDIT;

const DEEPSEEK_DEFAULT_RATES: TokenUsageRates = Object.freeze({
  inputPerToken: tokenCreditRate(),
  cachedInputPerToken: tokenCreditRate(),
  outputPerToken: tokenCreditRate(),
  reasoningPerToken: tokenCreditRate(),
  imagePerToken: tokenCreditRate(),
});

// Qwen3.8-Flash 的输入/输出价格并不相同。这里的数值是 StudyWAM credit
// 换算策略，不是直接透出供应商人民币账单；输入、缓存输入和输出保留各自独立的
// 环境变量，以便恢复收费前按最终产品定价调节。
const QWEN_38_FLASH_DEFAULT_RATES: TokenUsageRates = Object.freeze({
  inputPerToken: tokenCreditRate(0.25),
  cachedInputPerToken: tokenCreditRate(0.05),
  outputPerToken: tokenCreditRate(),
  reasoningPerToken: tokenCreditRate(),
  imagePerToken: tokenCreditRate(0.25),
});
// 3.7 的费率继续保留，确保迁移前创建的任务可以被恢复和结算。
const QWEN_37_FLASH_DEFAULT_RATES = QWEN_38_FLASH_DEFAULT_RATES;

const MODEL_RULES: Record<TokenUsageProvider, Record<string, Omit<ProviderTokenPricing, "provider" | "model" | "rates"> & { envPrefix: string; defaultRates: TokenUsageRates }>> = {
  deepseek: {
    [DEEPSEEK_V41_FLASH_MODEL]: {
      envPrefix: "DEEPSEEK",
      defaultRates: DEEPSEEK_DEFAULT_RATES,
      imageTokenReservePerImage: 4096,
      maxCompletionTokens: DEEPSEEK_MAX_COMPLETION_TOKENS,
    },
    // 仅供迁移前已经创建的任务恢复/结算；新请求不会选择这些型号。
    "deepseek-v4-flash": {
      envPrefix: "DEEPSEEK",
      defaultRates: DEEPSEEK_DEFAULT_RATES,
      imageTokenReservePerImage: 4096,
      maxCompletionTokens: DEEPSEEK_MAX_COMPLETION_TOKENS,
    },
    "deepseek-v4-flash-vision-exp": {
      envPrefix: "DEEPSEEK",
      defaultRates: DEEPSEEK_DEFAULT_RATES,
      imageTokenReservePerImage: 4096,
      maxCompletionTokens: DEEPSEEK_MAX_COMPLETION_TOKENS,
    },
  },
  qwen: {
    "qwen3.8-flash": {
      envPrefix: "QWEN3_8_FLASH",
      defaultRates: QWEN_38_FLASH_DEFAULT_RATES,
      imageTokenReservePerImage: 4096,
      maxCompletionTokens: QWEN_38_FLASH_MAX_COMPLETION_TOKENS,
    },
    "qwen3.7-flash": {
      envPrefix: "QWEN3_7_FLASH",
      defaultRates: QWEN_37_FLASH_DEFAULT_RATES,
      imageTokenReservePerImage: 4096,
      maxCompletionTokens: QWEN_37_FLASH_MAX_COMPLETION_TOKENS,
    },
  },
};

function nonNegativeInteger(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function firstInteger(...values: unknown[]): number | null {
  for (const value of values) {
    const number = nonNegativeInteger(value);
    if (number !== null) return number;
  }
  return null;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function numericRate(value: unknown, fallback: number): number {
  if (typeof value === "string" && !value.trim()) return fallback;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function rateFromEnv(env: Record<string, unknown>, key: string, fallbackPerToken: number): number {
  // 变量按每 1K token 的 credit 表示，方便在 Netlify 中人工核对。
  return numericRate(env[key], fallbackPerToken * 1000) / 1000;
}

function textLength(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce((total, block) => total + (typeof record(block).text === "string"
    ? String(record(block).text).length
    : 0), 0);
}

function ratesForRule(
  env: Record<string, unknown>,
  envPrefix: string,
  defaults: TokenUsageRates
): TokenUsageRates {
  return {
    inputPerToken: rateFromEnv(env, `${envPrefix}_INPUT_CREDITS_PER_1K`, defaults.inputPerToken),
    cachedInputPerToken: rateFromEnv(
      env,
      `${envPrefix}_CACHED_INPUT_CREDITS_PER_1K`,
      defaults.cachedInputPerToken
    ),
    outputPerToken: rateFromEnv(env, `${envPrefix}_OUTPUT_CREDITS_PER_1K`, defaults.outputPerToken),
    reasoningPerToken: rateFromEnv(
      env,
      `${envPrefix}_REASONING_CREDITS_PER_1K`,
      defaults.reasoningPerToken
    ),
    imagePerToken: rateFromEnv(env, `${envPrefix}_IMAGE_CREDITS_PER_1K`, defaults.imagePerToken),
  };
}

export function resolveProviderTokenPricing(
  provider: unknown,
  model: unknown,
  env: Record<string, unknown> = {}
): ProviderTokenPricing {
  const normalizedProvider = String(provider || "").trim().toLowerCase() as TokenUsageProvider;
  const normalizedModel = String(model || "").trim();
  const rule = MODEL_RULES[normalizedProvider]?.[normalizedModel];
  if (!rule) {
    throw new TokenPricingError(
      `未配置 ${normalizedProvider || "unknown"}/${normalizedModel || "unknown"} 的 token 计费规则`
    );
  }
  return {
    provider: normalizedProvider,
    model: normalizedModel,
    rates: ratesForRule(env, rule.envPrefix, rule.defaultRates),
    imageTokenReservePerImage: rule.imageTokenReservePerImage,
    maxCompletionTokens: rule.maxCompletionTokens,
  };
}

export function normalizeProviderUsage(
  provider: TokenUsageProvider,
  rawUsage: unknown,
  { imageCount = 0 }: { imageCount?: number } = {}
): NormalizedProviderUsage {
  const usage = record(rawUsage);
  const completionDetails = record(usage.completion_tokens_details);
  const outputDetails = record(usage.output_tokens_details);
  const promptDetails = record(usage.prompt_tokens_details);

  const promptTokens = firstInteger(usage.prompt_tokens, usage.input_tokens) ?? 0;
  const completionTokens = firstInteger(usage.completion_tokens, usage.output_tokens) ?? 0;
  const reportedImageTokens = firstInteger(
    usage.image_tokens,
    usage.imageTokens,
    promptDetails.image_tokens,
    promptDetails.image_input_tokens,
    promptDetails.imageTokens
  );
  const imageTokens = imageCount > 0 ? reportedImageTokens ?? 0 : 0;
  const cachedInputTokens = Math.min(
    Math.max(0, promptTokens - imageTokens),
    firstInteger(
      usage.cached_tokens,
      usage.cached_input_tokens,
      promptDetails.cached_tokens,
      promptDetails.cached_input_tokens,
      promptDetails.cache_read_input_tokens,
      promptDetails.cachedTokens
    ) ?? 0
  );
  const reasoningTokens = Math.min(
    completionTokens,
    firstInteger(
      completionDetails.reasoning_tokens,
      completionDetails.reasoning_token_count,
      outputDetails.reasoning_tokens,
      outputDetails.reasoning_token_count,
      usage.reasoning_tokens,
      usage.reasoningTokens
    ) ?? 0
  );

  // 两个 provider 都把已明确报告的 image token 包含在 prompt/input 中；只有
  // 报告了精确图片 token 时才拆出单列，避免输入和图片被重复计费。
  const inputTokens = Math.max(0, promptTokens - imageTokens - cachedInputTokens);
  const outputTokens = Math.max(0, completionTokens - reasoningTokens);
  const providerUsageAvailable = firstInteger(
    usage.prompt_tokens,
    usage.input_tokens,
    usage.completion_tokens,
    usage.output_tokens
  ) !== null;

  // 保留参数可读性，也让未知 provider 绝不会静默落入某一个模型的规则。
  if (provider !== "deepseek" && provider !== "qwen") {
    throw new TokenPricingError(`不支持 ${String(provider)} 的 token 用量格式`);
  }
  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningTokens,
    imageTokens,
    providerUsageAvailable,
    imageTokensReported: reportedImageTokens !== null,
    promptTokens,
    completionTokens,
  };
}

// 联网搜索与读页按次付费给服务商（DeepSeek 每 1,000 次成功请求 5 元）。
// 每次 0.1 额度沿用 2026-10-17 的扣费规则，2026-10-24 套餐扩容不调整此费率。
// 次数随本轮的服务商用量一起保存，任务恢复结算时照样计入。
export const WEB_TOOL_CREDITS_PER_CALL = 0.1;
export const WEB_TOOL_USAGE_KEY = "studywam_web_tool_calls";

export function withWebToolCalls<T extends Record<string, unknown> | null | undefined>(usage: T, calls: number): T {
  if (!usage || typeof usage !== "object" || !(calls > 0)) return usage;
  return { ...usage, [WEB_TOOL_USAGE_KEY]: Math.floor(calls) } as T;
}

export function webToolCallsFrom(usage: unknown): number {
  const calls = usage && typeof usage === "object" ? Number((usage as Record<string, unknown>)[WEB_TOOL_USAGE_KEY]) : 0;
  return Number.isFinite(calls) && calls > 0 ? Math.min(Math.floor(calls), 10) : 0;
}

export function calculateProviderCredits(
  usage: NormalizedProviderUsage,
  pricing: ProviderTokenPricing,
  extraCredits = 0,
): number {
  const rates = pricing.rates;
  const rawCredits =
    usage.inputTokens * rates.inputPerToken +
    usage.cachedInputTokens * rates.cachedInputPerToken +
    usage.outputTokens * rates.outputPerToken +
    usage.reasoningTokens * rates.reasoningPerToken +
    usage.imageTokens * rates.imagePerToken;
  const credits = rawCredits + (Number.isFinite(extraCredits) && extraCredits > 0 ? extraCredits : 0);
  if (!Number.isFinite(credits) || credits < 0) {
    throw new Error("Token credit calculation is invalid");
  }
  return Math.max(0, Math.ceil(credits));
}

export function estimateProviderReservation({
  messages,
  system,
  imageCount,
  maxTokens,
  pricing,
}: {
  messages: readonly { content?: unknown }[];
  system: string;
  imageCount: number;
  maxTokens: number;
  pricing: ProviderTokenPricing;
}): TokenReservationEstimate {
  const inputTokenEstimate = Math.max(
    1,
    system.length + messages.reduce((total, message) => total + textLength(message.content), 0)
  );
  const imageTokenEstimate = Math.max(0, Math.floor(imageCount)) * pricing.imageTokenReservePerImage;
  const outputTokenEstimate = Math.max(
    1,
    Math.min(pricing.maxCompletionTokens, Math.floor(maxTokens))
  );
  const rates = pricing.rates;
  const rawCredits =
    inputTokenEstimate * rates.inputPerToken +
    imageTokenEstimate * Math.max(rates.inputPerToken, rates.imagePerToken) +
    outputTokenEstimate * Math.max(rates.outputPerToken, rates.reasoningPerToken);
  const reservedCredits = rawCredits;
  if (!Number.isFinite(reservedCredits) || reservedCredits < 0) {
    throw new Error("Token reservation calculation is invalid");
  }
  return {
    reservedCredits: Math.max(1, Math.ceil(reservedCredits)),
    inputTokenEstimate,
    imageTokenEstimate,
    outputTokenEstimate,
  };
}

export function affordableProviderOutputBudget({
  reservedCredits,
  inputTokenEstimate,
  imageTokenEstimate,
  pricing,
  providerMaxTokens,
}: {
  reservedCredits: number;
  inputTokenEstimate: number;
  imageTokenEstimate: number;
  pricing: ProviderTokenPricing;
  providerMaxTokens?: number;
}): AffordableOutputBudget {
  const rates = pricing.rates;
  const normalizedReservedCredits = Math.max(0, Math.floor(reservedCredits));
  const fixedCreditEstimate = (
    Math.max(0, Math.floor(inputTokenEstimate)) * rates.inputPerToken +
    Math.max(0, Math.floor(imageTokenEstimate)) * Math.max(rates.inputPerToken, rates.imagePerToken)
  );
  const outputCreditBudget = Math.max(0, normalizedReservedCredits - fixedCreditEstimate);
  const outputRate = Math.max(rates.outputPerToken, rates.reasoningPerToken);
  const maximum = Math.max(0, Math.min(
    pricing.maxCompletionTokens,
    Math.floor(providerMaxTokens ?? pricing.maxCompletionTokens)
  ));
  const maxTokens = fixedCreditEstimate > normalizedReservedCredits
    ? 0
    : outputRate === 0
      ? maximum
      : Math.min(maximum, Math.max(0, Math.floor(outputCreditBudget / outputRate)));
  return { maxTokens, fixedCreditEstimate, outputCreditBudget };
}
