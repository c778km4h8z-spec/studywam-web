import { DEEPSEEK_V41_FLASH_MODEL } from "../../../shared/deepseekModels.ts";
import { parseSideChatRequest, SIDE_ANSWER_CHARS, SIDE_OUTPUT_TOKENS, SIDE_SYSTEM, sideProviderMessages } from "../../../shared/sideChat.ts";
import { resolveProviderTokenPricing } from "../../../shared/providerTokenBilling.ts";
import { isAllFreeProductMode } from "../../../shared/productMode.ts";
import { localUnlimitedModeEnabled } from "../../../shared/runtimeFlags.ts";
import { usageServerCopy } from "../../../shared/copy/serverUsage.ts";
import { sideChatServerCopy as copy } from "../../../shared/copy/serverSideChat.ts";
import { streamDeepSeek, markTokenProviderStarted, releaseTokenUsage, reserveTokenUsage, settleTokenUsage, throwTokenOverBudget } from "../ai/deepseek-billing.js";
import { assertStudyModeFeature } from "../../compat/_lib/feature-access.ts";
import { readProductMode } from "../../compat/_lib/product-mode.ts";
import { featureErrorResponse, parseBody, reject } from "../feature-http.ts";
import { createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import { requestLocale } from "../localize.ts";
import { translateServerText } from "../../../shared/i18n.ts";
import { methodNotAllowed } from "../responses.ts";
import type { CloudflareEnv } from "../types.ts";
import type { ContextSummaryOptions } from "./context-summary.ts";

export interface SideChatOptions extends Omit<ContextSummaryOptions, "generate"> { stream?: typeof streamDeepSeek }
/** Stateless by design: never reads or writes conversations, memory, tools, scores, or plans. */
export function createSideChatHandler(options: SideChatOptions = {}) {
  const billing = options.billing || { reserve: reserveTokenUsage, started: markTokenProviderStarted, settle: settleTokenUsage, release: releaseTokenUsage };
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    if (request.method !== "POST") return methodNotAllowed(["POST"]);
    try {
      const client = (options.getClient || createWorkerSupabaseClient)(env);
      const user = await (options.requireUser || requireVerifiedUser)(request, client, env);
      const input = parseSideChatRequest(await parseBody(request));
      if (!input) reject(400, "invalid_request", copy.invalid);
      const unlimited = localUnlimitedModeEnabled(env as unknown as Record<string, unknown>);
      const productMode = await (options.getMode || readProductMode)(client);
      // Side chat is teacher private chat, with the same entitlement and default model billing.
      if (!unlimited) await (options.assertFeature || assertStudyModeFeature)(client, user.id, "chat", { productMode, now: (options.now || (() => new Date()))() });
      const billed = !unlimited && !isAllFreeProductMode(productMode);
      const messages = sideProviderMessages(input!);
      const pricing = billed ? resolveProviderTokenPricing("deepseek", DEEPSEEK_V41_FLASH_MODEL, env as unknown as Record<string, unknown>) : null;
      const reservation = billed ? await billing.reserve(client, user.id, "default", productMode, { messages, system: SIDE_SYSTEM, imageCount: 0, maxTokens: SIDE_OUTPUT_TOKENS, pricing }) : null;
      if (reservation && reservation.maxTokens < 1) {
        await billing.release(client, user.id, reservation, "insufficient_balance").catch(() => null);
        reject(429, "quota_exhausted", usageServerCopy.notEnoughForInput);
      }
      // Return response headers before generation: cancelling the response body can abort the provider,
      // even on runtimes which do not propagate a disconnected client into Request.signal.
      const controller = new AbortController();
      const abort = () => controller.abort();
      request.signal.addEventListener("abort", abort, { once: true });
      if (request.signal.aborted) abort();
      const body = new ReadableStream<Uint8Array>({
        async start(sink) {
          let cancelled = false;
          const signal = controller.signal;
          try {
            signal.throwIfAborted();
            if (reservation) await billing.started(client, user.id, reservation);
            signal.throwIfAborted();
            let answer = "";
            let usage: unknown = null;
            let finished = false;
            const streamOptions = {
              apiKey: String(env.DEEPSEEK_API_KEY || ""), thinkingEnabled: false, tools: null,
              maxTokens: Math.min(reservation?.maxTokens ?? SIDE_OUTPUT_TOKENS, SIDE_OUTPUT_TOKENS), timeoutMs: 45_000, signal,
            };
            for await (const delta of (options.stream || streamDeepSeek)(messages, SIDE_SYSTEM, streamOptions)) {
              signal.throwIfAborted();
              if (delta.toolCalls?.length || (delta.finishReason && delta.finishReason !== "stop")) reject(502, "side_chat_incomplete", copy.failed);
              if (delta.text) answer += delta.text;
              if (answer.length > SIDE_ANSWER_CHARS) reject(502, "side_chat_incomplete", copy.failed);
              if (delta.usage) usage = delta.usage;
              if (delta.finishReason === "stop") finished = true;
            }
            signal.throwIfAborted();
            if (!finished || !answer.trim()) reject(502, "side_chat_incomplete", copy.failed);
            let settledUsage = null;
            if (reservation) {
              const settlement = await billing.settle(client, user.id, reservation, usage, 0, { pricing });
              cancelled = true; // A settled hold must never be released a second time.
              if (settlement.overBudget) throwTokenOverBudget(settlement);
              settledUsage = settlement.usage;
            }
            signal.throwIfAborted();
            sink.enqueue(new TextEncoder().encode(JSON.stringify({ ok: true, answer: answer.trim(), ...(settledUsage ? { usage: settledUsage } : {}) })));
          } catch (error) {
            if (reservation && !cancelled) await billing.release(client, user.id, reservation, signal.aborted ? "side_chat_cancelled" : "side_chat_failed").catch(() => null);
            if (!signal.aborted) {
              const response = featureErrorResponse(error);
              const failure = await response.json() as { error: string; reason: string };
              sink.enqueue(new TextEncoder().encode(JSON.stringify({ ok: false, status: response.status, ...failure, error: translateServerText(failure.error, requestLocale(request)) })));
            }
          } finally {
            request.signal.removeEventListener("abort", abort);
            try { sink.close(); } catch { /* The consumer already cancelled. */ }
          }
        },
        cancel() { controller.abort(); },
      });
      // Keep the cancellable body out of localizeResponse’s whole-JSON buffering; errors above are localized here.
      return new Response(body, { headers: { "Content-Type": "application/vnd.studywam.side-chat+json; charset=utf-8", "Cache-Control": "no-store" } });
    } catch (error) { return featureErrorResponse(error); }
  };
}
export const handleSideChatRequest = createSideChatHandler();
