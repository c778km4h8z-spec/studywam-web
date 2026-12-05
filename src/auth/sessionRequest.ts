import { authCopy } from "../copy/auth.ts";
import { localeRequestHeaders } from "../i18n/locale.ts";
export const AUTH_SESSION_ERROR_REASON = "auth_session_expired";
export const AUTH_SESSION_MESSAGE = authCopy.sessionExpired;

export interface AuthSessionErrorOptions {
  status?: number;
  retryable?: boolean;
}

export class AuthSessionError extends Error {
  readonly status: number;
  readonly reason: typeof AUTH_SESSION_ERROR_REASON;
  readonly retryable: boolean;

  constructor(
    message: string = AUTH_SESSION_MESSAGE,
    { status = 0, retryable = false }: AuthSessionErrorOptions = {}
  ) {
    super(message);
    this.name = "AuthSessionError";
    this.status = status;
    this.reason = AUTH_SESSION_ERROR_REASON;
    this.retryable = retryable;
  }
}

export interface RefreshableAuthSession {
  access_token?: string | null;
}

export interface AuthSessionRefreshOptions {
  force?: boolean;
}

export type AuthSessionGetter = (options?: AuthSessionRefreshOptions) =>
  | RefreshableAuthSession
  | null
  | undefined
  | PromiseLike<RefreshableAuthSession | null | undefined>;

// 只有这些错误码明确表示“这次登录本身已经作废”（refresh token 不存在/已被复用、
// 会话被删除或过期、账号不存在/被封禁）。其余错误一律当成临时故障，保留本地登录，
// 等下次前台/联网/健康检查再试，避免网络抖动、限流或服务端 5xx 把用户踢下线。
const PERMANENT_AUTH_ERROR_CODES = new Set([
  "session_expired",
  "session_not_found",
  "refresh_token_not_found",
  "refresh_token_already_used",
  "user_not_found",
  "user_banned",
]);

/**
 * 判断一次会话刷新失败是否只是临时故障。
 *
 * 默认按临时故障处理；只有服务端明确返回会话已作废（见上面的错误码），或 SDK 报告
 * 本地根本没有会话（AuthSessionMissingError）时，才返回 false 让调用方清掉登录。
 */
export function isRetryableAuthError(error: unknown): boolean {
  const candidate = error as {
    authRetryable?: boolean;
    code?: unknown;
    name?: unknown;
  } | null;
  if (candidate?.authRetryable === true) return true;
  if (candidate?.name === "AuthSessionMissingError") return false;

  const code = String(candidate?.code || "").trim().toLowerCase();
  return !PERMANENT_AUTH_ERROR_CODES.has(code);
}

type AuthSessionResult = RefreshableAuthSession | null | undefined;

/**
 * 给 AuthContext 使用的 single-flight 会话刷新器。
 *
 * 同一时间的多个 401 只发一个 force refresh；普通 getSession 也会合并，
 * 但 force refresh 到来时会在当前普通读取结束后升级为一次真正的刷新。
 * 这样 check-usage、付款、云同步和批量状态轮询共用一次刷新，不会各自
 * 触发 Supabase Auth 请求或互相覆盖刷新结果。
 */
export function createSharedSessionRefresh(
  refresh: AuthSessionGetter
): AuthSessionGetter {
  let regularInFlight: Promise<AuthSessionResult> | null = null;
  let forcedInFlight: Promise<AuthSessionResult> | null = null;

  const startRegular = (options: AuthSessionRefreshOptions) => {
    const request = Promise.resolve().then(() => refresh(options));
    let tracked: Promise<AuthSessionResult>;
    tracked = request.finally(() => {
      if (regularInFlight === tracked) regularInFlight = null;
    });
    regularInFlight = tracked;
    return tracked;
  };

  const startForced = (
    options: AuthSessionRefreshOptions,
    after: Promise<AuthSessionResult> | null = null
  ) => {
    const request = after
      ? after.then(() => refresh(options), () => refresh(options))
      : Promise.resolve().then(() => refresh(options));
    let tracked: Promise<AuthSessionResult>;
    tracked = request.finally(() => {
      if (forcedInFlight === tracked) forcedInFlight = null;
    });
    forcedInFlight = tracked;
    return tracked;
  };

  return (options = {}) => {
    const force = options.force === true;
    if (force) {
      if (forcedInFlight) return forcedInFlight;
      return startForced(options, regularInFlight);
    }

    if (forcedInFlight) return forcedInFlight;
    if (regularInFlight) return regularInFlight;
    return startRegular(options);
  };
}

export type AuthRetryCallback = () => void;
export type AuthFailureCallback = () => void;

