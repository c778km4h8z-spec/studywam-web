import test from "node:test";
import assert from "node:assert/strict";
import { createCommunityHandler } from "../cloudflare/compat/community.ts";
import {
  requireAuthenticatedUser,
  requireUserIdentity,
} from "../cloudflare/compat/_lib/supabase.js";
import { checked } from "../cloudflare/compat/_lib/feature-http.ts";
const id = "11111111-1111-4111-8111-111111111111";
const event = (b) => ({
  httpMethod: "POST",
  headers: { authorization: "Bearer old-token" },
  body: JSON.stringify(b),
});
function authClient(row = null, error = null) {
  return {
    auth: { getUser: async () => ({ data: { user: { id } }, error: null }) },
    from: (table) => {
      assert.equal(table, "account_restrictions");
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        maybeSingle: async () => ({ data: row, error }),
      };
    },
  };
}
test("封禁后仍持有旧 token 的账号被后端拒绝，身份验证仍可供申诉使用", async () => {
  const client = authClient({ reason: "违反使用政策" });
  await assert.rejects(
    () => requireAuthenticatedUser(event({}), client),
    (e) => e.statusCode === 403 && e.reason === "account_banned",
  );
  assert.equal((await requireUserIdentity(event({}), client)).id, id);
});
test("账号状态读取失败关闭服务器入口，解封后恢复", async () => {
  await assert.rejects(
    () =>
      requireAuthenticatedUser(event({}), authClient(null, { code: "42P01" })),
    (e) => e.statusCode === 503,
  );
  assert.equal(
    (await requireAuthenticatedUser(event({}), authClient())).id,
    id,
  );
});
test("普通账号不能读取收件箱或封禁他人", async () => {
  let calls = 0;
  const h = createCommunityHandler({
    getClient: () => ({
      rpc: async () => {
        calls++;
      },
    }),
    requireAdmin: async () => {
      throw Object.assign(new Error("无权限"), { statusCode: 403 });
    },
  });
  for (const action of ["inbox", "lookup", "restrict", "resolve"])
    assert.equal((await h(event({ action }))).statusCode, 403);
  assert.equal(calls, 0);
});
test("反馈归属由身份决定，不能使用客户端伪造的账号", async () => {
  let sent;
  const h = createCommunityHandler({
    getClient: () => ({
      rpc: async (name, args) => {
        assert.equal(name, "submit_user_feedback");
        sent = args;
        return { data: null, error: null };
      },
    }),
    requireIdentity: async () => ({ id }),
  });
  assert.equal(
    (
      await h(
        event({
          action: "submit",
          id,
          category: "bug",
          message: "上传图片后无法收到回答",
          userId: "attacker",
        }),
      )
    ).statusCode,
    200,
  );
  assert.equal(sent.p_user, id);
  assert.equal(
    (await h(event({ action: "submit", id, category: "bug", message: "短" })))
      .statusCode,
    400,
  );
});
test("读取自己的反馈必须按认证账号过滤", async () => {
  let owner;
  const q = {
    select() {
      return this;
    },
    eq(k, v) {
      assert.equal(k, "user_id");
      owner = v;
      return this;
    },
    order() {
      return this;
    },
    limit: async () => ({ data: [], error: null }),
  };
  const h = createCommunityHandler({
    getClient: () => ({ from: () => q }),
    requireIdentity: async () => ({ id }),
  });
  assert.equal(
    (await h(event({ action: "mine", userId: "other" }))).statusCode,
    200,
  );
  assert.equal(owner, id);
});
test("管理员收件箱由服务端返回完整邮箱和账号 ID", async () => {
  let args;
  const h = createCommunityHandler({
    getClient: () => ({
      rpc: async (name, nextArgs) => {
        assert.equal(name, "admin_feedback_inbox");
        args = nextArgs;
        return {
          data: [
            {
              id,
              user_id: id,
              email: "student@example.com",
              category: "bug",
              message: "图片回答失败",
              status: "open",
              created_at: "2026-09-08T00:00:00.000Z",
            },
          ],
          error: null,
        };
      },
    }),
    requireAdmin: async () => ({ id: "admin-id" }),
  });
  const response = await h(event({ action: "inbox", page: 2, status: "open" }));
  assert.deepEqual(args, {
    p_admin: "admin-id",
    p_status: "open",
    p_offset: 40,
    p_limit: 20,
  });
  const body = JSON.parse(response.body);
  assert.equal(body.items[0].email, "student@example.com");
  assert.equal(body.items[0].user_id, id);
});
test("第六条反馈只在提交时显示精确等待时间", () => {
  assert.throws(
    () => checked({ data: null, error: { message: "feedback_limit:3661" } }),
    (error) =>
      error.statusCode === 429 &&
      error.reason === "feedback_limit" &&
      error.message === "反馈数量已达到上限，请等待 1 小时 2 分 后再试",
  );
});
