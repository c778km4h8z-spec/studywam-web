import {
  fetchWithAuthRetry,
  type AuthSessionGetter,
} from "../auth/sessionRequest.ts";
import { communityCopy } from "../copy/community.ts";
export type RequestOptions = {
  accessToken: string;
  getSession?: AuthSessionGetter;
  signal?: AbortSignal;
  /** Fallback timeout; defaults to 25 s. Raise it only for calls whose server work is known to take longer. */
  timeoutMs?: number;
};
export async function featureRequest(
  endpoint:
    | "community"
    | "card-generation"
    | "practice-generation"
    | "account-status"
    | "memory-review"
    | "memory"
    | "max-gift"
    | "app-settings",
  payload: Record<string, unknown>,
  options: RequestOptions,
) {
  const { timeoutMs, ...fetchOptions } = options;
  const timeout = AbortSignal.timeout(timeoutMs ?? 25_000);
  let response;
  try {
    response = await fetchWithAuthRetry(`/api/${endpoint}`, {
      ...fetchOptions,
      // 调用方自带 signal（比如组件卸载时取消）只管主动中止；
      // 这里始终叠加一个兜底超时，避免请求卡住导致轮询/提交状态永远转不出来。
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (cause) {
    // 组件卸载主动中止时保留原异常；其余 fetch/超时错误统一给出可行动的中文提示。
    if (options.signal?.aborted) throw cause;
    throw Object.assign(
      new Error(communityCopy.networkRecovering),
      { reason: "network_error", cause },
    );
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(communityCopy.badResponse);
  }
  if (!response.ok)
    throw Object.assign(new Error(data.error || communityCopy.requestFailed), {
      reason: data.reason,
      status: response.status,
    });
  return data;
}
