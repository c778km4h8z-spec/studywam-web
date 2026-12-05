import { AsyncLocalStorage } from "node:async_hooks";
import type { CloudflareEnv } from "../types.ts";

type GatewayEnv = Pick<CloudflareEnv, "AI" | "AI_GATEWAY_ENABLED" | "AI_GATEWAY_ID">;
const invocation = new AsyncLocalStorage<GatewayEnv>();

export function withAiGateway<T>(env: GatewayEnv, callback: () => T): T {
  return invocation.run(env, callback);
}

function discard(response: Response): void {
  // Cancellation must never hold up fallback, even with a broken transport.
  try { void response.body?.cancel().catch(() => {}); } catch { /* already locked */ }
}

/** Only the two DeepSeek chat transport exits call this function. */
export async function fetchDeepSeekChat(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const env = invocation.getStore();
  if (!env?.AI || !["1", "true"].includes(env.AI_GATEWAY_ENABLED ?? "")) {
    return fetchImpl(url, init);
  }
  const signal = init.signal;
  signal?.throwIfAborted();
  let reason = "exception";
  let status: number | undefined;
  let response: Response;
  let removeAbort = () => {};
  try {
    const pending = Promise.resolve().then(() => {
      signal?.throwIfAborted();
      return env.AI!.gateway(env.AI_GATEWAY_ID || "studywam").run({
        provider: "deepseek",
        endpoint: "chat/completions",
        headers: Object.fromEntries(new Headers(init.headers)),
        query: JSON.parse(init.body as string),
      }, { signal: signal ?? undefined, gateway: { skipCache: true, retries: { maxAttempts: 1 } } });
    });
    // Defend against bindings that ignore signal; clean up any late response.
    void pending.then(value => { if (signal?.aborted) discard(value); }, () => {});
    const aborted = new Promise<never>((_, reject) => {
      if (!signal) return;
      const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
      removeAbort = () => signal.removeEventListener("abort", onAbort);
      if (signal.aborted) onAbort();
    });
    response = await Promise.race([pending, aborted]);
    signal?.throwIfAborted();
    if (response.status < 500 && ![401, 403, 404].includes(response.status)) return response;
    status = response.status;
    reason = "status";
    discard(response);
  } catch {
    signal?.throwIfAborted();
  } finally {
    removeAbort();
  }
  signal?.throwIfAborted();
  console.warn(JSON.stringify({ event: "ai_gateway_fallback", reason, ...(status === undefined ? {} : { status }) }));
  return fetchImpl(url, init);
}
