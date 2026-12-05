import type { SupabaseClient, User } from "@supabase/supabase-js";
import {
  HISTORY_SUMMARY_MAX_CHARS,
  HISTORY_SUMMARY_MAX_OUTPUT_TOKENS,
  HISTORY_SUMMARY_SYSTEM,
  parseHistorySummaryRequest,
} from "../../../shared/historySummary.ts";
import { DEEPSEEK_V41_FLASH_MODEL } from "../../../shared/deepseekModels.ts";
import { resolveProviderTokenPricing } from "../../../shared/providerTokenBilling.ts";
import { isAllFreeProductMode } from "../../../shared/productMode.ts";
import { localUnlimitedModeEnabled } from "../../../shared/runtimeFlags.ts";
import { usageServerCopy } from "../../../shared/copy/serverUsage.ts";
import {
  callDeepSeek,
  markTokenProviderStarted,
  releaseTokenUsage,
  reserveTokenUsage,
  settleTokenUsage,
  throwTokenOverBudget,
} from "../ai/deepseek-billing.js";
import { assertStudyModeFeature } from "../../../cloudflare/compat/_lib/feature-access.ts";
import { readProductMode } from "../../../cloudflare/compat/_lib/product-mode.ts";
import { featureErrorResponse, parseBody, reject, reply } from "../feature-http.ts";
import { createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import { methodNotAllowed } from "../responses.ts";
import type { CloudflareEnv } from "../types.ts";

export interface ContextSummaryOptions {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient, env: CloudflareEnv) => Promise<User>;
  getMode?: typeof readProductMode;
  assertFeature?: typeof assertStudyModeFeature;
  generate?: typeof callDeepSeek;
  billing?: { reserve: typeof reserveTokenUsage; started: typeof markTokenProviderStarted; settle: typeof settleTokenUsage; release: typeof releaseTokenUsage };
  now?: () => Date;
}

/** Older turns as one transcript for the summarizer; the earlier summary, if any, goes first. */
function summaryInput(previous: string, messages: { role: string; text: string; speaker?: string }[]) {
  return JSON.stringify({ earlierSummary: previous || null, messages: messages.map(message => ({ speaker: message.speaker || (message.role === "user" ? "student" : "teacher"), text: message.text })) });
}

/**
 * POST /api/context-summary: compresses the older part of a long solve / chat conversation with the cheap model
 * (thinking off, 800 output tokens) and bills it by its real tokens like any other answer (task B).
 */
export function createContextSummaryHandler(options: ContextSummaryOptions = {}) {
  const getClient = options.getClient || createWorkerSupabaseClient;
  const requireUser = options.requireUser || requireVerifiedUser;
  const getMode = options.getMode || readProductMode;
  const assertFeature = options.assertFeature || assertStudyModeFeature;
  const billing = options.billing || { reserve: reserveTokenUsage, started: markTokenProviderStarted, settle: settleTokenUsage, release: releaseTokenUsage };
  const now = options.now || (() => new Date());
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    if (request.method !== "POST") return methodNotAllowed(["POST"]);
    try {
      const client = getClient(env);
      const user = await requireUser(request, client, env);
      const input = parseHistorySummaryRequest(await parseBody(request));
      if (!input) reject(400, "invalid_request", usageServerCopy.contextSummaryBadRequest);
      const { mode, previous, messages } = input!;
      const unlimited = localUnlimitedModeEnabled(env as unknown as Record<string, unknown>);
      const productMode = await getMode(client);
      // A teammate chat is gated like chat (private chats are open to every plan, groups are checked per turn).
      if (!unlimited) await assertFeature(client, user.id, mode === "teammates" ? "chat" : mode, { productMode, now: now() });
      const billed = !unlimited && !isAllFreeProductMode(productMode);
      const providerMessages = [{ role: "user", content: summaryInput(previous, messages) }];
      const pricing = billed ? resolveProviderTokenPricing("deepseek", DEEPSEEK_V41_FLASH_MODEL, env as unknown as Record<string, unknown>) : null;
      const reservation = billed ? await billing.reserve(client, user.id, "default", productMode, {
        messages: providerMessages, system: HISTORY_SUMMARY_SYSTEM, imageCount: 0, maxTokens: HISTORY_SUMMARY_MAX_OUTPUT_TOKENS, pricing,
      }) : null;
      // Not enough balance left for even one output token: return the hold and stop, the same as a normal answer
      // (a maxTokens of 0 must never read as "no limit").
      if (reservation && reservation.maxTokens < 1) {
        await billing.release(client, user.id, reservation, "insufficient_balance").catch(() => null);
        reject(429, "quota_exhausted", usageServerCopy.notEnoughForInput);
      }
      let data;
      try {
        if (reservation) await billing.started(client, user.id, reservation);
        data = await (options.generate || callDeepSeek)(providerMessages, HISTORY_SUMMARY_SYSTEM, {
          apiKey: String(env.DEEPSEEK_API_KEY || ""), thinkingEnabled: false, retryOnEmpty: false,
          maxTokens: reservation?.maxTokens ? Math.min(reservation.maxTokens, HISTORY_SUMMARY_MAX_OUTPUT_TOKENS) : HISTORY_SUMMARY_MAX_OUTPUT_TOKENS,
          timeoutMs: 30_000,
        });
      } catch (error) {
        // No summary came back (cut off, empty or failed): the held credits are returned in full, the same rule as
        // a failed answer (2026-10-17 decision); the client keeps sending the full text this turn.
        if (reservation) await billing.release(client, user.id, reservation, (error as { reason?: string })?.reason || "provider_error").catch(() => null);
        throw error;
      }
      const summary = String(data.content?.[0]?.text || "").trim().slice(0, HISTORY_SUMMARY_MAX_CHARS);
      // An empty summary is "no result": the hold is returned in full and nothing is settled (2026-10-17 decision).
      if (!summary) {
        if (reservation) await billing.release(client, user.id, reservation, "empty_ai_response").catch(() => null);
        reject(502, "empty_ai_response", usageServerCopy.contextSummaryFailed);
      }
      let usage = null;
      if (reservation) {
        const settlement = await billing.settle(client, user.id, reservation, data.providerUsage, 0, { pricing });
        if (settlement.overBudget) throwTokenOverBudget(settlement);
        usage = settlement.usage;
      }
      return reply(200, { ok: true, summary, ...(usage ? { usage } : {}) });
    } catch (error) { return featureErrorResponse(error); }
  };
}

export const handleContextSummaryRequest = createContextSummaryHandler();
