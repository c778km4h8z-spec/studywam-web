import test from "node:test";
import assert from "node:assert/strict";
import {
  createUsageHandler,
  entitlementResult,
} from "../cloudflare/compat/check-usage.js";
import { createCheckUsageHandler } from "../cloudflare/api/handlers/check-usage.ts";
import { entitlementResult as apiEntitlementResult } from "../cloudflare/api/entitlement.ts";
import { PRODUCT_MODES } from "../shared/productMode.ts";

const subscriptionMode = async () => "subscriptions";

function bodyOf(response) {
  return JSON.parse(response.body);
}

function request(peek = false, modelKey = "default") {
  return {
    httpMethod: "POST",
    headers: { authorization: "Bearer user-token" },
    body: JSON.stringify({ peek, modelKey }),
  };
}

test("账号用量查询和消耗返回可扩展的权益模式", async () => {
  const entitlement = {
    free_limit: 5,
    used_count: 2,
    unlocked: false,
    plan_key: "free",
    quota_limit: 3,
    quota_used: 2,
    model_usage: {},
  };
  const client = {
    from(table) {
      if (table === "payment_orders") {
        return {
          select() { return this; },
          eq() { return this; },
          not() { return this; },
          limit() { return this; },
          async maybeSingle() { return { data: null, error: null }; },
        };
      }
      assert.equal(table, "usage_entitlements");
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: entitlement, error: null }; },
      };
    },
    rpc(name, payload) {
      if (name === "max_gift_project_entitlement") {
        assert.deepEqual(payload, { p_user: "11111111-1111-4111-8111-111111111111" });
        return { abortSignal: async () => ({ data: entitlement, error: null }) };
      }
      assert.equal(name, "consume_subscription_usage");
      assert.equal(payload.target_user_id, "11111111-1111-4111-8111-111111111111");
      assert.equal(payload.requested_model, "default");
      assert.equal(payload.usage_weight, 1);
      return Promise.resolve({
        data: [{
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
        }],
        error: null,
      });
    },
  };
  const handler = createUsageHandler({
    getClient: () => client,
    requireUser: async () => ({ id: "11111111-1111-4111-8111-111111111111" }),
    unlimitedMode: false,
    getProductMode: subscriptionMode,
  });

  const peeked = bodyOf(await handler(request(true)));
  assert.equal(peeked.ok, true);
  assert.equal(peeked.accessMode, "free");
  assert.equal(peeked.planKey, "free");
  assert.equal(peeked.quotaLimit, 3);
  assert.equal(peeked.quotaUsed, 2);
  assert.equal(peeked.remaining, 1);
  assert.deepEqual(peeked.allowedModels, ["default"]);
  assert.equal(peeked.features.batchCheck, true);
  assert.equal(peeked.features.wrongBook, false);
  assert.equal(peeked.canUploadImages, true);

  const consumed = bodyOf(await handler(request(false)));
  assert.equal(consumed.accessMode, "free");
  assert.equal(consumed.quotaUsed, 3);
  assert.equal(consumed.remaining, 0);
});

test("paid peek 在额度耗尽时复用已完成的 pending order 查询", async () => {
  let paymentOrderReads = 0;
  const client = {
    from(table) {
      if (table === "payment_orders") {
        paymentOrderReads += 1;
        return {
          select() { return this; },
          eq() { return this; },
          not() { return this; },
          limit() { return this; },
          async maybeSingle() { return { data: null, error: null }; },
        };
      }
      assert.equal(table, "usage_entitlements");
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
          return {
            data: {
              free_limit: 3,
              used_count: 3,
              unlocked: false,
              plan_key: "free",
              quota_limit: 3,
              quota_used: 3,
              model_usage: {},
            },
            error: null,
          };
        },
      };
    },
  };
  const handler = createUsageHandler({
    getClient: () => client,
    requireUser: async () => ({ id: "11111111-1111-4111-8111-111111111111" }),
    unlimitedMode: false,
    getProductMode: subscriptionMode,
  });

  const result = bodyOf(await handler(request(true)));
  assert.equal(result.reason, "quota_exhausted");
  assert.equal(paymentOrderReads, 1);
});

