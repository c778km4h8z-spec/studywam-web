import test from "node:test";
import assert from "node:assert/strict";
import { createCheckUsageHandler } from "../cloudflare/api/handlers/check-usage.ts";
import { entitlementResult as legacyEntitlementResult } from "../cloudflare/compat/check-usage.js";

const userA = "11111111-1111-4111-8111-111111111111";
const userB = "22222222-2222-4222-8222-222222222222";
const baseUrl = "https://studywam-candidate.example/api/check-usage";

function request(body, token = "token-a") {
  return new Request(baseUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

function rawRequest(body, token = "token-a") {
  return new Request(baseUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body,
  });
}

function readClient({
  entitlements = {},
  pendingOrders = {},
  productMode = "subscriptions",
  authThrow,
  invalidTokens = new Set(),
  restriction = null,
  restrictionError = null,
  productModeError = null,
  entitlementError = null,
  consumeResult = null,
} = {}) {
  const calls = {
    auth: [],
    accountRestrictions: [],
    productMode: 0,
    entitlements: [],
    pendingOrders: [],
    rpc: [],
  };

  const client = {
    calls,
    auth: {
      getUser: async (token) => {
        calls.auth.push(token);
        if (authThrow) throw authThrow;
        if (invalidTokens.has(token)) {
          return {
            data: { user: null },
            error: { code: "invalid_jwt", message: "invalid" },
          };
        }
        return {
          data: { user: { id: token === "token-b" ? userB : userA } },
          error: null,
        };
      },
    },
    rpc: (name, args) => {
      calls.rpc.push([name, args]);
      if (name === "max_gift_project_entitlement") {
        return { abortSignal: async () => ({ data: entitlements[args.p_user] || null, error: null }) };
      }
      if (!consumeResult) throw new Error("consume_subscription_usage must not run in peek");
      return Promise.resolve(consumeResult);
    },
  };

  client.from = (table) => {
    let userId = null;
    const query = {
      select() {
        return this;
      },
      eq(column, value) {
        if (column === "user_id") userId = value;
        return this;
      },
      not() {
        return this;
      },
      limit() {
        return this;
      },
      async maybeSingle() {
        if (table === "account_restrictions") {
          calls.accountRestrictions.push(userId);
          return { data: restriction, error: restrictionError };
        }
        if (table === "app_settings") {
          calls.productMode += 1;
          return {
            data: productModeError ? null : { setting_value: { mode: productMode } },
            error: productModeError,
          };
        }
        if (table === "usage_entitlements") {
          calls.entitlements.push(userId);
          return {
            data: entitlementError ? null : entitlements[userId] || null,
            error: entitlementError,
          };
        }
        assert.equal(table, "payment_orders");
        calls.pendingOrders.push(userId);
        return { data: pendingOrders[userId] || null, error: null };
      },
    };
    return query;
  };
  return client;
}

function env() {
  return {
    ASSETS: { fetch: async () => new Response("asset") },
    SUPABASE_URL: "https://supabase.example",
    SUPABASE_SECRET_KEY: "candidate-test-secret",
  };
}

async function read(response) {
  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    cacheControl: response.headers.get("cache-control"),
    body: await response.json(),
  };
}

const rowA = {
  free_limit: 5,
  used_count: 2,
  unlocked: false,
  plan_key: "free",
  quota_limit: 3,
  quota_used: 2,
  model_usage: {},
};

test("peek happy path matches the legacy entitlement response without consuming usage", async () => {
  const client = readClient({ entitlements: { [userA]: rowA } });
  const handler = createCheckUsageHandler({ getClient: () => client });
  const result = await read(await handler(request({ peek: true }), env()));
  const expected = legacyEntitlementResult(rowA, {
    pendingOrder: null,
    includePendingAdvance: true,
    productMode: "subscriptions",
  });

  assert.equal(result.status, 200);
  assert.equal(result.contentType, "application/json; charset=utf-8");
  assert.equal(result.cacheControl, "no-store");
  assert.deepEqual(result.body, expected);
  assert.deepEqual(client.calls.entitlements, [userA]);
  assert.deepEqual(client.calls.pendingOrders, [userA]);
  assert.deepEqual(client.calls.rpc, [["max_gift_project_entitlement", { p_user: userA }]]);
});

