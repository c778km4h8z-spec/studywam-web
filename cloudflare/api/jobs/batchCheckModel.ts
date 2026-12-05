import {
  BATCH_CHECK_REASONING_EFFORT,
  BATCH_CHECK_RETRY_ON_EMPTY,
} from "../../../shared/batchCheckConfig.ts";
import {
  JevBatchCheckError,
  batchCheckPageImages,
  jevBatchCheckEnabled,
  jevCorrectThreshold,
  runJevBatchCheck,
  type JevBatchCheckEnv,
} from "../ai/jevBatchCheck.ts";

export type BatchCheckDeepSeekInvoker<T = unknown> = (
  messages: unknown[],
  system: string,
  options: Record<string, unknown>,
) => Promise<T>;

export type BatchCheckFirstPassEnv = JevBatchCheckEnv & {
  DEEPSEEK_API_KEY?: string;
};

/** Apply the batch-check provider policy at the Cloudflare consumer boundary. */
export function invokeBatchCheckDeepSeek<T>(
  invoke: BatchCheckDeepSeekInvoker<T>,
  messages: unknown[],
  system: string,
  options: Record<string, unknown>,
  apiKey: string | undefined,
): Promise<T> {
  return invoke(messages, system, {
    ...options,
    apiKey,
    reasoningEffort: BATCH_CHECK_REASONING_EFFORT,
    retryOnEmpty: BATCH_CHECK_RETRY_ON_EMPTY,
  });
}

// Jev is optional. Off, missing key, text-only, or any Jev failure keeps the deepseek call.
export async function invokeBatchCheckFirstPass<T>(
  invoke: BatchCheckDeepSeekInvoker<T>,
  messages: unknown[],
  system: string,
  options: Record<string, unknown>,
  env: BatchCheckFirstPassEnv,
): Promise<T> {
  const model = String(options.model || "");
  const images = batchCheckPageImages(messages);
  if (!model.startsWith("qwen") && images.length > 0 && jevBatchCheckEnabled(env)) {
    try {
      const locale = options.replyLocale === "en" ? "en" : "zh";
      const timeoutMs = typeof options.timeoutMs === "number" ? options.timeoutMs : undefined;
      const fetchImpl = typeof options.fetchImpl === "function" ? options.fetchImpl as typeof fetch : undefined;
      return await runJevBatchCheck({
        images,
        apiKey: String(env.TYPESAFE_API_KEY || "").trim(),
        fetchImpl,
        correctThreshold: jevCorrectThreshold(env),
        timeoutMs,
        locale,
      }) as T;
    } catch (error) {
      const reason = error instanceof JevBatchCheckError ? error.code : "jev_failed";
      console.warn(JSON.stringify({ event: "jev_batch_check_fallback", reason }));
    }
  }
  return invokeBatchCheckDeepSeek(invoke, messages, system, options, env.DEEPSEEK_API_KEY);
}