interface AuthSessionRefreshError {
  authRetryable?: boolean;
}

export type AuthFetch = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

function abortErrorFor(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error(authCopy.requestAborted);
  error.name = "AbortError";
  return error;
}

/**
 * Make a request lifecycle abortable even when a fetch/session test double does
 * not actively observe the AbortSignal.  The real fetch still receives the
 * signal, so this race is only the second safety layer for a hanging promise.
 */
export async function awaitWithAbort<T>(
  value: PromiseLike<T> | T,
  signal?: AbortSignal,
): Promise<T> {
  const promise = Promise.resolve(value);
  if (!signal) return promise;

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortErrorFor(signal));
    };

    // The input may already be running when its owner aborts. Observe both
    // outcomes even for a pre-aborted signal so its later rejection cannot
    // escape after the outer operation has reported cancellation.
    promise.then(
      (result) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

export interface FetchWithAuthRetryOptions extends Omit<RequestInit, "headers"> {
  accessToken?: string;
  getSession?: AuthSessionGetter;
  onAuthRetry?: AuthRetryCallback;
  onAuthRecovered?: AuthRetryCallback;
  onAuthFailure?: AuthFailureCallback;
  fetchImpl?: AuthFetch;
  headers?: Record<string, string>;
}

function headersWithToken(
  input: RequestInfo | URL,
  headers: Record<string, string> | undefined,
  accessToken: string
): Record<string, string> {
  return {
    ...localeRequestHeaders(input),
    ...(headers || {}),
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  };
}

/**
 * 认证请求最多自动恢复一次会话。
 *
 * 只有 401 明确表示当前 access token 或会话状态需要重新确认。403 表示用户已经
 * 通过认证但没有执行当前操作的权限，必须原样返回，让各接口保留 model_locked、
 * admin_required 等业务错误；否则会被误显示成“登录已过期”。
 */
export async function fetchWithAuthRetry(
  input: RequestInfo | URL,
  {
    accessToken = "",
    getSession,
    onAuthRetry,
    onAuthRecovered,
    onAuthFailure,
    fetchImpl = globalThis.fetch,
    headers,
    signal,
    ...init
  }: FetchWithAuthRetryOptions = {}
): Promise<Response> {
  let currentToken = accessToken;
  let retried = false;
  const requestSignal = signal || undefined;

  // 已经拿到（或无法拿到）新 token 但接口仍回 401：会话本身没被证明作废，只报错、不清登录。
  const throwAuthSessionError = (status: number): never => {
    throw new AuthSessionError(AUTH_SESSION_MESSAGE, { status, retryable: true });
  };

  while (true) {
    if (requestSignal?.aborted) throw abortErrorFor(requestSignal);
    const response = await awaitWithAbort(fetchImpl(input, {
      ...init,
      ...(requestSignal ? { signal: requestSignal } : {}),
      headers: headersWithToken(input, headers, currentToken),
    }), requestSignal);

    if (response.status !== 401) {
      if (retried) onAuthRecovered?.();
      return response;
    }
    if (retried) throwAuthSessionError(response.status);

    retried = true;
    onAuthRetry?.();

    const loadSession = getSession;
    if (!loadSession) throwAuthSessionError(response.status);

    let session = null;
    let refreshError: AuthSessionRefreshError | null = null;
    try {
      // 401 后必须要求 SDK 走一次 refresh token 流程，不能只读回持久化的旧 token。
      session = await awaitWithAbort(
        Promise.resolve().then(() => loadSession!({ force: true })),
        requestSignal,
      );
    } catch (error) {
      if (requestSignal?.aborted) throw error;
      refreshError = error as AuthSessionRefreshError;
      // 刷新会话失败时仍归为认证状态，避免把过期登录误报成服务商故障。
    }

    const nextToken = session?.access_token || "";
    // 如果 SDK 返回的还是同一枚 token，重试只会再次得到 401；直接结束，避免
    // PWA 从后台恢复后出现“不断重连”的假进展。
    if (!nextToken) {
      // 只有刷新明确失败（refresh token 作废/会话被删）或本机已经没有会话时，才清理
      // 登录状态；网络、限流、5xx 等临时故障保留本地会话，等恢复前台/联网后再尝试。
      const retryable = refreshError
        ? isRetryableAuthError(refreshError)
        : false;
      if (!retryable) onAuthFailure?.();
      throw new AuthSessionError(AUTH_SESSION_MESSAGE, {
        status: response.status,
        retryable,
      });
    }
    if (nextToken === currentToken) throwAuthSessionError(response.status);
    currentToken = nextToken;
  }
}
