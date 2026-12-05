import type { SupabaseClient, User } from "@supabase/supabase-js";
import {
  CloudflareApiError,
  createWorkerSupabaseClient,
  requireAuthenticatedUser,
} from "../supabase.ts";
import { endpointNotMigrated, jsonResponse } from "../responses.ts";
import type { CloudflareEnv } from "../types.ts";
import { createCommunityHandler as createLegacyCommunityHandler } from "../../../cloudflare/compat/community.ts";
import {
  legacyEventFromRequest,
  responseFromLegacy,
  workerAdmin,
  workerClient,
  workerUser,
} from "../jobs/legacy-runtime.ts";

import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";
const MAX_BODY_LENGTH = 5_500_000;
const FEEDBACK_CATEGORIES = new Set(["bug", "suggestion", "appeal", "other"]);
const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

type JsonObject = Record<string, unknown>;
type DbError = { message?: unknown };
type DbResult<T> = { data: T; error: DbError | null };
type CommunityAction = "mine" | "submit";

export interface CommunityHandlerOptions {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireIdentity?: (
    request: Request,
    client: SupabaseClient,
  ) => Promise<User>;
}

function featureResponse(body: unknown, status: number): Response {
  return jsonResponse(body, status, {
    "Content-Type": "application/json; charset=utf-8",
  });
}

function errorField(error: unknown, name: string): unknown {
  if (!error || typeof error !== "object") return undefined;
  return (error as Record<string, unknown>)[name];
}

function checkedResult<T>({ data, error }: DbResult<T>): T {
  if (!error) return data;

  const reason = String(errorField(error, "message") || "");
  const feedbackLimit = /^feedback_limit:(\d+)$/.exec(reason);
  if (feedbackLimit) {
    const seconds = Math.max(1, Number(feedbackLimit[1]));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.ceil((seconds % 3600) / 60);
    throw new CloudflareApiError(
      429,
      accountServerCopy.feedbackLimit(hours, minutes),
      "feedback_limit",
    );
  }

  if (reason === "account_banned")
    throw new CloudflareApiError(403, accountServerCopy.banned, "account_banned");

  throw new CloudflareApiError(
    503,
    accountServerCopy.storageUpgrade,
    "feature_storage_unavailable",
  );
}

async function parseBody(request: Request): Promise<JsonObject> {
  const raw = await request.text();
  if (raw.length > MAX_BODY_LENGTH)
    throw new CloudflareApiError(
      413,
      accountServerCopy.payloadTooLarge,
      "payload_too_large",
    );

  try {
    const parsed: unknown = JSON.parse(raw || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed as JsonObject;
  } catch {
    // Preserve the existing endpoint's safe invalid-request contract.
  }
  throw new CloudflareApiError(
    400,
    accountServerCopy.requestFormatInvalid,
    "invalid_request",
  );
}

function isUserAction(action: unknown): action is CommunityAction {
  return action === "mine" || action === "submit";
}

function validUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function safeErrorResponse(error: unknown): Response {
  if (error instanceof CloudflareApiError)
    return featureResponse(
      { error: error.message, reason: error.reason },
      error.status,
    );

  console.error(JSON.stringify({
    route: "community",
    error: "internal_error",
  }));
  return featureResponse(
    { error: accountServerCopy.serviceUnavailable, reason: "internal_error" },
    500,
  );
}

export function createCommunityHandler(
  options: CommunityHandlerOptions = {},
): (request: Request, env: CloudflareEnv) => Promise<Response> {
  const getClient = options.getClient || createWorkerSupabaseClient;
  const requireIdentity = options.requireIdentity || requireAuthenticatedUser;

  return async (request, env) => {
    try {
      const body = await parseBody(request);
      // The admin actions remain on Netlify. Returning the Stage 2 boundary here
      // prevents a partially migrated route from silently widening its scope.
      if (!isUserAction(body.action)) return endpointNotMigrated();

      const client = getClient(env);
      const user = await requireIdentity(request, client);

      if (body.action === "mine") {
        const result = await client
          .from("user_feedback")
          .select("id,category,message,status,created_at")
          .eq("user_id", user.id)
          .order("created_at", { ascending: false })
          .limit(20);
        return featureResponse(
          { items: checkedResult(result) },
          200,
        );
      }

      const message = typeof body.message === "string" ? body.message : "";
      if (
        !validUuid(body.id)
        || typeof body.category !== "string"
        || !FEEDBACK_CATEGORIES.has(body.category)
        || message.trim().length < 5
        || message.trim().length > 2000
      )
        throw new CloudflareApiError(
          400,
          accountServerCopy.feedbackInvalid,
          "invalid_feedback",
        );

      checkedResult(
        await client.rpc("submit_user_feedback", {
          p_id: body.id,
          p_user: user.id,
          p_category: body.category,
          p_message: message.trim(),
        }),
      );
      return featureResponse({ ok: true }, 200);
    } catch (error) {
      return safeErrorResponse(error);
    }
  };
}

const legacyCommunityHandler = createLegacyCommunityHandler as any;

/** Full Stage 8 route, preserving the existing RPC/idempotency contracts. */
export function createFullCommunityRequestHandler(overrides: Record<string, unknown> = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    const handler = legacyCommunityHandler({
      getClient: () => workerClient(env),
      requireIdentity: workerUser(request),
      requireAdmin: workerAdmin(request),
      ...overrides,
    });
    return responseFromLegacy(await handler(await legacyEventFromRequest(request)));
  };
}

export const handleCommunityRequest = createFullCommunityRequestHandler();
