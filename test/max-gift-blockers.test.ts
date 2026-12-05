import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createMaxGiftHandler } from "../cloudflare/api/handlers/max-gift.ts";

type Row = Record<string, any>;
function fixture({ failExpiry = false, study = [] as Row[], orders = [] as Row[] } = {}) {
  const calls: { name: string; args: Row }[] = [];
  let claimed = false;
  const client = {
    from(table: string) {
      let rows = table === "payment_orders" ? orders : study;
      const query = {
        select: () => query, order: () => query, limit: () => query,
        eq: (key: string, value: unknown) => { rows = rows.filter(row => row[key] === value); return query; },
        in: (key: string, values: unknown[]) => { rows = rows.filter(row => values.includes(row[key])); return query; },
        lte: (key: string, value: string) => { rows = rows.filter(row => row[key] <= value); return query; },
        then: (resolve: (result: unknown) => unknown) => Promise.resolve(resolve({ data: rows, error: null })),
      };
      return query;
    },
    async rpc(name: string, args: Row) {
      calls.push({ name, args });
      if (name === "expire_payment_order") {
        if (failExpiry) return { data: null, error: { message: "expiry_failed" } };
        orders.find(row => row.order_id === args.p_order_id)!.status = "expired";
        return { data: {}, error: null };
      }
      if (name === "release_expired_deepseek_reservations") {
        study.filter(row => row.user_id === args.target_user_id && row.status === "reserved" && row.expires_at < new Date().toISOString()).forEach(row => row.status = "released");
        return { data: 1, error: null };
      }
      const busy = [...orders, ...study].some(row => row.user_id === args.p_user && ["created", "pending_review", "approved", "code_issued", "reserved", "provider_started", "provider_completed"].includes(row.status));
      if (!busy && name === "claim_max_gift") claimed = true;
      return { data: { status: claimed ? "active" : busy ? "busy" : "eligible" }, error: null };
    },
  } as unknown as SupabaseClient;
  const handler = createMaxGiftHandler({ getClient: () => client, getVisibility: async () => true, requireUser: async () => ({ id: "owner" } as User) });
  const request = (action: string) => handler(new Request("https://local/api/max-gift", { method: "POST", body: JSON.stringify({ action, userId: "other" }) }), { ASSETS: { fetch: async () => new Response() } });
  return { calls, request, orders, study };
}
const past = "2020-01-01T00:00:00Z", future = "2100-01-01T00:00:00Z";

test("gift clears only the owner's expired work via existing RPCs, then rechecks the claim", async () => {
  const f = fixture({ orders: [
    { user_id: "owner", order_id: "expired-order", status: "pending_review", expires_at: past },
    { user_id: "other", order_id: "other-order", status: "pending_review", expires_at: past },
  ], study: [{ user_id: "owner", status: "reserved", expires_at: past }] });
  assert.equal((await (await f.request("claim")).json() as Row).status, "active");
  const expired = f.calls.filter(call => call.name === "expire_payment_order");
  assert.equal(expired.length, 1);
  assert.equal(expired[0].args.p_order_id, "expired-order");
  assert.equal(expired[0].args.p_operation_id, createHash("sha256").update("system:expire:expired-order").digest("hex"));
  assert.equal(f.orders[1].status, "pending_review");
  assert.ok(f.calls.filter(call => call.name === "claim_max_gift").every(call => call.args.p_user === "owner"));
});

test("gift returns specific private blockers and retains started calls and unexpired orders", async () => {
  const f = fixture({ study: [
    { user_id: "owner", status: "provider_started", created_at: past, expires_at: past, metadata: { prompt: "private" } },
    { user_id: "owner", status: "provider_completed", created_at: past, expires_at: past },
    { user_id: "other", status: "provider_started", created_at: past },
  ], orders: [{ user_id: "owner", order_id: "pending", status: "code_issued", expires_at: future }] });
  const result = await (await f.request("status")).json() as Row;
  assert.equal(result.status, "busy");
  assert.deepEqual(result.blockers, [
    { kind: "study", state: "provider_started", count: 1, needsHelp: true },
    { kind: "study", state: "provider_completed", count: 1, needsHelp: true },
    { kind: "order", orderId: "pending", state: "code_issued" },
  ]);
  assert.equal(f.calls.some(call => call.name === "expire_payment_order"), false);
  assert.equal(f.calls.some(call => call.name === "claim_max_gift"), false);
  assert.doesNotMatch(JSON.stringify(result), /private|metadata|other/);
});

test("failed expiry never grants a gift or bypasses the blocked state", async () => {
  const f = fixture({ failExpiry: true, orders: [{ user_id: "owner", order_id: "pending", status: "created", expires_at: past }] });
  assert.equal((await f.request("claim")).status, 503);
  assert.equal(f.orders[0].status, "created");
  assert.equal(f.calls.filter(call => call.name === "claim_max_gift").length, 1);
});
