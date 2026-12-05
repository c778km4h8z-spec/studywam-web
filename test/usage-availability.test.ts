import test from "node:test";
import assert from "node:assert/strict";
import { normalizeUsageAvailability } from "../src/account/usageAvailability.ts";

const exhausted = (
  overrides: Record<string, unknown> = {},
  knownBalances?: { remaining?: boolean; topupBalance?: boolean },
) => normalizeUsageAvailability({
  usageState: "settled",
  quotaLimit: 5,
  remaining: 0,
  topupBalance: 0,
  ok: true,
  quotaAvailable: true,
  ...overrides,
}, knownBalances);

test("free account's last consumed use becomes unavailable even without usageState", () => {
  const result = exhausted({ usageState: undefined });
  assert.equal(result.ok, false);
  assert.equal(result.quotaAvailable, false);
  assert.equal(result.reason, "quota_exhausted");
});

test("settled period exhaustion is inferred while top-up balance remains available", () => {
  assert.deepEqual(exhausted({ topupBalance: 2 }), {
    usageState: "settled", quotaLimit: 5, remaining: 0, topupBalance: 2,
    ok: true, quotaAvailable: true,
  });
  const paid = exhausted({ quotaLimit: 20, remaining: 0 });
  assert.equal(paid.reason, "quota_exhausted");
});

test("reserved usage and unknown remaining or top-up balances do not predict exhaustion", () => {
  assert.equal(exhausted({ usageState: "reserved" }).ok, true);
  assert.equal(exhausted({ remaining: undefined }).ok, true);
  assert.equal(exhausted({ topupBalance: undefined }).ok, true);
  assert.equal(normalizeUsageAvailability({ quotaLimit: 5, remaining: 0, ok: true }).ok, true);
  assert.equal(exhausted({}, { remaining: false }).ok, true);
  assert.equal(exhausted({}, { topupBalance: false }).ok, true);
});

test("all-free and local-unlimited access bypass quota exhaustion", () => {
  assert.equal(exhausted({ productMode: "all_free" }).ok, true);
  assert.equal(exhausted({ accessMode: "local_unlimited" }).ok, true);
  assert.equal(exhausted({ quotaLimit: null }).ok, true);
});

test("advance exhaustion keeps the pending-payment notice reason", () => {
  assert.equal(exhausted({ pendingAdvance: { id: "pending" } }).reason, "advance_pending_exhausted");
  assert.equal(exhausted({ pendingAdvanceApplied: true }).reason, "advance_pending_exhausted");
});

test("existing rejection reasons remain intact and restored quota is available", () => {
  const denied = normalizeUsageAvailability({ ok: false, quotaAvailable: true, reason: "model_locked" });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, "model_locked");
  const restored = normalizeUsageAvailability({ ok: true, quotaAvailable: true, reason: null, remaining: 1, topupBalance: 0 });
  assert.equal(restored.ok, true);
  assert.equal(restored.quotaAvailable, true);
});
