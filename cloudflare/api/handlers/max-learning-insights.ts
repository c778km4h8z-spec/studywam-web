import { type MaxInsightAction } from "../../../shared/maxLearningInsights.ts";
import { callDeepSeek } from "../ai/deepseek-billing.js";
import { parseBody, reject, reply, validUuid, featureErrorResponse } from "../feature-http.ts";
import { readProductMode } from "../../../cloudflare/compat/_lib/product-mode.ts";
import { createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import { methodNotAllowed } from "../responses.ts";
import { runMaxInsight } from "../insights/runInsight.ts";

import { usageServerCopy } from "../../../shared/copy/serverUsage.ts";
import { localeFromHeaders } from "../../../shared/i18n.ts";
const ACTIONS = new Set<MaxInsightAction>([
  "weak_knowledge", "long_term_report", "batch_wrong_book", "review_plan",
]);

export interface MaxInsightsOptions {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient) => Promise<User>;
  getMode?: typeof readProductMode;
  generate?: typeof callDeepSeek;
  now?: () => Date;
}
export function createMaxLearningInsightsHandler(options: MaxInsightsOptions = {}) {
  const getClient = options.getClient || createWorkerSupabaseClient;
  const requireUser = options.requireUser || requireVerifiedUser;
  const getMode = options.getMode || readProductMode;
  const now = options.now || (() => new Date());
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    if (request.method !== "POST") return methodNotAllowed(["POST"]);
    try {
    const client = getClient(env);
    const user = await requireUser(request, client, env);
    const body = await parseBody(request) as Record<string, unknown>;
    const generate = options.generate || ((messages, system, config) => callDeepSeek(messages, system, { ...config, apiKey: env.DEEPSEEK_API_KEY }));
    const action = String(body.action || "") as MaxInsightAction;
    if (!ACTIONS.has(action) || !validUuid(body.operationId)) {
      reject(400, "invalid_request", usageServerCopy.insightBadRequest);
    }
    const operationId = String(body.operationId);

    // The whole insight (access, saved-result reuse, quota, model call, charge) is shared with the teacher's tools.
    const { result, reused } = await runMaxInsight({
      client, userId: user.id, action, body, operationId, generate, getMode, now,
      locale: localeFromHeaders(request.headers),
    });
    return reply(200, reused ? { ok: true, result, reused: true } : { ok: true, result });
    } catch (error) { return featureErrorResponse(error); }
  };
}

export const handleMaxLearningInsightsRequest = createMaxLearningInsightsHandler();
