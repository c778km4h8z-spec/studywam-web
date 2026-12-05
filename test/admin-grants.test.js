import test from "node:test";
import assert from "node:assert/strict";
import { createCommunityHandler } from "../cloudflare/compat/community.ts";

const userId = "33333333-3333-4333-8333-333333333333";
const grantId = "44444444-4444-4444-8444-444444444444";
const event = (b) => ({
  httpMethod: "POST",
  body: JSON.stringify(
    ["grantCredits", "grantPlan"].includes(b.action) ? { grantId, ...b } : b,
  ),
});

const FREE = {
  plan_key: "free",
  unlocked: false,
  quota_limit: 3,
  quota_used: 0,
  topup_balance: 0,
  period_ends_at: null,
};
const active = (plan, quotaLimit, quotaUsed) => ({
  plan_key: plan,
  unlocked: false,
  quota_limit: quotaLimit,
  quota_used: quotaUsed,
  topup_balance: 0,
  period_ends_at: "2026-09-20T00:00:00.000Z",
});

function fixture({ entitlement = FREE, ...overrides } = {}) {
  const calls = { rpc: [], inserts: [], updates: [], plans: [] };
  const table = (name) => {
    const q = {
      select: () => q,
      eq: () => q,
      order: () => q,
      limit: async () =>
        name === "admin_grants" && overrides.grantsError
          ? { data: null, error: overrides.grantsError }
          : { data: [], error: null },
      insert(values) {
        calls.inserts.push({ table: name, values });
        return q;
      },
      update(values) {
        calls.updates.push({ table: name, values });
        return q;
      },
      maybeSingle: async () => ({
        data: name === "admin_grants" ? { id: "grant-1" } : entitlement,
        error: null,
      }),
      then: (resolve) => resolve({ data: null, error: null }),
    };
    return q;
  };
  const client = {
    from: table,
    rpc: async (name, args) => {
      calls.rpc.push({ name, args });
      if (name === "apply_admin_entitlement_grant") {
        if (overrides.grantError) return { data: null, error: overrides.grantError };
        return {
          data: {
            mode: args.p_grant_mode,
            topupBalance: 160,
            replayed: overrides.replayed === true,
          },
          error: null,
        };
      }
      return { data: 160, error: null };
    },
  };
  const handler = createCommunityHandler({
    getClient: () => client,
    requireAdmin: async () => ({ id: "admin-1" }),
    now: () => new Date("2026-09-08T10:00:00Z"),
    ...overrides,
  });
  return { handler, calls, client };
}

test("发放额度只调用 exactly-once 管理员 grant RPC", async () => {
  const s = fixture();
  const response = await s.handler(
    event({ action: "grantCredits", userId, amount: 60, note: "补偿一次失败的请求" }),
  );
  assert.equal(response.statusCode, 200);
  assert.equal(s.calls.rpc.length, 1);
  assert.equal(s.calls.rpc[0].name, "apply_admin_entitlement_grant");
  assert.equal(s.calls.rpc[0].args.p_grant_id, grantId);
  assert.equal(s.calls.rpc[0].args.p_kind, "credits");
  assert.equal(s.calls.rpc[0].args.p_amount, 60);
  assert.equal(s.calls.inserts.length, 0);
  assert.equal(s.calls.updates.length, 0);
  assert.equal(JSON.parse(response.body).topupBalance, 160);
});

test("开通订阅也走同一个 exactly-once 管理员 grant RPC", async () => {
  const s = fixture();
  const response = await s.handler(
    event({ action: "grantPlan", userId, planKey: "pro" }),
  );
  assert.equal(response.statusCode, 200);
  assert.equal(s.calls.rpc.length, 1);
  assert.equal(s.calls.rpc[0].name, "apply_admin_entitlement_grant");
  assert.equal(s.calls.rpc[0].args.p_plan_key, "pro");
  assert.equal(s.calls.rpc[0].args.p_grant_mode, "upgrade");
});

test("同一 grantId 的数据库重放结果不会触发第二条服务端 mutation", async () => {
  const s = fixture({ replayed: true });
  const response = await s.handler(
    event({ action: "grantCredits", userId, amount: 60, note: "lost response retry" }),
  );
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).replayed, true);
  assert.equal(s.calls.rpc.length, 1);
  assert.equal(s.calls.inserts.length, 0);
  assert.equal(s.calls.updates.length, 0);
});

test("管理员发放必须携带稳定 grantId", async () => {
  const s = fixture();
  const response = await s.handler(
    event({ action: "grantCredits", grantId: undefined, userId, amount: 60 }),
  );
  assert.equal(response.statusCode, 400);
  assert.equal(JSON.parse(response.body).reason, "grant_id_required");
  assert.equal(s.calls.rpc.length, 0);
});

test("额度和套餐都要校验，非法输入不留痕也不发放", async () => {
  for (const body of [
    { action: "grantCredits", userId, amount: 0 },
    { action: "grantCredits", userId, amount: -5 },
    { action: "grantCredits", userId, amount: 1.5 },
    { action: "grantCredits", userId, amount: 999999 },
    { action: "grantCredits", userId: "not-a-uuid", amount: 10 },
    // free 和 lifetime 不能这样发：一个没意义，一个是不可逆的永久权益
    { action: "grantPlan", userId, planKey: "free" },
    { action: "grantPlan", userId, planKey: "lifetime" },
    { action: "grantPlan", userId },
  ]) {
    const s = fixture();
    const response = await s.handler(event(body));
    assert.equal(response.statusCode, 400, JSON.stringify(body));
    assert.equal(s.calls.inserts.length, 0, JSON.stringify(body));
    assert.equal(s.calls.rpc.length, 0, JSON.stringify(body));
    assert.equal(s.calls.plans.length, 0, JSON.stringify(body));
  }
});