test("模型未授权时优先返回 model_locked，不被冲突的 quota reason 覆盖", () => {
  const result = entitlementResult(
    {
      plan_key: "free",
      quota_limit: 3,
      quota_used: 0,
      model_allowed: false,
      reason: "quota_exhausted",
    },
    { modelKey: "sonnet" },
  );

  assert.equal(result.ok, false);
  assert.equal(result.modelAllowed, false);
  assert.equal(result.reason, "model_locked");
});

test("首次订阅预支期间展示目标套餐功能但仍只有统一 AI 入口", async () => {
  const pendingOrder = {
    order_id: "MSC-260831-ABC123",
    status: "pending_review",
    plan_key: "pro",
    payment_kind: "new",
    advance_tier: "new",
    expires_at: "2099-01-01T00:00:00.000Z",
  };
  const entitlement = {
    free_limit: 3,
    used_count: 2,
    unlocked: false,
    plan_key: "free",
    quota_limit: 13,
    quota_used: 2,
    model_usage: {},
    period_ends_at: null,
  };
  const client = {
    from(table) {
      if (table === "payment_orders") {
        return {
          select() { return this; },
          eq() { return this; },
          not() { return this; },
          limit() { return this; },
          async maybeSingle() { return { data: pendingOrder, error: null }; },
        };
      }
      assert.equal(table, "usage_entitlements");
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: entitlement, error: null }; },
      };
    },
  };
  const handler = createUsageHandler({
    getClient: () => client,
    requireUser: async () => ({ id: "11111111-1111-4111-8111-111111111111" }),
    unlimitedMode: false,
    getProductMode: subscriptionMode,
  });

  const result = bodyOf(await handler(request(true, "default")));
  assert.equal(result.planKey, "pro");
  assert.equal(result.accessMode, "subscription");
  assert.deepEqual(result.allowedModels, ["default"]);
  assert.equal(result.features.wrongBook, true);
  assert.equal(result.canUploadImages, true);
  assert.equal(result.quotaLimit, 13);
  assert.equal(result.quotaUsed, 2);
  assert.equal(result.modelAllowed, true);
  assert.equal(result.basePlanKey, "free");
  assert.equal(result.effectivePlanKey, "pro");
  assert.equal(result.pendingAdvanceApplied, true);
  assert.deepEqual(Object.keys(result.modelAvailability), ["default"]);
});

test("pending Max 不会重新开放旧顶配模型入口", async () => {
  const pendingOrder = {
    order_id: "MSC-260831-MAX123",
    status: "pending_review",
    plan_key: "max",
    payment_kind: "new",
    advance_tier: "new",
    expires_at: "2099-01-01T00:00:00.000Z",
  };
  const entitlement = {
    free_limit: 3,
    used_count: 0,
    unlocked: false,
    plan_key: "free",
    quota_limit: 13,
    quota_used: 0,
    topup_balance: 0,
    model_usage: {},
    period_ends_at: null,
  };
  const client = {
    from(table) {
      if (table === "payment_orders") {
        return {
          select() { return this; },
          eq() { return this; },
          not() { return this; },
          limit() { return this; },
          async maybeSingle() { return { data: pendingOrder, error: null }; },
        };
      }
      assert.equal(table, "usage_entitlements");
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: entitlement, error: null }; },
      };
    },
  };
  const handler = createUsageHandler({
    getClient: () => client,
    requireUser: async () => ({ id: "11111111-1111-4111-8111-111111111111" }),
    unlimitedMode: false,
    getProductMode: subscriptionMode,
  });

  const response = await handler(request(true, "fable"));
  const result = bodyOf(response);
  assert.equal(response.statusCode, 400);
  assert.equal(result.reason, "invalid_model_key");
});

