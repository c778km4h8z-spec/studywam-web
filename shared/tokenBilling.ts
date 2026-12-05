// DeepSeek 的 token -> StudyWAM credit 转换规则。
// 这里的 rate 是产品内部的 credit 换算，不是供应商账单价格；上线收费前可通过
// Netlify 环境变量调整，不需要再次改数据库结构。
import { TOKENS_PER_CREDIT } from "./tokenCreditConstants.ts";

export interface DeepSeekTokenRates {
  inputPerToken: number;
  outputPerToken: number;
  reasoningPerToken: number;
  imagePerToken: number;
}

export interface DeepSeekTokenUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  imageTokens: number;
  providerUsageAvailable: boolean;
  imageTokensReported: boolean;
  promptTokens: number;
  completionTokens: number;
}

export interface DeepSeekReservationEstimate {
  reservedCredits: number;
  inputTokenEstimate: number;
  imageTokenEstimate: number;
  outputTokenEstimate: number;
}

export interface DeepSeekAffordableOutputBudget {
  maxTokens: number;
  fixedCreditEstimate: number;
  outputCreditBudget: number;
}

// DeepSeek Chat Completions 当前公开的模型上限是 384K；这是去掉应用侧短截断
// 的 provider ceiling，不是把 JavaScript 的 Infinity 直接塞进 JSON 请求。
export const DEEPSEEK_MAX_OUTPUT_TOKENS = 384_000;

// 学习回合实际使用的输出上限（任务 B，2026-10-18）：384K 会让每次预扣约 16 额度，余额不多的账号明明够用却
// 先被拒（429）。按模式取一个够用的值；思考内容也算在里面，数学推理很少超过这个数。识题、队友另有更小的上限。
export const STUDY_MODE_MAX_OUTPUT_TOKENS: Readonly<Record<string, number>> = Object.freeze({
  solve: 64_000,
  explain: 64_000,
  chat: 48_000,
});

export function studyModeMaxOutputTokens(mode: unknown): number {
  return Object.hasOwn(STUDY_MODE_MAX_OUTPUT_TOKENS, String(mode)) ? STUDY_MODE_MAX_OUTPUT_TOKENS[String(mode)] : DEEPSEEK_MAX_OUTPUT_TOKENS;
}
export const DEEPSEEK_IMAGE_TOKEN_RESERVE_PER_IMAGE = 4096;

// 1 credit 约等于一段完整 24K token 请求的内部计费单位。实际套餐额度仍然
// 使用原来的 quota_limit；这组默认值只是让常规请求大致保持在 1 个 credit 左右。
export const DEFAULT_DEEPSEEK_TOKEN_RATES: DeepSeekTokenRates = Object.freeze({
  inputPerToken: 1 / TOKENS_PER_CREDIT,
  outputPerToken: 1 / TOKENS_PER_CREDIT,
  reasoningPerToken: 1 / TOKENS_PER_CREDIT,
  imagePerToken: 1 / TOKENS_PER_CREDIT,
});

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