test("peek keeps pending first-subscription overlay read-only and ignores a spoofed userId", async () => {
  const pending = {
    order_id: "MSC-260831-ABC123",
    status: "pending_review",
    plan_key: "pro",
    payment_kind: "new",
    advance_tier: "new",
    expires_at: "2099-01-01T00:00:00.000Z",
  };
  const client = readClient({
    entitlements: {
      [userA]: { ...rowA, quota_limit: 13 },
    },
    pendingOrders: { [userA]: pending },
  });
  const handler = createCheckUsageHandler({ getClient: () => client });
  const result = await read(await handler(
    request({ peek: true, userId: userB }),
    env(),
  ));

  assert.equal(result.status, 200);
  assert.equal(result.body.effectivePlanKey, "pro");
  assert.equal(result.body.pendingAdvanceApplied, true);
  assert.deepEqual(client.calls.accountRestrictions, [userA]);
  assert.deepEqual(client.calls.entitlements, [userA]);
  assert.deepEqual(client.calls.pendingOrders, [userA]);
  assert.deepEqual(client.calls.rpc, [["max_gift_project_entitlement", { p_user: userA }]]);
});

test("two verified users stay isolated at the entitlement query boundary", async () => {
  const client = readClient({
    entitlements: {
      [userA]: { ...rowA, quota_used: 1 },
      [userB]: { ...rowA, quota_used: 3 },
    },
  });
  const handler = createCheckUsageHandler({ getClient: () => client });

  const a = await read(await handler(request({ peek: true }, "token-a"), env()));
  const b = await read(await handler(request({ peek: true }, "token-b"), env()));

  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.body.quotaUsed, 1);
  assert.equal(b.body.quotaUsed, 3);
  assert.deepEqual(client.calls.entitlements, [userA, userB]);
  assert.deepEqual(client.calls.pendingOrders, [userA, userB]);
  assert.deepEqual(client.calls.rpc, [
    ["max_gift_project_entitlement", { p_user: userA }],
    ["max_gift_project_entitlement", { p_user: userB }],
  ]);
});

test("non-peek consume action uses the verified account and preserves the billing RPC", async () => {
  const consumedRow = {
    ok: true,
    access_mode: "free",
    plan_key: "free",
    plan_label: "免费",
    quota_limit: 3,
    quota_used: 3,
    model_usage: { default: 1 },
    unlocked: false,
    remaining: 0,
    model_allowed: true,
  };
  const client = readClient({
    entitlements: { [userA]: rowA },
    consumeResult: { data: [consumedRow], error: null },
  });
  const handler = createCheckUsageHandler({ getClient: () => client });
  const result = await read(await handler(
    request({ peek: false, modelKey: "default", userId: userB }),
    env(),
  ));

  assert.equal(result.status, 200);
  assert.equal(result.body.quotaUsed, 3);
  assert.equal(result.body.remaining, 0);
  assert.deepEqual(client.calls.entitlements, []);
  assert.deepEqual(client.calls.pendingOrders, [userA]);
  assert.deepEqual(client.calls.rpc, [["consume_subscription_usage", {
    target_user_id: userA,
    requested_model: "default",
    usage_weight: 1,
  }]]);
});

