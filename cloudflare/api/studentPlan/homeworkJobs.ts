import type { SupabaseClient } from "@supabase/supabase-js";
import { createBatchCheckStatusHandler } from "../../compat/batch-check-status.js";
import { createBatchCheckSubmitHandler } from "../../compat/batch-check-submit.js";
import { QUEUE_RUNTIME_SECRET, queueFetch, queueRuntimeEnv } from "../jobs/legacy-runtime.ts";
import type { CloudflareEnv } from "../types.ts";
import { LOCALE_HEADER, type Locale } from "../../../shared/i18n.ts";
import { resolveProviderTokenPricing } from "../../../shared/providerTokenBilling.ts";
import { localUnlimitedModeEnabled } from "../../../shared/runtimeFlags.ts";
import type { HomeworkJobResponse, HomeworkJobs } from "./homeworkTool.ts";

/**
 * Submits and reads a batch check job for the teacher's homework check (docs/HOME_TEACHER_PLAN.md H4) through the same handlers the
 * HTTP routes use (cloudflare/api/handlers/async-jobs.ts handleBatchCheckSubmit / handleBatchCheckStatus), wired the same way. The compat
 * modules are not modified (docs/TEACHER_TOOLS_PLAN.md D-6): the one thing added is the job id.
 *
 * The submit handler lets the database pick the job id. The teacher needs an id it can compute (learner + photos + day) so that asking
 * again finds the same job instead of making and charging a second one. `withJobId` hands the handler a client whose insert into
 * `batch_check_jobs` carries that id. If the id is already taken, the insert fails, the handler releases its reservation as it does
 * for any failed submit, and nothing is charged for the attempt.
 */

type Handler = (event: { httpMethod: string; headers?: Record<string, string | undefined>; body?: string | null;
  queryStringParameters?: Record<string, string> }) => Promise<{ statusCode?: number; body?: string }>;

const submitHandlerFactory = createBatchCheckSubmitHandler as unknown as (options: Record<string, unknown>) => Handler;
const statusHandlerFactory = createBatchCheckStatusHandler as unknown as (options: Record<string, unknown>) => Handler;

const JOB_TABLE = "batch_check_jobs";

const callable = (target: object, value: unknown) => (typeof value === "function" ? value.bind(target) : value);

/** A client whose `batch_check_jobs` inserts carry `id`. Everything else is the original client. */
export function withJobId(client: SupabaseClient, id: string): SupabaseClient {
  return new Proxy(client, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property !== "from" || typeof value !== "function") return callable(target, value);
      return (table: string) => {
        const builder = value.call(target, table) as { insert: (...args: unknown[]) => unknown };
        if (table !== JOB_TABLE) return builder;
        return new Proxy(builder, {
          get(query, key) {
            if (key !== "insert") return callable(query, Reflect.get(query, key, query));
            return (row: unknown, ...rest: unknown[]) =>
              query.insert(row && typeof row === "object" && !Array.isArray(row) ? { ...(row as Record<string, unknown>), id } : row, ...rest);
          },
        });
      };
    },
  });
}

async function respond(handler: Handler, event: Parameters<Handler>[0]): Promise<HomeworkJobResponse> {
  const result = await handler(event);
  let parsed: unknown = {};
  try { parsed = JSON.parse(result.body || "{}"); } catch { parsed = {}; }
  const data = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  return { statusCode: result.statusCode ?? 500, data };
}

export function createHomeworkJobs(input: {
  env: CloudflareEnv;
  client: SupabaseClient;
  user: { id: string };
  locale: Locale;
  fetchImpl?: typeof fetch;
}): HomeworkJobs {
  const { env, client, user, locale } = input;
  const fetchImpl = input.fetchImpl ?? queueFetch(env);
  const runtime = queueRuntimeEnv(env);
  const headers = { [LOCALE_HEADER]: locale };
  const requireUser = async () => user;
  const pricingEnv = env as unknown as Record<string, string | undefined>;
  const statusHandler = statusHandlerFactory({
    getClient: () => client, requireUser, fetchImpl, deploymentEnv: runtime, workerSecret: QUEUE_RUNTIME_SECRET,
  });
  return {
    status: (jobId) => respond(statusHandler, { httpMethod: "GET", headers, queryStringParameters: { jobId } }),
    submit: (body, jobId) => respond(submitHandlerFactory({
      getClient: () => withJobId(client, jobId),
      requireUser,
      unlimitedMode: localUnlimitedModeEnabled(env as unknown as Record<string, unknown>),
      fetchImpl,
      workerUrl: "https://cloudflare-queue.invalid/batch-check-worker-background",
      workerSecret: QUEUE_RUNTIME_SECRET,
      deploymentEnv: runtime,
      deepseekApiKey: env.DEEPSEEK_API_KEY,
      tokenPricingForModel: (model: string) => resolveProviderTokenPricing("deepseek", model, pricingEnv),
    }), { httpMethod: "POST", headers, body: JSON.stringify(body) }),
  };
}