function numericRate(value: unknown, fallback: number): number {
  if (typeof value === "string" && !value.trim()) return fallback;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function envValue(env: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(env, key) ? env[key] : undefined;
}

function rateFromEnv(
  env: Record<string, unknown>,
  key: string,
  fallbackPerToken: number
): number {
  // 环境变量使用“每 1000 token 多少 credit”，人读起来比小数 token 单价直观。
  return numericRate(envValue(env, key), fallbackPerToken * 1000) / 1000;
}

export function readDeepSeekTokenRates(
  env: Record<string, unknown> = {}
): DeepSeekTokenRates {
  return {
    inputPerToken: rateFromEnv(env, "DEEPSEEK_INPUT_CREDITS_PER_1K", DEFAULT_DEEPSEEK_TOKEN_RATES.inputPerToken),
    outputPerToken: rateFromEnv(env, "DEEPSEEK_OUTPUT_CREDITS_PER_1K", DEFAULT_DEEPSEEK_TOKEN_RATES.outputPerToken),
    reasoningPerToken: rateFromEnv(
      env,
      "DEEPSEEK_REASONING_CREDITS_PER_1K",
      DEFAULT_DEEPSEEK_TOKEN_RATES.reasoningPerToken
    ),
    imagePerToken: rateFromEnv(env, "DEEPSEEK_IMAGE_CREDITS_PER_1K", DEFAULT_DEEPSEEK_TOKEN_RATES.imagePerToken),
  };
}

function nestedRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function normalizeDeepSeekUsage(
  rawUsage: unknown,
  { imageCount = 0 } = {}
): DeepSeekTokenUsage {
  const usage = nestedRecord(rawUsage);
  const completionDetails = nestedRecord(usage.completion_tokens_details);
  const promptDetails = nestedRecord(usage.prompt_tokens_details);

  const promptTokens = firstInteger(usage.prompt_tokens, usage.input_tokens) ?? 0;
  const completionTokens = firstInteger(usage.completion_tokens, usage.output_tokens) ?? 0;
  const reasoningTokens = Math.min(
    completionTokens,
    firstInteger(
      completionDetails.reasoning_tokens,
      usage.reasoning_tokens,
      usage.reasoningTokens
    ) ?? 0
  );
  const reportedImageTokens = firstInteger(
    usage.image_tokens,
    usage.imageTokens,
    promptDetails.image_tokens,
    promptDetails.image_input_tokens,
    promptDetails.imageTokens
  );
  const imageTokens = imageCount > 0 ? reportedImageTokens ?? 0 : 0;

  return {
    // DeepSeek 的 prompt_tokens 包含输入侧 token；当服务商明确给出图片 token
    // 时把它拆出来，避免 image rate 和 input rate 重复计算。
    inputTokens: Math.max(0, promptTokens - imageTokens),
    // completion_tokens 包含 reasoning_tokens；只把可见答案部分计入 output。
    outputTokens: Math.max(0, completionTokens - reasoningTokens),
    reasoningTokens,
    imageTokens,
    providerUsageAvailable:
      firstInteger(usage.prompt_tokens, usage.input_tokens, usage.completion_tokens, usage.output_tokens) !== null,
    imageTokensReported: reportedImageTokens !== null,
    promptTokens,
    completionTokens,
  };
}

export function mergeDeepSeekProviderUsage(
  first: unknown,
  second: unknown
): Record<string, unknown> | null {
  const left = nestedRecord(first);
  const right = nestedRecord(second);
  if (!Object.keys(left).length && !Object.keys(right).length) return null;

  const merged: Record<string, unknown> = { ...left, ...right };
  for (const key of ["prompt_tokens", "input_tokens", "completion_tokens", "output_tokens", "image_tokens"]) {
    const leftValue = nonNegativeInteger(left[key]);
    const rightValue = nonNegativeInteger(right[key]);
    if (leftValue !== null || rightValue !== null) {
      merged[key] = (leftValue ?? 0) + (rightValue ?? 0);
    }
  }

  const leftCompletionDetails = nestedRecord(left.completion_tokens_details);
  const rightCompletionDetails = nestedRecord(right.completion_tokens_details);
  const reasoningLeft = nonNegativeInteger(leftCompletionDetails.reasoning_tokens);
  const reasoningRight = nonNegativeInteger(rightCompletionDetails.reasoning_tokens);
  if (reasoningLeft !== null || reasoningRight !== null) {
    merged.completion_tokens_details = {
      ...leftCompletionDetails,
      ...rightCompletionDetails,
      reasoning_tokens: (reasoningLeft ?? 0) + (reasoningRight ?? 0),
    };
  }

  const leftPromptDetails = nestedRecord(left.prompt_tokens_details);
  const rightPromptDetails = nestedRecord(right.prompt_tokens_details);
  const imageLeft = firstInteger(
    left.image_tokens,
    leftPromptDetails.image_tokens,
    leftPromptDetails.image_input_tokens
  );
  const imageRight = firstInteger(
    right.image_tokens,
    rightPromptDetails.image_tokens,
    rightPromptDetails.image_input_tokens
  );
  if (imageLeft !== null || imageRight !== null) {
    merged.image_tokens = (imageLeft ?? 0) + (imageRight ?? 0);
  }
  return merged;
}

export function calculateDeepSeekCredits(
  usage: DeepSeekTokenUsage,
  rates: DeepSeekTokenRates = DEFAULT_DEEPSEEK_TOKEN_RATES,
): number {
  const rawCredits =
    usage.inputTokens * rates.inputPerToken +
    usage.outputTokens * rates.outputPerToken +
    usage.reasoningTokens * rates.reasoningPerToken +
    usage.imageTokens * rates.imagePerToken;
  const credits = rawCredits;
  if (!Number.isFinite(credits) || credits < 0) {
    throw new Error("DeepSeek token credit calculation is invalid");
  }
  return Math.max(0, Math.ceil(credits));
}

function textLengthFromContent(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce((length, block) => {
    const record = nestedRecord(block);
    return length + (typeof record.text === "string" ? record.text.length : 0);
  }, 0);
}

export function estimateDeepSeekReservation({
  messages,
  system,
  imageCount,
  maxTokens = DEEPSEEK_MAX_OUTPUT_TOKENS,
  rates = DEFAULT_DEEPSEEK_TOKEN_RATES,
  imageTokenReservePerImage = DEEPSEEK_IMAGE_TOKEN_RESERVE_PER_IMAGE,
}: {
  messages: readonly { content?: unknown }[];
  system: string;
  imageCount: number;
  maxTokens?: number;
  rates?: DeepSeekTokenRates;
  imageTokenReservePerImage?: number;
}): DeepSeekReservationEstimate {
  // 文字按字符数做保守上界估算，不把 base64 字符串算进去；图片单独预留，避免
  // 把图片压缩后的传输字节数误当成模型 token 数。
  const textCharacters = system.length + messages.reduce(
    (length, message) => length + textLengthFromContent(message.content),
    0
  );
  // 这是预扣上界而不是价格估算：对文字宁可高估，避免真实 token 结算时超过
  // reservation。图片 token 单独预留，base64 本身不会进入模型上下文。
  const inputTokenEstimate = Math.max(1, textCharacters);
  const imageTokenEstimate = Math.max(0, Math.floor(imageCount)) * imageTokenReservePerImage;
  const outputTokenEstimate = Math.max(1, Math.min(DEEPSEEK_MAX_OUTPUT_TOKENS, Math.floor(maxTokens)));
  // max_tokens 是 reasoning + 可见答案的总预算，因此不能把 output rate 和
  // reasoning rate 同时乘满；取两者较高值才是安全上界。
  const outputReserveRate = Math.max(rates.outputPerToken, rates.reasoningPerToken);
  const rawCredits =
    inputTokenEstimate * rates.inputPerToken +
    imageTokenEstimate * Math.max(rates.inputPerToken, rates.imagePerToken) +
    outputTokenEstimate * outputReserveRate;
  const reservedCredits = rawCredits;
  if (!Number.isFinite(reservedCredits) || reservedCredits < 0) {
    throw new Error("DeepSeek reservation calculation is invalid");
  }

  return {
    reservedCredits: Math.max(1, Math.ceil(reservedCredits)),
    inputTokenEstimate,
    imageTokenEstimate,
    outputTokenEstimate,
  };
}

// 收费模式下，数据库可能只预扣到用户当前真正可用的 credit。这里把这笔
// 已预扣额度换算回本轮可承受的输出 token 上限；全免费模式不会走到这里。
export function affordableDeepSeekOutputBudget({
  reservedCredits,
  inputTokenEstimate,
  imageTokenEstimate,
  rates = DEFAULT_DEEPSEEK_TOKEN_RATES,
  providerMaxTokens = DEEPSEEK_MAX_OUTPUT_TOKENS,
}: {
  reservedCredits: number;
  inputTokenEstimate: number;
  imageTokenEstimate: number;
  rates?: DeepSeekTokenRates;
  providerMaxTokens?: number;
}): DeepSeekAffordableOutputBudget {
  const normalizedReservedCredits = Math.max(0, Math.floor(reservedCredits));
  const fixedCreditEstimate = (
    Math.max(0, Math.floor(inputTokenEstimate)) * rates.inputPerToken +
    Math.max(0, Math.floor(imageTokenEstimate)) * Math.max(rates.inputPerToken, rates.imagePerToken)
  );
  const outputCreditBudget = Math.max(0, normalizedReservedCredits - fixedCreditEstimate);
  const outputRate = Math.max(rates.outputPerToken, rates.reasoningPerToken);
  const normalizedProviderMax = Math.max(0, Math.min(
    DEEPSEEK_MAX_OUTPUT_TOKENS,
    Math.floor(providerMaxTokens)
  ));
  const fixedCostsFit = fixedCreditEstimate <= normalizedReservedCredits;
  const maxTokens = !fixedCostsFit
    ? 0
    : outputRate === 0
      ? normalizedProviderMax
      : Math.min(normalizedProviderMax, Math.max(0, Math.floor(outputCreditBudget / outputRate)));

  return {
    maxTokens,
    fixedCreditEstimate,
    outputCreditBudget,
  };
}