test("v2 returning 预支订单也只返回统一 AI 入口", async () => {
  const entitlement = {
    free_limit: 3,
    used_count: 0,
    unlocked: false,
    plan_key: "free",
    quota_limit: 33,
    quota_used: 0,
    advance_model_access: true,
    model_usage: {},
  };
  const client = {
    from(table) {
      if (table === "payment_orders") {
        return {
          select() { return this; },
          eq() { return this; },
          not() { return this; },
          limit() { return this; },
          async maybeSingle() {
            return {
              data: {
                order_id: "legacy-returning-order",
                status: "pending_review",
                payment_kind: "legacy",
                advance_tier: "returning",
                expires_at: "2099-01-01T00:00:00.000Z",
              },
              error: null,
            };
          },
        };
      }
      assert.equal(table, "usage_entitlements");
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: entitlement, error: null }; },
      };
    },
  };
  const handler = createUsageHandler({
    getClient: () => client,
    requireUser: async () => ({ id: "11111111-1111-4111-8111-111111111111" }),
    unlimitedMode: false,
    getProductMode: subscriptionMode,
  });

  const result = bodyOf(await handler(request(true, "default")));
  assert.equal(result.planKey, "free");
  assert.deepEqual(result.allowedModels, ["default"]);
  assert.equal(result.modelAllowed, true);
});

test("扣次成功后补充查询失败仍返回 200 基础结果，且只扣一次", async () => {
  const now = new Date("2026-10-20T00:00:00.000Z");
  const row = {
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
  let deductions = 0;
  const client = {
    from(table) {
      if (table === "app_settings") {
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() { return { data: null, error: null }; },
        };
      }
      // Enrichment reads after the deduction fail (notebook study access lookup).
      throw new Error("enrichment read failed");
    },
    async rpc(name) {
      assert.equal(name, "consume_subscription_usage");
      deductions += 1;
      return { data: [row], error: null };
    },
  };
  const handler = createCheckUsageHandler({
    getClient: () => client,
    requireUser: async () => ({ id: "11111111-1111-4111-8111-111111111111" }),
    now: () => now,
  });
  const usageRequest = new Request("https://app.test/api/check-usage", {
    method: "POST",
    body: JSON.stringify({ peek: false, modelKey: "default" }),
  });

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args); };
  let response;
  try {
    response = await handler(usageRequest, { NOTEBOOK_STUDY_ENABLED: "true" });
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(response.status, 200);
  const expected = JSON.parse(JSON.stringify(apiEntitlementResult(row, {
    modelKey: "default",
    productMode: PRODUCT_MODES.subscriptions,
    now,
  })));
  assert.deepEqual(await response.json(), expected);
  assert.equal(deductions, 1);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0][0], "check_usage_enrichment_failed");
  assert.deepEqual(warnings[0][1], { errorName: "Error" });
});

test("额度耗尽时，已过期的预付单不返回 advance_pending_exhausted，未过期的仍返回", async () => {
  const now = new Date("2026-10-20T00:00:00.000Z");
  const exhaustedEntitlement = {
    free_limit: 3,
    used_count: 3,
    unlocked: false,
    plan_key: "free",
    quota_limit: 3,
    quota_used: 3,
    model_usage: {},
  };
  const peekWithPendingOrder = async (expiresAt) => {
    const client = {
      from(table) {
        if (table === "app_settings") {
          return {
            select() { return this; },
            eq() { return this; },
            async maybeSingle() { return { data: null, error: null }; },
          };
        }
        if (table === "payment_orders") {
          return {
            select() { return this; },
            eq() { return this; },
            not() { return this; },
            limit() { return this; },
            async maybeSingle() {
              return {
                data: {
                  order_id: "advance-order",
                  status: "pending_review",
                  plan_key: "plus",
                  payment_kind: "new",
                  advance_tier: "new",
                  expires_at: expiresAt,
                },
                error: null,
              };
            },
          };
        }
        assert.equal(table, "usage_entitlements");
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() { return { data: exhaustedEntitlement, error: null }; },
        };
      },
    };
    const handler = createCheckUsageHandler({
      getClient: () => client,
      requireUser: async () => ({ id: "11111111-1111-4111-8111-111111111111" }),
      now: () => now,
    });
    const peekRequest = new Request("https://app.test/api/check-usage", {
      method: "POST",
      body: JSON.stringify({ peek: true, modelKey: "default" }),
    });
    const response = await handler(peekRequest, {});
    assert.equal(response.status, 200);
    return response.json();
  };

  const expired = await peekWithPendingOrder("2026-10-19T00:00:00.000Z");
  assert.notEqual(expired.reason, "advance_pending_exhausted");

  const active = await peekWithPendingOrder("2026-10-21T00:00:00.000Z");
  assert.equal(active.reason, "advance_pending_exhausted");
});
