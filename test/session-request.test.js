import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTH_SESSION_ERROR_REASON,
  AUTH_SESSION_MESSAGE,
  AuthSessionError,
  createSharedSessionRefresh,
  fetchWithAuthRetry,
  isRetryableAuthError,
} from "../src/auth/sessionRequest.ts";

function response(status, body = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

test("401 后读取新会话并自动重试一次", async () => {
  const requests = [];
  let authRetryNoticeCount = 0;
  let authRecoveredCount = 0;
  let refreshOptions = null;
  let callCount = 0;

  const result = await fetchWithAuthRetry("/api/check-usage", {
    accessToken: "expired-token",
    getSession: async (options) => {
      refreshOptions = options;
      return { access_token: "fresh-token" };
    },
    onAuthRetry: () => {
      authRetryNoticeCount += 1;
    },
    onAuthRecovered: () => {
      authRecoveredCount += 1;
    },
    fetchImpl: async (_input, init) => {
      requests.push(init.headers.Authorization);
      callCount += 1;
      return callCount === 1 ? response(401) : response(200, { ok: true });
    },
  });

  assert.equal(result.status, 200);
  assert.deepEqual(requests, ["Bearer expired-token", "Bearer fresh-token"]);
  assert.equal(authRetryNoticeCount, 1);
  assert.equal(authRecoveredCount, 1);
  assert.deepEqual(refreshOptions, { force: true });
});

test("403 是业务权限错误，必须原样返回且不刷新会话", async () => {
  let callCount = 0;
  let sessionRefreshCount = 0;
  const result = await fetchWithAuthRetry("/api/ask-claude", {
    accessToken: "valid-token",
    getSession: async () => {
      sessionRefreshCount += 1;
      return { access_token: "unused-token" };
    },
    fetchImpl: async () => {
      callCount += 1;
      return response(403, { reason: "model_locked" });
    },
  });

  assert.equal(result.status, 403);
  assert.equal(callCount, 1);
  assert.equal(sessionRefreshCount, 0);
});

test("拿不到新会话时不把认证失败误报成服务商故障", async () => {
  await assert.rejects(
    () => fetchWithAuthRetry("/api/check-usage", {
      accessToken: "expired-token",
      getSession: async () => null,
      fetchImpl: async () => response(401),
    }),
    (error) => error.reason === AUTH_SESSION_ERROR_REASON && error.message === AUTH_SESSION_MESSAGE
  );
});

test("刷新后仍是同一枚 token 时不重复发送请求，也不清除登录状态", async () => {
  let requestCount = 0;
  let authFailureCount = 0;

  await assert.rejects(
    () => fetchWithAuthRetry("/api/check-usage", {
      accessToken: "expired-token",
      getSession: async () => ({ access_token: "expired-token" }),
      onAuthFailure: () => {
        authFailureCount += 1;
      },
      fetchImpl: async () => {
        requestCount += 1;
        return response(401);
      },
    }),
    (error) => error.reason === AUTH_SESSION_ERROR_REASON && error.retryable === true
  );

  assert.equal(requestCount, 1);
  assert.equal(authFailureCount, 0);
});

test("刷新成功但接口仍返回 401 时只报错，不清除登录状态", async () => {
  let requestCount = 0;
  let authFailureCount = 0;

  await assert.rejects(
    () => fetchWithAuthRetry("/api/check-usage", {
      accessToken: "expired-token",
      getSession: async () => ({ access_token: "fresh-token" }),
      onAuthFailure: () => {
        authFailureCount += 1;
      },
      fetchImpl: async () => {
        requestCount += 1;
        return response(401);
      },
    }),
    (error) => error.reason === AUTH_SESSION_ERROR_REASON && error.retryable === true
  );

  assert.equal(requestCount, 2);
  assert.equal(authFailureCount, 0);
});

test("refresh token 被明确作废时才清除登录状态", async () => {
  let authFailureCount = 0;

  await assert.rejects(
    () => fetchWithAuthRetry("/api/check-usage", {
      accessToken: "expired-token",
      getSession: async () => {
        const error = new Error("Invalid Refresh Token: Refresh Token Not Found");
        error.name = "AuthApiError";
        error.code = "refresh_token_not_found";
        error.status = 400;
        throw error;
      },
      onAuthFailure: () => {
        authFailureCount += 1;
      },
      fetchImpl: async () => response(401),
    }),
    (error) => error.reason === AUTH_SESSION_ERROR_REASON && error.retryable === false
  );

  assert.equal(authFailureCount, 1);
});

test("刷新遇到限流或服务端错误时保留会话", async () => {
  for (const refreshError of [
    { name: "AuthApiError", code: "over_request_rate_limit", status: 429 },
    { name: "AuthUnknownError", status: 500 },
    new Error("boom"),
  ]) {
    let authFailureCount = 0;
    await assert.rejects(
      () => fetchWithAuthRetry("/api/check-usage", {
        accessToken: "expired-token",
        getSession: async () => { throw refreshError; },
        onAuthFailure: () => { authFailureCount += 1; },
        fetchImpl: async () => response(401),
      }),
      (error) => error.reason === AUTH_SESSION_ERROR_REASON && error.retryable === true
    );
    assert.equal(authFailureCount, 0);
  }
});

test("刷新遇到临时网络故障时保留会话，不立即清除登录状态", async () => {
  let authFailureCount = 0;

  await assert.rejects(
    () => fetchWithAuthRetry("/api/check-usage", {
      accessToken: "expired-token",
      getSession: async () => {
        const error = new Error("network temporarily unavailable");
        error.authRetryable = true;
        throw error;
      },
      onAuthFailure: () => {
        authFailureCount += 1;
      },
      fetchImpl: async () => response(401),
    }),
    (error) => error.reason === AUTH_SESSION_ERROR_REASON && error.retryable === true
  );

  assert.equal(authFailureCount, 0);
});

test("并发 force refresh 共用同一个 Promise，只调用一次刷新接口", async () => {
  let refreshCalls = 0;
  let resolveRefresh;
  const refresh = createSharedSessionRefresh(() => {
    refreshCalls += 1;
    return new Promise((resolve) => {
      resolveRefresh = resolve;
    });
  });

  const first = refresh({ force: true });
  const second = refresh({ force: true });
  assert.strictEqual(first, second);
  await Promise.resolve();
  assert.equal(refreshCalls, 1);

  resolveRefresh({ access_token: "fresh-token" });
  assert.deepEqual(await Promise.all([first, second]), [
    { access_token: "fresh-token" },
    { access_token: "fresh-token" },
  ]);
  const third = refresh({ force: true });
  await Promise.resolve();
  assert.equal(refreshCalls, 2);
  resolveRefresh({ access_token: "fresh-token" });
  assert.deepEqual(await third, { access_token: "fresh-token" });
  assert.equal(refreshCalls, 2);
});

test("普通会话读取并发合并，force refresh 会等待读取后再升级", async () => {
  let refreshCalls = 0;
  let resolveRegular;
  let resolveForced;
  const refresh = createSharedSessionRefresh(({ force = false } = {}) => {
    refreshCalls += 1;
    return new Promise((resolve) => {
      if (force) resolveForced = resolve;
      else resolveRegular = resolve;
    });
  });

  const regularFirst = refresh();
  const regularSecond = refresh();
  assert.strictEqual(regularFirst, regularSecond);
  const forced = refresh({ force: true });
  await Promise.resolve();
  assert.equal(refreshCalls, 1);

  resolveRegular({ access_token: "stale-token" });
  await regularFirst;
  for (let attempt = 0; attempt < 5 && refreshCalls < 2; attempt += 1) {
    await Promise.resolve();
  }
  assert.equal(refreshCalls, 2);
  resolveForced({ access_token: "fresh-token" });

  assert.deepEqual(await regularFirst, { access_token: "stale-token" });
  assert.deepEqual(await forced, { access_token: "fresh-token" });
});

test("认证错误分类：只有会话被明确作废才不可重试", () => {
  assert.equal(isRetryableAuthError({ name: "AuthApiError", code: "refresh_token_not_found", status: 400 }), false);
  assert.equal(isRetryableAuthError({ name: "AuthApiError", code: "refresh_token_already_used", status: 400 }), false);
  assert.equal(isRetryableAuthError({ name: "AuthApiError", code: "session_not_found", status: 403 }), false);
  assert.equal(isRetryableAuthError({ name: "AuthApiError", code: "session_expired", status: 400 }), false);
  assert.equal(isRetryableAuthError({ name: "AuthSessionMissingError", status: 400 }), false);
  assert.equal(isRetryableAuthError({ name: "AuthApiError", code: "over_request_rate_limit", status: 429 }), true);
  assert.equal(isRetryableAuthError({ name: "AuthUnknownError", status: 500 }), true);
  assert.equal(isRetryableAuthError({ name: "AuthRetryableFetchError", status: 0 }), true);
  assert.equal(isRetryableAuthError({ name: "AuthApiError", code: "request_timeout", status: 408 }), true);
  assert.equal(isRetryableAuthError({ name: "AuthRetryableFetchError", status: 503 }), true);
  assert.equal(isRetryableAuthError({ name: "AuthApiError", status: 401 }), true);
});

test("刷新 token 遇到 429 时改写成 503，让 SDK 保留会话", async () => {
  const { createAuthRefreshSafeFetch } = await import("../src/auth/authFetch.ts");
  const safeFetch = createAuthRefreshSafeFetch(async () => new Response("{}", { status: 429 }));
  const refresh = await safeFetch("https://x.supabase.co/auth/v1/token?grant_type=refresh_token", { method: "POST" });
  assert.equal(refresh.status, 503);
  const login = await safeFetch("https://x.supabase.co/auth/v1/token?grant_type=password", { method: "POST" });
  assert.equal(login.status, 429);
  const ok = await createAuthRefreshSafeFetch(async () => new Response("{}", { status: 200 }))(
    "https://x.supabase.co/auth/v1/token?grant_type=refresh_token",
  );
  assert.equal(ok.status, 200);
});