test("missing, invalid, transient, and banned auth states preserve their HTTP contracts", async () => {
  const missing = createCheckUsageHandler({ getClient: () => readClient() });
  const missingResult = await read(await missing(request({ peek: true }, ""), env()));
  assert.equal(missingResult.status, 401);
  assert.deepEqual(missingResult.body, {
    error: "请先登录账号",
    reason: "auth_required",
  });

  const invalidClient = readClient({ invalidTokens: new Set(["invalid-token"]) });
  const invalid = createCheckUsageHandler({ getClient: () => invalidClient });
  const invalidResult = await read(await invalid(request({ peek: true }, "invalid-token"), env()));
  assert.equal(invalidResult.status, 401);
  assert.deepEqual(invalidResult.body, {
    error: "登录状态已经失效，请重新登录",
    reason: "invalid_session",
  });

  const transient = createCheckUsageHandler({
    getClient: () => readClient({
      authThrow: Object.assign(new Error("network"), { name: "AuthRetryableFetchError" }),
    }),
  });
  const transientResult = await read(await transient(request({ peek: true }), env()));
  assert.equal(transientResult.status, 503);
  assert.deepEqual(transientResult.body, {
    error: "账号服务暂时不可用，请稍后重试",
    reason: "auth_service_unavailable",
  });

  const banned = createCheckUsageHandler({
    getClient: () => readClient({ restriction: { reason: "违反使用政策" } }),
  });
  const bannedResult = await read(await banned(request({ peek: true }), env()));
  assert.equal(bannedResult.status, 403);
  assert.equal(bannedResult.body.reason, "account_banned");
});

test("peek validation and malformed JSON stay JSON and never call a consume RPC", async () => {
  const client = readClient({ entitlements: { [userA]: rowA } });
  const handler = createCheckUsageHandler({ getClient: () => client });
  const invalidModel = await read(await handler(
    request({ peek: true, modelKey: "sonnet" }),
    env(),
  ));
  assert.equal(invalidModel.status, 400);
  assert.deepEqual(invalidModel.body, {
    error: "不支持的 AI 请求类型",
    reason: "invalid_model_key",
  });

  const malformed = await read(await handler(rawRequest("{", "token-a"), env()));
  assert.equal(malformed.status, 500);
  assert.deepEqual(malformed.body, {
    error: "用量服务暂时不可用，请刷新重试",
    reason: "internal_error",
  });
  assert.deepEqual(client.calls.rpc, []);
});

test("Supabase dependency and unexpected errors are redacted", async () => {
  const dependency = createCheckUsageHandler({
    getClient: () => readClient({
      entitlementError: { message: "network unavailable" },
    }),
  });
  const dependencyResult = await read(await dependency(request({ peek: true }), env()));
  assert.equal(dependencyResult.status, 500);
  assert.deepEqual(dependencyResult.body, {
    error: "用量服务暂时不可用，请刷新重试",
    reason: "internal_error",
  });
  assert.doesNotMatch(JSON.stringify(dependencyResult.body), /network unavailable/);

  const unexpected = createCheckUsageHandler({
    getClient: () => {
      throw new Error("secret internal detail");
    },
  });
  const unexpectedResult = await read(await unexpected(request({ peek: true }), env()));
  assert.equal(unexpectedResult.status, 500);
  assert.deepEqual(unexpectedResult.body, {
    error: "用量服务暂时不可用，请刷新重试",
    reason: "internal_error",
  });
  assert.doesNotMatch(JSON.stringify(unexpectedResult.body), /secret internal detail|stack/i);
});

test("all-free product mode keeps entitlement read pure and bypasses user entitlement rows", async () => {
  const client = readClient({ productMode: "all_free" });
  const handler = createCheckUsageHandler({ getClient: () => client });
  const result = await read(await handler(request({ peek: true }), env()));

  assert.equal(result.status, 200);
  assert.equal(result.body.productMode, "all_free");
  assert.equal(result.body.accessMode, "site_free");
  assert.equal(result.body.ok, true);
  assert.deepEqual(client.calls.entitlements, []);
  assert.deepEqual(client.calls.pendingOrders, []);
  assert.deepEqual(client.calls.rpc, []);
});
