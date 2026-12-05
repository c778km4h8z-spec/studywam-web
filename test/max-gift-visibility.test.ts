import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database } from "../shared/database.generated.ts";
import { createAppSettingsHandler } from "../cloudflare/compat/app-settings.ts";
import { readMaxGiftVisibility, writeMaxGiftVisibility } from "../cloudflare/compat/_lib/max-gift-visibility.ts";
import { createMaxGiftHandler } from "../cloudflare/api/handlers/max-gift.ts";

const post = (body: unknown) => ({ httpMethod: "POST", body: JSON.stringify(body) });
test("campaign visibility uses existing settings, defaults visible and preserves admin attribution", async () => {
  let row: { setting_value: unknown } | null = null;
  const client = { from: (table: string) => {
    assert.equal(table, "app_settings");
    const query = { select: () => query, eq: (_key: string, value: string) => {
      assert.equal(value, "max_gift_visibility"); return query;
    }, maybeSingle: async () => ({ data: row, error: null }), upsert: async (value: Record<string, unknown>) => {
      assert.equal(value.setting_key, "max_gift_visibility"); assert.equal(value.updated_by, "admin");
      row = { setting_value: value.setting_value }; return { error: null };
    } }; return query;
  } } as unknown as SupabaseClient<Database>;
  assert.equal(await readMaxGiftVisibility(client), true);
  for (const visible of [false, true]) {
    assert.equal(await writeMaxGiftVisibility(client, visible, "admin"), visible);
    assert.equal(await readMaxGiftVisibility(client), visible);
  }
});

test("only verified admins may read or change visibility, and values must be boolean", async () => {
  let stored = true; let writes = 0;
  const options = { getClient: () => ({} as SupabaseClient<Database>),
    getGiftVisibility: async () => stored,
    setGiftVisibility: async (_client: unknown, next: boolean, owner: string) => {
      assert.equal(owner, "verified-admin"); writes++; stored = next; return stored;
    } };
  const handler = createAppSettingsHandler({ ...options, requireAdmin: async () => ({ id: "verified-admin" }) });
  for (const visible of [false, true]) {
    const response = await handler(post({ action: "setMaxGiftVisibility", visible, userId: "forged" }));
    assert.equal(response.statusCode, 200); assert.equal(JSON.parse(response.body).visible, visible);
    assert.equal(JSON.parse((await handler(post({ action: "getMaxGiftVisibility" }))).body).visible, visible);
  }
  assert.equal((await handler(post({ action: "setMaxGiftVisibility", visible: "false" }))).statusCode, 400);
  const denied = createAppSettingsHandler({ ...options, requireAdmin: async () => { throw Object.assign(new Error("denied"), { statusCode: 403 }); } });
  for (const action of ["setMaxGiftVisibility", "getMaxGiftVisibility"]) assert.equal((await denied(post({ action, visible: false }))).statusCode, 403);
  assert.equal(writes, 2);
});

test("hidden campaign hides offers but leaves claimed benefits and the claim RPC unchanged", async () => {
  let status = "eligible"; let visible = false; const calls: string[] = [];
  const client = { rpc: async (name: string) => { calls.push(name); return { data: { status, endsAt: "2100-01-01" }, error: null }; } } as unknown as SupabaseClient;
  const handler = createMaxGiftHandler({ getClient: () => client, requireUser: async () => ({ id: "owner" } as User), getVisibility: async () => visible });
  const request = async (action: string) => (await handler(new Request("https://local/api/max-gift", { method: "POST", body: JSON.stringify({ action }) }), { ASSETS: { fetch: async () => new Response() } })).json();
  for (status of ["eligible", "busy", "ineligible"]) assert.equal((await request("status")).status, "unavailable");
  for (status of ["active", "claimed"]) assert.equal((await request("status")).status, status);
  status = "active"; assert.equal((await request("claim")).status, "active"); assert.equal(calls.at(-1), "claim_max_gift");
  visible = true; status = "eligible"; assert.equal((await request("status")).status, "eligible");
});