test("原子发放 RPC 失败时服务端不再尝试任何第二步 mutation", async () => {
  const s = fixture({
    grantError: { message: "database unavailable" },
  });
  const response = await s.handler(
    event({ action: "grantPlan", userId, planKey: "max" }),
  );
  assert.equal(response.statusCode, 503);
  assert.equal(JSON.parse(response.body).reason, "feature_storage_unavailable");
  assert.equal(s.calls.inserts.length, 0);
  assert.equal(s.calls.updates.length, 0);
});

test("非管理员不能发放", async () => {
  const s = fixture({
    requireAdmin: async () => {
      throw Object.assign(new Error("这个账号没有管理员权限"), {
        statusCode: 403,
        reason: "admin_required",
      });
    },
  });
  const response = await s.handler(
    event({ action: "grantCredits", userId, amount: 100 }),
  );
  assert.equal(response.statusCode, 403);
  assert.equal(s.calls.inserts.length, 0);
  assert.equal(s.calls.rpc.length, 0);
});

test("查找账号会一并带回当前权益和发放记录，便于发放前核对", async () => {
  const s = fixture();
  const response = await s.handler(
    event({ action: "lookup", query: "someone@example.com" }),
  );
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.ok("entitlement" in body);
  assert.ok("grants" in body);
});

test("给永久权益账号发月度套餐会被拒绝，不留痕", async () => {
  const s = fixture({ entitlement: { ...FREE, unlocked: true } });
  const response = await s.handler(
    event({ action: "grantPlan", userId, planKey: "pro" }),
  );
  assert.equal(response.statusCode, 409);
  assert.equal(JSON.parse(response.body).reason, "lifetime_protected");
  assert.equal(s.calls.inserts.length, 0);
  assert.equal(s.calls.rpc.length, 0);
});

test("降级必须再确认一次，未确认时什么都不做", async () => {
  const s = fixture({ entitlement: active("max", 1000, 400) });
  const response = await s.handler(
    event({ action: "grantPlan", userId, planKey: "plus" }),
  );
  assert.equal(response.statusCode, 409);
  assert.equal(JSON.parse(response.body).reason, "downgrade_requires_confirm");
  assert.equal(s.calls.inserts.length, 0);
  assert.equal(s.calls.rpc.length, 0);
});

test("确认降级后把已用额度收敛到新上限，避免剩余变成负数", async () => {
  const s = fixture({ entitlement: active("max", 1000, 400) });
  const response = await s.handler(
    event({ action: "grantPlan", userId, planKey: "plus", allowDowngrade: true }),
  );
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).mode, "downgrade");
  assert.equal(s.calls.rpc.length, 1);
  assert.equal(s.calls.rpc[0].args.p_grant_mode, "downgrade");
  assert.equal(s.calls.rpc[0].args.p_quota_limit, 200);
});

test("已用额度没超过新上限时不动它", async () => {
  const s = fixture({ entitlement: active("max", 1000, 40) });
  await s.handler(
    event({ action: "grantPlan", userId, planKey: "plus", allowDowngrade: true }),
  );
  assert.equal(s.calls.rpc[0].args.p_grant_mode, "downgrade");
});

test("同档再发一次是续期 30 天：到期日后推 30 天并按新周期清零", async () => {
  const s = fixture({ entitlement: active("plus", 200, 90) });
  const response = await s.handler(
    event({ action: "grantPlan", userId, planKey: "plus" }),
  );
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).mode, "renew");
  const renew = s.calls.rpc[0].args;
  assert.equal(renew.p_plan_key, "plus");
  assert.equal(renew.p_grant_mode, "renew");
  assert.equal(renew.p_quota_limit, 200);
  assert.equal(
    renew.p_period_ends_at,
    new Date("2026-10-20T00:00:00.000Z").toISOString(),
  );
});

test("套餐过期的账号再发同一档算升级，走正常发放", async () => {
  const s = fixture({
    entitlement: {
      ...active("plus", 100, 90),
      period_ends_at: "2026-08-01T00:00:00.000Z",
    },
  });
  const response = await s.handler(
    event({ action: "grantPlan", userId, planKey: "plus" }),
  );
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).mode, "upgrade");
  assert.equal(s.calls.rpc[0].args.p_grant_mode, "upgrade");
});

test("发放记录表还没建时，查找账号仍然可用，并说明缺的是哪一块", async () => {
  const s = fixture({
    grantsError: { code: "42P01", message: 'relation "admin_grants" does not exist' },
  });
  s.client.rpc = async () => ({
    data: [{ user_id: userId, email: "a@b.com", banned: false, reason: null }],
    error: null,
  });
  const response = await s.handler(event({ action: "lookup", query: "a@b.com" }));
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.accounts.length, 1);
  assert.match(body.warnings.join(""), /supabase_admin_grants\.sql/);
});
