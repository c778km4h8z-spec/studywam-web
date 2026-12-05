import { assertAccountActive } from "./account-access.ts";
import { createClient } from "@supabase/supabase-js";

import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";
let cachedClient = null;
let cachedFingerprint = "";

export class AuthHttpError extends Error {
  constructor(statusCode, message, reason) {
    super(message);
    this.statusCode = statusCode;
    this.reason = reason;
  }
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

function isPermanentAuthError(error) {
  const code = String(error?.code || "").trim().toLowerCase();
  return PERMANENT_AUTH_ERROR_CODES.has(code)
    || error?.name === "AuthSessionMissingError";
}

function isTransientAuthServiceError(error) {
  const code = String(error?.code || "").trim().toLowerCase();
  if (isPermanentAuthError(error)) return false;
  if (code === "request_timeout") return true;

  const status = Number(error?.status);
  return RETRYABLE_AUTH_ERROR_NAMES.has(String(error?.name || ""))
    || status === 0
    || (Number.isFinite(status) && status >= 500);
}

function invalidSessionError() {
  return new AuthHttpError(401, accountServerCopy.sessionExpired, "invalid_session");
}

function authServiceUnavailableError() {
  return new AuthHttpError(503, accountServerCopy.authUnavailable, "auth_service_unavailable");
}

export function getSupabaseAdminClient() {
  const url = String(process.env.SUPABASE_URL || "").trim();
  const secretKey = String(
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || ""
  ).trim();

  if (!url || !secretKey) {
    throw new AuthHttpError(503, accountServerCopy.authUnconfigured, "supabase_unconfigured");
  }

  const fingerprint = `${url}:${secretKey.slice(-8)}`;
  if (!cachedClient || cachedFingerprint !== fingerprint) {
    cachedClient = createClient(url, secretKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    });
    cachedFingerprint = fingerprint;
  }
  return cachedClient;
}

export function bearerToken(event) {
  const authorization = Object.entries(event.headers || {}).find(
    ([name]) => name.toLowerCase() === "authorization"
  )?.[1];
  return authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
}

export async function requireUserIdentity(event, client = getSupabaseAdminClient()) {
  const token = bearerToken(event);
  if (!token) throw new AuthHttpError(401, accountServerCopy.signInFirst, "auth_required");

  let result;
  try {
    result = await client.auth.getUser(token);
  } catch (error) {
    // getUser 正常会把错误放在返回值里；如果底层 fetch 直接 throw，也不能
    // 把一次无法判断的网络/服务故障伪装成“登录已过期”并清掉客户端会话。
    if (isPermanentAuthError(error)) throw invalidSessionError();
    throw authServiceUnavailableError();
  }

  const { data, error } = result || {};
  if (error) {
    if (isPermanentAuthError(error)) throw invalidSessionError();
    if (isTransientAuthServiceError(error)) throw authServiceUnavailableError();
    // 未明确说明 token 已失效的 Auth 错误不能触发退出登录；当前 SDK 的
    // JWT/session 失效都有稳定的 code 或 name，其他情况按服务不可用处理。
    throw authServiceUnavailableError();
  }
  if (!data?.user) throw invalidSessionError();
  return data.user;
}

export async function requireAuthenticatedUser(
  event,
  client = getSupabaseAdminClient(),
  { onTiming } = {},
) {
  const authStartedAt = Date.now();
  let user;
  try {
    user = await requireUserIdentity(event, client);
  } finally {
    onTiming?.("auth/user", Date.now() - authStartedAt);
  }

  const accountStartedAt = Date.now();
  try {
    await assertAccountActive(client, user.id);
  } finally {
    onTiming?.("account active", Date.now() - accountStartedAt);
  }
  return user;
}

export async function requireAdminUser(event, client = getSupabaseAdminClient()) {
  const user = await requireAuthenticatedUser(event, client);
  const { data, error } = await client
    .from("admin_users")
    .select("user_id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (error) throw error;
  if (!data) throw new AuthHttpError(403, accountServerCopy.notAdmin, "admin_required");
  return user;
}
