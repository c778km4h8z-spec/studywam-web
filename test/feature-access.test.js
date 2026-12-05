import test from "node:test";
import assert from "node:assert/strict";
import {
  assertStudyModeFeature,
  FeatureAccessError,
} from "../cloudflare/compat/_lib/feature-access.ts";
import {
  featureForStudyMode,
  STUDY_MODE_FEATURE_MAP,
} from "../shared/billing.ts";

const USER_ID = "11111111-1111-4111-8111-111111111111";

function queryResult(data, error = null) {
  const query = {
    select() { return query; },
    eq() { return query; },
    not() { return query; },
    limit() { return query; },
    async maybeSingle() { return { data, error }; },
  };
  return query;
}

function clientFor({ entitlement, pendingOrder = null, entitlementError = null } = {}) {
  return {
    from(table) {
      if (table === "usage_entitlements") return queryResult(entitlement, entitlementError);
      if (table === "payment_orders") return queryResult(pendingOrder);
      throw new Error(`unexpected table ${table}`);
    },
  };
}

test("所有学习 mode 都从同一张 mode-to-feature 映射取 feature", () => {
  assert.deepEqual(STUDY_MODE_FEATURE_MAP, {
    solve: "solve",
    explain: "explain",
    batch_check: "batchCheck",
    chat: "solve",
  });
  assert.equal(featureForStudyMode("EXPLAIN"), "explain");
  assert.equal(featureForStudyMode("unknown"), null);
});

test("free explain 仍被拒绝，但核心 AI 找错与 solve/chat 一样可用", async () => {
  const client = clientFor({
    entitlement: { user_id: USER_ID, plan_key: "free", unlocked: false, period_ends_at: null },
  });

  await assert.rejects(
    assertStudyModeFeature(client, USER_ID, "explain"),
    (error) => error instanceof FeatureAccessError
      && error.statusCode === 403
      && error.reason === "feature_locked"
      && error.feature === "explain",
  );
  await assert.doesNotReject(() => assertStudyModeFeature(client, USER_ID, "solve"));
  await assert.doesNotReject(() => assertStudyModeFeature(client, USER_ID, "chat"));
  const batchAccess = await assertStudyModeFeature(client, USER_ID, "batch_check");
  assert.equal(batchAccess.feature, "batchCheck");
  assert.equal(batchAccess.entitlement.features.batchCheck, true);
  assert.equal(batchAccess.entitlement.features.wrongBook, false);
});

test("付费套餐、有效预支订单和全免费模式保持可用", async () => {
  await assert.doesNotReject(() => assertStudyModeFeature(
    clientFor({ entitlement: { user_id: USER_ID, plan_key: "pro", unlocked: false, period_ends_at: "2099-01-01T00:00:00.000Z" } }),
    USER_ID,
    "explain",
  ));

  await assert.doesNotReject(() => assertStudyModeFeature(
    clientFor({
      entitlement: { user_id: USER_ID, plan_key: "free", unlocked: false, period_ends_at: null },
      pendingOrder: {
        status: "pending_review",
        payment_kind: "new",
        advance_tier: "new",
        plan_key: "pro",
        expires_at: "2099-01-01T00:00:00.000Z",
      },
    }),
    USER_ID,
    "explain",
  ));

  await assert.doesNotReject(() => assertStudyModeFeature(
    clientFor({ entitlement: { user_id: USER_ID, plan_key: "free", unlocked: false, period_ends_at: null } }),
    USER_ID,
    "explain",
    { productMode: "all_free" },
  ));
});

test("权益查询失败不被降级成 free，也不伪装成登录失效", async () => {
  await assert.rejects(
    assertStudyModeFeature(
      clientFor({ entitlement: null, entitlementError: { message: "temporary database error" } }),
      USER_ID,
      "explain",
    ),
    (error) => error instanceof FeatureAccessError
      && error.statusCode === 503
      && error.reason === "feature_access_unavailable",
  );
});
