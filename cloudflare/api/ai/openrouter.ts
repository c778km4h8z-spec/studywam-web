import type { CloudflareEnv } from "../types.ts";
export class OpenRouterError extends Error {
  readonly rateLimited: boolean;
  constructor(rateLimited = false) { super(rateLimited ? "openrouter_rate_limited" : "openrouter_failed"); this.rateLimited = rateLimited; }
}
export type ReviewModel = (system: string, input: string) => Promise<{ text: string; tokens: number }>;
/** Dedicated free-only non-streaming path. No paid fallback, learning routing, or student billing. */
export function createOpenRouterReviewModel(env: Pick<CloudflareEnv, "MEMORY_REVIEW_MODEL" | "OPENROUTER_API_KEY">, fetchImpl = fetch): ReviewModel {
  return async (system, input) => {
    if (!env.OPENROUTER_API_KEY || !/^[\w./-]+:free$/.test(env.MEMORY_REVIEW_MODEL || "")) throw new OpenRouterError();
    const response = await fetchImpl("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST", signal: AbortSignal.timeout(45000),
      headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: env.MEMORY_REVIEW_MODEL, stream: false, max_tokens: 3000,
        provider: { data_collection: "deny" }, response_format: { type: "json_object" },
        messages: [{ role: "system", content: system }, { role: "user", content: input }] }),
    });
    if (!response.ok) throw new OpenRouterError(response.status === 429);
    const body = await response.json() as { choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>; usage?: { total_tokens?: number } };
    const choice = body.choices?.[0];
    if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string") throw new OpenRouterError();
    return { text: choice.message.content, tokens: Number(body.usage?.total_tokens || 0) };
  };
}
