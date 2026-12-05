// 学习回合的答案处理器以 cloudflare/api/ai/study-answer.js 为正本
// （AGENTS.md「模块边界」D1、docs/HARNESS_PLAN.md 第 4 批）。
// 这里只保留旧 event / return-object 入口的默认值：Supabase 管理端客户端、旧登录校验、
// process.env 配置。线上 Worker 直接注入原生处理器，不经过这些默认值。
import { createAskClaudeHandler as createNativeAnswer } from "../api/ai/study-answer.js";
import { getSupabaseAdminClient, requireAuthenticatedUser } from "./_lib/supabase.js";

export {
  UsageHttpError,
  callDeepSeek,
  streamDeepSeek,
  callQwen,
  extractAssistantText,
  createDeepSeekRequest,
  createQwenRequest,
} from "./_lib/deepseek-billing.js";

export { countImagesInLatestUserMessage } from "./_lib/study-request.js";

export {
  DEEPSEEK_TIME_BUDGET_MS,
  MIN_BUDGET_MS_FOR_RETRY,
  PROVIDER_SETTLEMENT_HEADROOM_MS,
} from "../api/ai/study-answer.js";

export function createAskClaudeHandler({
  getClient = getSupabaseAdminClient,
  requireUser = requireAuthenticatedUser,
  env = process.env,
  ...options
} = {}) {
  return createNativeAnswer({ ...options, getClient, requireUser, env });
}
