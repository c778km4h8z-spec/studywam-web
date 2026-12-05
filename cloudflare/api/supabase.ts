import {
  createClient,
  type SupabaseClient,
  type User,
} from "@supabase/supabase-js";
import { localJwtVerifierFor, toVerifiedUser, type VerifiedUser } from "./auth/localJwt.ts";
import { timedStudyStage } from "../compat/_lib/study-timing.ts";
import type { CloudflareEnv } from "./types.ts";

import { accountServerCopy } from "../../shared/copy/serverAccount.ts";
export class CloudflareApiError extends Error {
  readonly status: number;
  readonly reason: string;

  constructor(status: number, message: string, reason: string) {
    super(message);
    this.name = "CloudflareApiError";
    this.status = status;
    this.reason = reason;
  }
}

type UnknownRecord = Record<string, unknown>;

function field(error: unknown, name: string): unknown {
  if (!error || typeof error !== "object") return undefined;
  return (error as UnknownRecord)[name];
}

const PERMANENT_AUTH_ERROR_CODES = new Set([
  "invalid_jwt",
  "bad_jwt",
  "token_expired",
  "session_expired",
  "session_not_found",
  "refresh_token_not_found",
  "refresh_token_already_used",
  "user_not_found",
]);

const RETRYABLE_AUTH_ERROR_NAMES = new Set([
  "AuthRetryableFetchError",
  "AuthUnknownError",
  "TypeError",
  "AbortError",
  "TimeoutError",
]);

function isPermanentAuthError(error: unknown): boolean {
  const code = String(field(error, "code") || "").trim().toLowerCase();
  return PERMANENT_AUTH_ERROR_CODES.has(code)
    || field(error, "name") === "AuthSessionMissingError";
}

function isTransientAuthServiceError(error: unknown): boolean {
  const code = String(field(error, "code") || "").trim().toLowerCase();
  if (isPermanentAuthError(error)) return false;
  if (code === "request_timeout") return true;

  const status = Number(field(error, "status"));
  return RETRYABLE_AUTH_ERROR_NAMES.has(String(field(error, "name") || ""))
    || status === 0
    || (Number.isFinite(status) && status >= 500);
}

export function invalidSessionError(): CloudflareApiError {
  return new CloudflareApiError(
    401,
    accountServerCopy.sessionExpired,
    "invalid_session",
  );
}

export function authServiceUnavailableError(): CloudflareApiError {
  return new CloudflareApiError(
    503,
    accountServerCopy.authUnavailable,
    "auth_service_unavailable",
  );
}

export function createWorkerSupabaseClient(
  env: CloudflareEnv,
): SupabaseClient {
  const url = String(env.SUPABASE_URL || "").trim();
  const secretKey = String(
    env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || "",
  ).trim();

  if (!url || !secretKey) {
    throw new CloudflareApiError(
      503,
      accountServerCopy.authUnconfigured,
      "supabase_unconfigured",
    );
  }

  return createClient(url, secretKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });
}

function bearerToken(request: Request): string {
  const authorization = request.headers.get("authorization") || "";
  return authorization.startsWith("Bearer ")
    ? authorization.slice(7).trim()
    : "";
}

export async function requireUserIdentity(
  request: Request,
  client: SupabaseClient,
): Promise<User> {
  const token = bearerToken(request);
  if (!token)
    throw new CloudflareApiError(401, accountServerCopy.signInFirst, "auth_required");

  let result;
  try {
    result = await client.auth.getUser(token);
  } catch (error) {
    if (isPermanentAuthError(error)) throw invalidSessionError();
    throw authServiceUnavailableError();
  }

  if (result.error) {
    if (isPermanentAuthError(result.error)) throw invalidSessionError();
    if (isTransientAuthServiceError(result.error))
      throw authServiceUnavailableError();
    throw authServiceUnavailableError();
  }
  if (!result.data?.user) throw invalidSessionError();
  return result.data.user;
}

