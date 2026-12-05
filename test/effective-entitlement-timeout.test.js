import test from "node:test";
import assert from "node:assert/strict";
import {
  EFFECTIVE_ENTITLEMENT_TIMEOUT_MS,
  loadEffectiveEntitlement,
} from "../cloudflare/compat/_lib/effective-entitlement.ts";

const USER_ID = "11111111-1111-4111-8111-111111111111";

function resolvedQuery(result) {
  const query = {
    select() { return query; },
    eq() { return query; },
    not() { return query; },
    limit() { return query; },
    maybeSingle: async () => ({ data: result, error: null }),
  };
  return query;
}

function hangingQuery() {
  const query = {
    select() { return query; },
    eq() { return query; },
    not() { return query; },
    limit() { return query; },
    abortSignal(signal) {
      signal.addEventListener("abort", () => {
        query.aborted = true;
      }, { once: true });
      return query;
    },
    maybeSingle: () => new Promise(() => {}),
    aborted: false,
  };
  return query;
}

test("usage_entitlements pending 时 loadEffectiveEntitlement 有限失败并返回 503", async () => {
  const usageQuery = hangingQuery();
  const paymentQuery = resolvedQuery(null);
  const timings = [];
  const client = {
    from(table) {
      return table === "usage_entitlements" ? usageQuery : paymentQuery;
    },
  };

  const startedAt = Date.now();
  await assert.rejects(
    () => loadEffectiveEntitlement(client, USER_ID, {
      timeoutMs: 20,
      onTiming: (stage, durationMs) => timings.push({ stage, durationMs }),
    }),
    (error) => error.statusCode === 503
      && error.reason === "auth_service_unavailable"
      && error.name === "TimeoutError"
  );

  assert.ok(Date.now() - startedAt < 500);
  assert.equal(usageQuery.aborted, true);
  assert.deepEqual(timings.map(({ stage }) => stage).sort(), [
    "pending advance order",
    "usage entitlement",
  ]);
  assert.equal(EFFECTIVE_ENTITLEMENT_TIMEOUT_MS, 10_000);
});

test("payment_orders pending 时 loadEffectiveEntitlement 有限失败并返回 503", async () => {
  const paymentQuery = hangingQuery();
  const usageQuery = resolvedQuery({
    unlocked: false,
    plan_key: "free",
    quota_limit: 3,
    quota_used: 0,
    model_usage: {},
  });
  const client = {
    from(table) {
      return table === "payment_orders" ? paymentQuery : usageQuery;
    },
  };

  await assert.rejects(
    () => loadEffectiveEntitlement(client, USER_ID, { timeoutMs: 20 }),
    (error) => error.statusCode === 503
      && error.reason === "auth_service_unavailable"
  );
  assert.equal(paymentQuery.aborted, true);
});
