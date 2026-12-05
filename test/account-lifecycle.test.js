import nodeTest from "node:test";
import assert from "node:assert/strict";
import { createAccountStatusHandler as nativeFactory } from "../cloudflare/api/handlers/account-status.ts";
import { deleteOwnedAccount as nativeDelete } from "../cloudflare/api/account-lifecycle.ts";
import { legacyFixtureAdapter } from "./worker-contract-adapter.ts";
for (const [runtime, createAccountStatusHandler, deleteOwnedAccount] of [
  ["Cloudflare", legacyFixtureAdapter(nativeFactory), nativeDelete],
]) {
const test = (name, run) => nodeTest(`${runtime}: ${name}`, run);
const event = (body) => ({ httpMethod: "POST", body: JSON.stringify(body) });
const banned = {
  banned: true,
  reason: "违反使用政策",
  banned_at: "2026-09-08T00:00:00Z",
  delete_after: "2026-12-07T00:00:00Z",
  purged_at: null,
};
function setup(overrides = {}) {
  let deleted = [];
  const h = createAccountStatusHandler({
    getClient: () => ({}),
    requireIdentity: async () => ({ id: "owner" }),
    readRestriction: async () => banned,
    deleteAccount: async (c, id) => {
      deleted.push(id);
    },
    ...overrides,
  });
  return { h, deleted };
}
test("封禁页返回90天截止时间和已确认的申诉邮箱", async () => {
  const s = setup();
  const r = JSON.parse((await s.h(event({ action: "status" }))).body);
  assert.equal(r.deleteAfter, banned.delete_after);
  assert.equal(r.appealEmail, "aiyanwang11@gmail.com");
});
test("注销必须确认并且只删除认证账号，不能指定他人", async () => {
  const s = setup();
  assert.equal(
    (await s.h(event({ action: "delete", userId: "other" }))).statusCode,
    400,
  );
  assert.equal(s.deleted.length, 0);
  assert.equal(
    (
      await s.h(
        event({
          action: "delete",
          userId: "other",
          confirmation: "永久删除我的账号",
        }),
      )
    ).statusCode,
    200,
  );
  assert.deepEqual(s.deleted, ["owner"]);
});
test("封禁账号可以导出有效的学习记忆；表不存在时返回空列表", async () => {
  const calls = [];
  const query = (result) => {
    const chain = { select: () => chain, eq: (k, v) => { calls.push([k, v]); return chain; }, order: () => chain, range: async () => result };
    return chain;
  };
  const rows = [{ source: "ai", kind: "goal", subject: null, content: "11 月期中考试", evidence: [], created_at: "x", updated_at: "x" }];
  const ok = setup({ getClient: () => ({ from: (table) => { assert.equal(table, "learning_memories"); return query({ data: rows, error: null }); } }) });
  const r = JSON.parse((await ok.h(event({ action: "exportMemories" }))).body);
  assert.deepEqual(r.records, rows);
  assert.deepEqual(calls, [["user_id", "owner"], ["status", "active"]]);
  const missing = setup({ getClient: () => ({ from: () => query({ data: null, error: { message: "relation does not exist" } }) }) });
  assert.deepEqual(JSON.parse((await missing.h(event({ action: "exportMemories" }))).body).records, []);
  const normal = setup({ readRestriction: async () => null });
  assert.equal((await normal.h(event({ action: "exportMemories" }))).statusCode, 403);
});
test("普通账号不能使用封禁账号的注销通道", async () => {
  const s = setup({ readRestriction: async () => null });
  assert.equal(
    (await s.h(event({ action: "delete", confirmation: "永久删除我的账号" })))
      .statusCode,
    403,
  );
  assert.equal(s.deleted.length, 0);
});
test("90天清理后的线上资料不能继续导出", async () => {
  const s = setup({
    readRestriction: async () => ({
      ...banned,
      purged_at: "2026-12-08T00:00:00Z",
    }),
  });
  assert.equal((await s.h(event({ action: "export" }))).statusCode, 410);
});
test("封禁账号导出不受套餐限制，但查询严格限定自己的资料", async () => {
  let owner;
  const q = {
    select() {
      return this;
    },
    eq(k, v) {
      if (k === "user_id") owner = v;
      return this;
    },
    order() {
      return this;
    },
    range: async () => ({ data: [], error: null }),
  };
  const s = setup({ getClient: () => ({ from: () => q }) });
  assert.equal(
    (await s.h(event({ action: "export", userId: "other" }))).statusCode,
    200,
  );
  assert.equal(owner, "owner");
});
test("注销先清理私有文件，再硬删除Auth账号；存储出错不谎报成功", async () => {
  const listCounts = new Map();
  const calls = [];
  const client = {
    from: (table) => ({
      select() {
        return this;
      },
      eq() {
        return this;
      },
      range: async () => ({
        data: table === "wrong_book_image_objects"
          ? [{ object_path: "owner/entry-a--image-a.jpg" }]
          : [],
        error: null,
      }),
      maybeSingle: async () => ({ data: null, error: null }),
    }),
    rpc: async () => ({ data: 1, error: null }),
    storage: {
      from: (bucket) => ({
        list: async () => ({
          data: (listCounts.get(bucket) || 0) > 0
            ? []
            : [{ name: bucket === "payment-proofs" ? "order-a" : "entry-a--image-a.jpg" }],
          error: null,
        }),
        remove: async (paths) => {
          listCounts.set(bucket, (listCounts.get(bucket) || 0) + 1);
          calls.push(paths);
          return { error: null };
        },
      }),
    },
    auth: {
      admin: {
        deleteUser: async (id, soft) => {
          calls.push({ id, soft });
          return { error: null };
        },
      },
    },
  };
  await deleteOwnedAccount(client, "owner");
  assert.deepEqual(calls, [
    ["owner/order-a"],
    ["owner/entry-a--image-a.jpg"],
    { id: "owner", soft: false },
  ]);
  client.storage.from = () => ({
    list: async () => ({ data: null, error: { message: "network failed" } }),
  });
  await assert.rejects(() => deleteOwnedAccount(client, "owner"));
  assert.equal(calls.length, 3);
});

}
