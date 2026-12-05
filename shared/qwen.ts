// 仅用于恢复升级前已经持久化为 Qwen 的后台任务。
// 新任务不会读取这份配置，也不会因环境变量存在而切换 provider。
// API key 只从服务端环境变量读取，浏览器永远不会接触它。
//
// 注意：这里用的是国内千问AI平台（platform.qianwenai.com，OpenAI 兼容模式），
// 不是国际站 qwen.ai/apiplatform；两者 base_url 不同（没有 "-intl"），key 也不通用。
// 查找错题的输入永远可能带图，所以默认模型必须选支持视觉输入的模型，不能用纯文本模型。
export const QWEN_DEFAULT_MODEL = "qwen3.8-flash";
export const QWEN_DEFAULT_BASE_URL =
  "https://dashscope.aliyuncs.com/compatible-mode/v1";
// 查找错题需要让视觉模型留出内部核对空间，但同步 Function 不能把 131K 上限
// 直接交给一次请求，否则模型可能长时间思考到平台网关超时。这个预算覆盖思考
// 和可见 JSON，实际输出仍由 provider 的 finish_reason 决定。
export const QWEN_BATCH_CHECK_MAX_COMPLETION_TOKENS = 16_384;
export const QWEN_BATCH_CHECK_THINKING_BUDGET = 6_144;
// provider ceiling 仍保留给未来非批量场景；不是把 Infinity 发送给 API。
export const QWEN_MAX_COMPLETION_TOKENS = 131_072;

function nonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export interface QwenConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export function readQwenConfig(env: Record<string, unknown> = {}): QwenConfig {
  return {
    apiKey:
      nonEmptyString(env.QWEN_API_KEY) || nonEmptyString(env.DASHSCOPE_API_KEY),
    baseUrl:
      nonEmptyString(env.QWEN_API_BASE_URL) ||
      nonEmptyString(env.DASHSCOPE_API_BASE_URL) ||
      QWEN_DEFAULT_BASE_URL,
    model: nonEmptyString(env.QWEN_MODEL) || QWEN_DEFAULT_MODEL,
  };
}

export function qwenChatCompletionsEndpoint(baseUrl: unknown): string {
  const base = nonEmptyString(baseUrl).replace(/\/$/, "");
  if (!base) return `${QWEN_DEFAULT_BASE_URL}/chat/completions`;
  return base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
}
