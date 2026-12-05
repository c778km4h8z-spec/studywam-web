import test from "node:test";
import assert from "node:assert/strict";
import {
  AuthHttpError,
  requireAuthenticatedUser,
} from "../cloudflare/compat/_lib/supabase.js";

function event(token = "access-token") {
  return {
    headers: { authorization: `Bearer ${token}` },
  };
}

function clientReturning(result) {
  return {
    auth: {
      getUser: async () => result,
    },
  };
}

test("Supabase Auth 网络错误返回 503，而不是误报登录过期", async () => {
  const error = Object.assign(new Error("fetch failed"), {
    name: "AuthRetryableFetchError",
    status: 0,
  });

  await assert.rejects(
    () => requireAuthenticatedUser(
      event(),
      clientReturning({ data: { user: null }, error })
    ),
    (caught) => caught instanceof AuthHttpError
      && caught.statusCode === 503
      && caught.reason === "auth_service_unavailable"
      && caught.message === "账号服务暂时不可用，请稍后重试"
  );
});

test("Supabase Auth 明确 JWT 失效返回 401", async () => {
  const error = Object.assign(new Error("invalid JWT"), {
    name: "AuthApiError",
    status: 401,
    code: "bad_jwt",
  });

  await assert.rejects(
    () => requireAuthenticatedUser(
      event(),
      clientReturning({ data: { user: null }, error })
    ),
    (caught) => caught.statusCode === 401
      && caught.reason === "invalid_session"
      && caught.message === "登录状态已经失效，请重新登录"
  );
});

test("Supabase Auth 5xx 返回 503", async () => {
  const error = Object.assign(new Error("auth upstream unavailable"), {
    name: "AuthRetryableFetchError",
    status: 503,
  });

  await assert.rejects(
    () => requireAuthenticatedUser(
      event(),
      clientReturning({ data: { user: null }, error })
    ),
    (caught) => caught.statusCode === 503
      && caught.reason === "auth_service_unavailable"
  );
});

test("未明确说明 token 失效的 Auth 错误不会触发退出登录", async () => {
  const error = Object.assign(new Error("unexpected auth response"), {
    name: "AuthApiError",
    status: 400,
    code: "unexpected_failure",
  });

  await assert.rejects(
    () => requireAuthenticatedUser(
      event(),
      clientReturning({ data: { user: null }, error })
    ),
    (caught) => caught.statusCode === 503
      && caught.reason === "auth_service_unavailable"
  );
});

test("getUser 没有错误但没有用户时仍返回 401", async () => {
  await assert.rejects(
    () => requireAuthenticatedUser(
      event(),
      clientReturning({ data: { user: null }, error: null })
    ),
    (caught) => caught.statusCode === 401 && caught.reason === "invalid_session"
  );
});

test("底层网络异常直接 throw 时也返回 503", async () => {
  const client = {
    auth: {
      getUser: async () => {
        throw Object.assign(new TypeError("network unavailable"), { status: 0 });
      },
    },
  };

  await assert.rejects(
    () => requireAuthenticatedUser(event(), client),
    (caught) => caught.statusCode === 503 && caught.reason === "auth_service_unavailable"
  );
});
