import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  hydrateSessionUser,
  preserveCurrentUserForSameSession,
} from "../src/auth/canonicalSession.ts";

function session(user, accessToken = "access-token") {
  return {
    access_token: accessToken,
    refresh_token: "refresh-token",
    token_type: "bearer",
    user,
  };
}

test("登录恢复时以 Auth 服务端用户资料覆盖浏览器缓存的学习阶段", async () => {
  const cached = session({ id: "user-a", user_metadata: {} });
  const canonical = {
    id: "user-a",
    user_metadata: { learning_stage: "university" },
  };
  let calls = 0;

  const hydrated = await hydrateSessionUser({
    getUser: async () => {
      calls += 1;
      return { data: { user: canonical }, error: null };
    },
  }, cached);

  assert.equal(calls, 1);
  assert.equal(hydrated.user.user_metadata.learning_stage, "university");
  assert.equal(hydrated.access_token, cached.access_token);
});

test("账号资料读取失败时保留有效会话，避免网络抖动造成错误退出", async () => {
  const cached = session({ id: "user-a", user_metadata: {} });
  const retained = await hydrateSessionUser({
    getUser: async () => {
      throw new Error("temporary network failure");
    },
  }, cached);

  assert.equal(retained, cached);
});

test("同一枚缓存会话不能覆盖已经校准的账号资料，新会话仍可切换账号", () => {
  const canonical = session({ id: "user-a", user_metadata: { learning_stage: "university" } });
  const stale = session({ id: "user-a", user_metadata: {} });
  const otherAccount = session({ id: "user-b", user_metadata: {} }, "other-access-token");

  assert.equal(
    preserveCurrentUserForSameSession(canonical, stale).user.user_metadata.learning_stage,
    "university",
  );
  assert.equal(preserveCurrentUserForSameSession(canonical, otherAccount), otherAccount);
});

test("AuthProvider 在启动时执行服务端用户校准，并保留 USER_UPDATED 更新", async () => {
  const [source, settings] = await Promise.all([
    readFile(new URL("../src/auth/AuthContext.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/account/LearningStageSettings.tsx", import.meta.url), "utf8"),
  ]);
  // TS 版本里 supabase 在嵌套闭包中会被还原成“可能为空”，所以 AuthContext 用
  // 一个本地非空引用（如 client）代指同一个 SDK 实例；这里只校验校准调用确实
  // 传入了 SDK 的 auth 实例和启动会话，不绑定变量名。
  assert.match(source, /hydrateSessionUser\(\w+\.auth, nextSession\)/);
  assert.match(source, /preserveCurrentUserForSameSession/);
  assert.match(source, /event === "USER_UPDATED"/);
  assert.match(settings, /supabase\.auth\.updateUser\(\{ data: \{ learning_stage: value \} \}\)/);
  assert.doesNotMatch(settings, /localStorage|sessionStorage/);
});
