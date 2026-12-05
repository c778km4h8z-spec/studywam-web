import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAccountStatusHandler } from "../cloudflare/api/handlers/account-status.ts";
import { deleteOwnedAccount } from "../cloudflare/api/account-lifecycle.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import { ACCOUNT_DELETE_CONFIRMATION } from "../shared/accountDeletion.ts";

const request = (body: object) => new Request("https://example.invalid/api/account-status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
test("ordinary deletion requires explicit confirmation and uses only the remotely authenticated owner", async () => {
  const calls: string[] = [];
  const client = { auth: { getUser: async (token: string) => { assert.equal(token, "verified-token"); return { data: { user: { id: "owner" } }, error: null }; } } } as unknown as SupabaseClient;
  const handler = createAccountStatusHandler({ getClient: () => client, readRestriction: async () => null, deleteAccount: async (_client, owner) => { calls.push(owner); } });
  const send = (body: object, token = true) => { const r = request(body); if (token) r.headers.set("Authorization", "Bearer verified-token"); return handler(r, {} as CloudflareEnv); };
  assert.equal((await send({ action: "deleteSelf", confirmation: ACCOUNT_DELETE_CONFIRMATION }, false)).status, 401);
  assert.equal((await send({ action: "deleteSelf", confirmation: "yes" })).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await send({ action: "deleteSelf", confirmation: ACCOUNT_DELETE_CONFIRMATION, userId: "someone-else" })).status, 200);
  assert.deepEqual(calls, ["owner"]);
});

test("deletion freezes the account before sweeping every R2 prefix, then hard deletes; failures stop the chain", async () => {
  const calls: string[] = [];
  let fail = "";
  const bucket = (name: string) => ({ list: async ({ prefix }: { prefix: string }) => { calls.push(`${name}:${prefix}`); if (fail === name) throw new Error("offline"); return { objects: [{ key: `${prefix}image` }], truncated: false }; }, delete: async () => { calls.push(`remove:${name}`); } });
  const client = {
    from: () => { const query = { select: () => query, eq: () => query, range: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: fail === "admin" ? { user_id: "owner" } : null, error: null }) }; return query; },
    rpc: async (name: string) => { calls.push(name); return { data: null, error: fail === "migration" ? { message: "missing function" } : null }; },
    storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) },
    auth: { admin: { deleteUser: async (owner: string, soft: boolean) => { calls.push(`auth:${owner}:${soft}`); return { error: fail === "auth" ? new Error("failed") : null }; } } },
  } as unknown as SupabaseClient;
  const env = { R2_CONVERSATIONS: bucket("conversations"), R2_PAYMENT_PROOFS: bucket("proofs"), R2_WRONG_BOOK_IMAGES: bucket("images") } as unknown as CloudflareEnv;
  for (const failure of ["admin", "migration", "conversations", "auth", ""]) {
    fail = failure; calls.length = 0;
    if (failure) await assert.rejects(deleteOwnedAccount(client, "owner", env));
    else await deleteOwnedAccount(client, "owner", env);
    if (failure === "admin") assert.deepEqual(calls, []);
    if (failure === "migration") assert.deepEqual(calls, ["begin_account_deletion"]);
    if (failure === "conversations") assert.ok(!calls.some(call => call.startsWith("auth:")));
    if (!failure) { assert.equal(calls[0], "begin_account_deletion"); assert.ok(calls.includes("proofs:owner/")); assert.ok(calls.includes("images:owner/")); assert.equal(calls.at(-1), "auth:owner:false"); }
  }
});
