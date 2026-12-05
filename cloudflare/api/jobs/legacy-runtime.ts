import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CloudflareApiError,
  createWorkerSupabaseClient,
  requireAuthenticatedUser,
  requireVerifiedUser,
} from "../supabase.ts";
import type { RoomAiNotificationSource } from "../multiplayer/roomAiNotification.ts";
import type { AsyncJobMessage, CloudflareEnv } from "../types.ts";

import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";
import { jobsServerCopy } from "../../../shared/copy/serverJobs.ts";
type LegacyEvent = {
  httpMethod: string;
  body: string | null;
  headers: Record<string, string>;
  queryStringParameters: Record<string, string>;
  rawQuery: string;
  rawUrl: string;
};

type LegacyResponse = {
  statusCode?: number;
  headers?: Record<string, string>;
  body?: string | ReadableStream<Uint8Array>;
};

export const QUEUE_RUNTIME_SECRET = "cloudflare-queue-runtime";

export async function legacyEventFromRequest(request: Request, suppliedBody?: string): Promise<LegacyEvent> {
  const url = new URL(request.url);
  return {
    httpMethod: request.method,
    body: ["GET", "HEAD"].includes(request.method) ? null : suppliedBody ?? await request.text(),
    headers: Object.fromEntries(request.headers),
    queryStringParameters: Object.fromEntries(url.searchParams),
    rawQuery: url.search.slice(1),
    rawUrl: url.toString(),
  };
}

export function responseFromLegacy(result: LegacyResponse): Response {
  return new Response(result.body || "", {
    status: result.statusCode || 500,
    headers: result.headers,
  });
}

export function workerClient(env: CloudflareEnv): SupabaseClient {
  try {
    return createWorkerSupabaseClient(env);
  } catch (error) {
    if (error instanceof CloudflareApiError) {
      Object.assign(error, { statusCode: error.status });
    }
    throw error;
  }
}

export function workerUser(request: Request, env?: CloudflareEnv) {
  return async (_event: unknown, client: SupabaseClient) => {
    try {
      return await (env ? requireVerifiedUser(request, client, env) : requireAuthenticatedUser(request, client));
    } catch (error) {
      // Legacy Netlify factories look for statusCode; preserve the native
      // Cloudflare error status when an adapter reuses those factories.
      if (error instanceof CloudflareApiError)
        Object.assign(error, { statusCode: error.status });
      throw error;
    }
  };
}

export function workerAdmin(request: Request) {
  return async (_event: unknown, client: SupabaseClient) => {
    try {
      const user = await requireAuthenticatedUser(request, client);
      const { data, error } = await client
        .from("admin_users")
        .select("user_id")
        .eq("user_id", user.id)
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        const denied = new CloudflareApiError(
          403,
          accountServerCopy.notAdmin,
          "admin_required",
        );
        Object.assign(denied, { statusCode: denied.status });
        throw denied;
      }
      return user;
    } catch (error) {
      if (error instanceof CloudflareApiError)
        Object.assign(error, { statusCode: error.status });
      throw error;
    }
  };
}

function messageForWorkerUrl(url: string, body: Record<string, unknown>): AsyncJobMessage {
  if (url.includes("study-reply-worker-background")) {
    return { family: "study_reply", jobId: String(body.jobId || "") };
  }
  if (url.includes("batch-check-worker-background")) {
    return { family: "batch_check", jobId: String(body.jobId || "") };
  }
  if (url.includes("practice-generation-worker-background")) {
    return {
      family: "practice_generation",
      ...(body.replacementId
        ? { replacementId: String(body.replacementId) }
        : { jobId: String(body.jobId || "") }),
    };
  }
  if (url.includes("card-generation-worker-background")) {
    return {
      family: "card_generation",
      ...(body.replacementId
        ? { replacementId: String(body.replacementId) }
        : { jobId: String(body.jobId || "") }),
    };
  }
  throw new Error("unsupported_queue_target");
}

/** `studyReplyDelaySeconds`: a reply task's message goes out delayed by at least this much (a server-side caller that
 * runs the task itself sends it only as the backup). */
export function queueFetch(env: CloudflareEnv, options: { studyReplyDelaySeconds?: number; roomNotification?: RoomAiNotificationSource } = {}): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!env.STUDY_JOBS) throw new Error("queue_binding_missing");
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
    const message = messageForWorkerUrl(url, body);
    if (message.family === "study_reply" && options.roomNotification) {
      const target = typeof options.roomNotification === "function" ? options.roomNotification(message.jobId) : options.roomNotification;
      if (target) message.roomNotification = target;
    }
    const delayedStudyBackup = message.family === "study_reply"
      && new Headers(init?.headers).get("x-study-queue-delay-seconds") === "4";
    const delaySeconds = message.family === "study_reply" ? Math.max(delayedStudyBackup ? 4 : 0, options.studyReplyDelaySeconds || 0) : 0;
    await env.STUDY_JOBS.send(message, delaySeconds ? { delaySeconds } : undefined);
    return new Response(JSON.stringify({ queued: true }), {
      status: 202,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }) as typeof fetch;
}

export function queueRuntimeEnv(env: CloudflareEnv): Record<string, string | undefined> {
  return {
    CONTEXT: "production",
    URL: "https://cloudflare-queue.invalid",
    DEPLOY_URL: "https://cloudflare-queue.invalid",
    DEPLOY_PRIME_URL: "https://cloudflare-queue.invalid",
    STUDY_WORKER_SECRET: QUEUE_RUNTIME_SECRET,
    BATCH_CHECK_WORKER_SECRET: QUEUE_RUNTIME_SECRET,
    DEEPSEEK_API_KEY: env.DEEPSEEK_API_KEY,
    STUDY_TIMING_ENABLED: env.STUDY_TIMING_ENABLED,
    STUDY_IMAGE_STREAM_ENABLED: env.STUDY_IMAGE_STREAM_ENABLED,
    STUDY_DURABLE_STREAM_ENABLED: env.STUDY_DURABLE_STREAM_ENABLED,
    STUDY_ADMISSION_RPC: env.STUDY_ADMISSION_RPC,
    NOTEBOOK_STUDY_ENABLED: env.NOTEBOOK_STUDY_ENABLED,
    STUDY_TIMING_RUNTIME: "cloudflare",
  };
}

export function queueUnavailable(): Response {
  return new Response(JSON.stringify({
    reason: "queue_unconfigured",
    error: jobsServerCopy.backgroundUnconfigured,
  }), {
    status: 503,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
