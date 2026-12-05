import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadEffectiveEntitlement } from "../cloudflare/compat/_lib/effective-entitlement.ts";
import { planForKey } from "../shared/billing.ts";

const userId = "11111111-1111-4111-8111-111111111111";
const now = new Date("2026-10-24T12:00:00.000Z");

function readClient(row: Record<string, unknown> | null, projected: Record<string, unknown> | null) {
  const calls: string[] = [];
  let projectionAborted = false;
  const client = {
    from(table: string) {
      const query = {
        select() { return query; }, eq() { return query; }, not() { return query; },
        limit() { return query; }, abortSignal() { return query; },
        async maybeSingle() { return { data: table === "usage_entitlements" ? row : null, error: null }; },
      };
      return query;
    },
    rpc(name: string, args: unknown) {
      calls.push(name);
      assert.deepEqual(args, { p_user: userId });
      return {
        async abortSignal(signal: AbortSignal) {
          signal.addEventListener("abort", () => { projectionAborted = true; }, { once: true });
          return { data: projected, error: null };
        },
      };
    },
  };
  return { client: client as unknown as SupabaseClient, calls, projectionAborted: () => projectionAborted };
}

test("Free reads current five-hour projection after cached quota is exhausted", async () => {
  const projected = { plan_key: "free", quota_limit: 20, quota_used: 4, topup_balance: 0 };
  const fixture = readClient({ ...projected, quota_used: 20, period_ends_at: "2026-11-01T00:00:00Z" }, projected);
  const result = await loadEffectiveEntitlement(fixture.client, userId, { now });
  assert.deepEqual(fixture.calls, ["max_gift_project_entitlement"]);
  assert.equal(result.quotaLimit, 20);
  assert.equal(result.quotaUsed, 4);
  assert.equal(result.remaining, 16);
  assert.equal(result.row?.quota_used, 4);
  assert.equal(fixture.projectionAborted(), true);
});

test("expired paid row uses Free window projection", async () => {
  const projected = { plan_key: "free", quota_limit: 20, quota_used: 6, period_ends_at: null };
  const fixture = readClient({ plan_key: "max", quota_limit: 3000, quota_used: 3000,
    period_ends_at: "2026-10-23T00:00:00Z" }, projected);
  const result = await loadEffectiveEntitlement(fixture.client, userId, { now });
  assert.equal(result.basePlanKey, "free");
  assert.equal(result.remaining, 14);
  assert.deepEqual(fixture.calls, ["max_gift_project_entitlement"]);
});

test("missing entitlement asks projection and resolves a Free bootstrap row", async () => {
  const fixture = readClient(null, { plan_key: "free", quota_limit: 20, quota_used: 0 });
  const result = await loadEffectiveEntitlement(fixture.client, userId, { now });
  assert.equal(result.remaining, 20);
  assert.deepEqual(fixture.calls, ["max_gift_project_entitlement"]);
});

test("active paid entitlement avoids Free projection", async () => {
  const fixture = readClient({ plan_key: "max", quota_limit: 3000, quota_used: 900,
    period_ends_at: "2026-11-23T00:00:00Z" }, null);
  const result = await loadEffectiveEntitlement(fixture.client, userId, { now });
  assert.equal(result.remaining, 2100);
  assert.deepEqual(fixture.calls, []);
});

test("projection failures do not authorize from a stale Free row", async () => {
  const fixture = readClient({ plan_key: "free", quota_limit: 20, quota_used: 20 }, null);
  await assert.rejects(() => loadEffectiveEntitlement(fixture.client, userId, { now }),
    /entitlement_projection_unavailable/);
  assert.deepEqual(fixture.calls, ["max_gift_project_entitlement"]);
});

test("projection RPC error is propagated instead of returning cached usage", async () => {
  const fixture = readClient({ plan_key: "free", quota_limit: 20, quota_used: 20 }, null);
  fixture.client.rpc = (() => ({
    abortSignal: async () => ({ data: null, error: new Error("projection_read_failed") }),
  })) as unknown as SupabaseClient["rpc"];
  await assert.rejects(() => loadEffectiveEntitlement(fixture.client, userId, { now }),
    /projection_read_failed/);
});

test("without an RPC, a missing entitlement uses the catalog Free bootstrap", async () => {
  const client = readClient(null, null).client;
  delete (client as unknown as { rpc?: unknown }).rpc;
  const result = await loadEffectiveEntitlement(client, userId, { now });
  assert.equal(result.quotaLimit, planForKey("free").quotaLimit);
  assert.equal(result.quotaUsed, 0);
});
