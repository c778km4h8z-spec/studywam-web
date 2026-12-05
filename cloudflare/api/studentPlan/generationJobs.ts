import type { SupabaseClient } from "@supabase/supabase-js";
import { createCardJobHandlers } from "../../../cloudflare/compat/_lib/card-jobs.ts";
import { createPracticeJobHandlers } from "../../../cloudflare/compat/_lib/practice-jobs.ts";
import type { readProductMode } from "../../../cloudflare/compat/_lib/product-mode.ts";
import { callDeepSeek } from "../ai/deepseek-billing.js";
import { queueFetch, queueRuntimeEnv } from "../jobs/legacy-runtime.ts";
import type { CloudflareEnv } from "../types.ts";
import { LOCALE_HEADER, type Locale } from "../../../shared/i18n.ts";
import type { JobSubmit, JobSubmitResult } from "./generateTools.ts";

/**
 * Submits a card or practice job through the same handlers the HTTP routes use (docs/TEACHER_TOOLS_PLAN.md D-6).
 * The compat modules are not modified. Points are still charged inside those jobs when they finish.
 */

type JobApi = (event: { httpMethod: string; headers?: Record<string, string | undefined>; body?: string | null }) => Promise<{ statusCode?: number; body?: string }>;

async function invoke(api: JobApi, body: Record<string, unknown>, headers: Record<string, string>): Promise<JobSubmitResult> {
  const result = await api({ httpMethod: "POST", headers, body: JSON.stringify(body) });
  let parsed: unknown = {};
  try { parsed = JSON.parse(result.body || "{}"); } catch { parsed = {}; }
  const data = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  return { statusCode: result.statusCode ?? 500, data };
}

export function createGenerationJobSubmitters(input: {
  env: CloudflareEnv;
  client: SupabaseClient;
  user: { id: string };
  locale: Locale;
  getMode?: typeof readProductMode;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): { submitCard: JobSubmit; submitPractice: JobSubmit } {
  const { env, client, user, locale } = input;
  const fetchImpl = input.fetchImpl ?? queueFetch(env);
  const runtime = queueRuntimeEnv(env);
  const generate = (messages: unknown[], system: string, config: Record<string, unknown> = {}) =>
    callDeepSeek(messages as never, system, { ...config, apiKey: env.DEEPSEEK_API_KEY });
  const requireUser = async () => user;
  const shared = {
    getClient: () => client,
    requireUser,
    fetchImpl,
    env: runtime,
    generate,
    ...(input.getMode ? { getMode: input.getMode } : {}),
    ...(input.now ? { now: input.now } : {}),
  };
  const cardApi = createCardJobHandlers(shared).api as JobApi;
  const practiceApi = createPracticeJobHandlers(shared).api as JobApi;
  const headers = { [LOCALE_HEADER]: locale };
  return {
    submitCard: (body) => invoke(cardApi, body, headers),
    submitPractice: (body) => invoke(practiceApi, body, headers),
  };
}