export async function assertAccountActive(
  client: SupabaseClient,
  userId: string,
): Promise<void> {
  const { data, error } = await client
    .from("account_restrictions")
    .select("reason")
    .eq("user_id", userId)
    .eq("banned", true)
    .maybeSingle();

  if (error)
    throw new CloudflareApiError(
      503,
      accountServerCopy.accountUnknown,
      "account_status_unavailable",
    );
  if (data) {
    const reason = typeof data.reason === "string" ? data.reason : accountServerCopy.policyViolation;
    throw accountBannedError(reason);
  }
}

/** 读取令牌里声明的用户 id（未验证签名），只用来提前发起查询；结果要等身份校验通过、id 一致才采用。 */
export function claimedUserId(token: string): string | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const json = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "=")));
    return typeof json?.sub === "string" && /^[0-9a-f-]{36}$/i.test(json.sub) ? json.sub : null;
  } catch {
    return null;
  }
}

export async function requireAuthenticatedUser(
  request: Request,
  client: SupabaseClient,
): Promise<User> {
  // 封禁检查与身份校验同时进行，少等一次数据库往返。提前查询用的是令牌里声明的 id；
  // 只有 Supabase 确认的身份与它一致时才采用这次结果，否则按确认的 id 重新检查。
  const claimed = claimedUserId(bearerToken(request));
  const earlyCheck = claimed
    ? assertAccountActive(client, claimed).then(() => null, (error: unknown) => ({ error }))
    : null;
  const user = await requireUserIdentity(request, client);
  if (earlyCheck && claimed === user.id) {
    const outcome = await earlyCheck;
    if (outcome) throw outcome.error;
  } else {
    await assertAccountActive(client, user.id);
  }
  return user;
}


export function accountBannedError(reason: string): CloudflareApiError {
  return new CloudflareApiError(403, accountServerCopy.bannedWithReason(reason), "account_banned");
}

export async function requireVerifiedUser(
  request: Request, client: SupabaseClient, env: CloudflareEnv,
): Promise<VerifiedUser> {
  const token = bearerToken(request);
  if (!token) return toVerifiedUser(await requireUserIdentity(request, client));
  if (env.AUTH_LOCAL_JWT === "1") {
    const result = await timedStudyStage("verify_token", () =>
      localJwtVerifierFor(String(env.SUPABASE_URL || "")).verify(token));
    if (result.kind === "verified") {
      await timedStudyStage("account_active", () => assertAccountActive(client, result.user.id));
      return result.user;
    }
    console.log(JSON.stringify({ event: "auth_local_fallback", why: result.why }));
  }
  const claimed = claimedUserId(token);
  const earlyCheck = claimed
    ? timedStudyStage("account_active", () => assertAccountActive(client, claimed))
      .then(() => null, (error: unknown) => ({ error }))
    : null;
  const user = await timedStudyStage("auth_get_user", () => requireUserIdentity(request, client));
  if (earlyCheck && claimed === user.id) {
    const outcome = await earlyCheck;
    if (outcome) throw outcome.error;
  } else {
    await timedStudyStage("account_active", () => assertAccountActive(client, user.id));
  }
  return toVerifiedUser(user);
}

/** Identity only: the admission transaction MUST perform the account restriction check. */
export async function requireVerifiedIdentity(
  request: Request, client: SupabaseClient, env: CloudflareEnv,
): Promise<VerifiedUser> {
  const token = bearerToken(request);
  if (token && env.AUTH_LOCAL_JWT === "1") {
    const result = await timedStudyStage("verify_token", () =>
      localJwtVerifierFor(String(env.SUPABASE_URL || "")).verify(token));
    if (result.kind === "verified") return result.user;
    console.log(JSON.stringify({ event: "auth_local_fallback", why: result.why }));
  }
  return toVerifiedUser(await timedStudyStage("auth_get_user", () => requireUserIdentity(request, client)));
}
