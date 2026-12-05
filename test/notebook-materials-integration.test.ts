import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv, CloudflareR2BucketBinding } from "../cloudflare/api/types.ts";
import { accountRestriction, deleteOwnedAccount } from "../cloudflare/api/account-lifecycle.ts";
import { createAccountStatusHandler } from "../cloudflare/api/handlers/account-status.ts";
import { createCloudBackupHandler } from "../cloudflare/api/handlers/cloud-backup.ts";
import { removeRetentionImages, runCloudflareMaintenance } from "../cloudflare/api/jobs/scheduled.ts";
import { memoryBackupRpc } from "./cloud-backup-cas-support.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const MATERIAL = "22222222-2222-4222-8222-222222222222";
const BOOK = "nb-science";
const NOW = new Date("2026-10-13T10:00:00.000Z");
type Row = Record<string, any>;

class MemoryR2 {
  keys = new Set([`${USER}/materials/${MATERIAL}/original/file`, `${USER}/late-upload`]);
  failDelete = false;
  readonly events: string[];
  readonly label: string;
  constructor(events: string[], label = "materials") { this.events = events; this.label = label; }
  async list({ prefix = "" }: { prefix?: string } = {}) {
    this.events.push(`${this.label}:list:${prefix}`);
    return { objects: [...this.keys].filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false };
  }
  async delete(keys: string | string[]) {
    this.events.push(`${this.label}:delete`);
    if (this.failDelete) throw new Error("storage_unconfirmed");
    for (const key of Array.isArray(keys) ? keys : [keys]) this.keys.delete(key);
  }
  async get() { return null; }
  async head() { return null; }
  async put() { throw new Error("No uploads are permitted in lifecycle integration tests"); }
}

class MemoryQuery implements PromiseLike<{ data: Row[]; error: null }> {
  predicates: Array<(row: Row) => boolean> = [];
  limitValue = Infinity;
  rangeValue: [number, number] | undefined;
  orders: Array<[string, boolean]> = [];
  values: Row | undefined;
  remove = false;
  readonly client: MemoryClient;
  readonly table: string;
  constructor(client: MemoryClient, table: string) { this.client = client; this.table = table; client.events.push(`query:${table}`); }
  select() { return this; }
  eq(key: string, value: unknown) { this.predicates.push(row => row[key] === value); return this; }
  is(key: string, value: unknown) { this.predicates.push(row => row[key] === value); return this; }
  in(key: string, values: unknown[]) { this.predicates.push(row => values.includes(row[key])); return this; }
  not(key: string, operator: string, value: unknown) { assert.equal(operator, "is"); this.predicates.push(row => row[key] !== value); return this; }
  lt(key: string, value: string) { this.predicates.push(row => String(row[key] || "") < value); return this; }
  lte(key: string, value: string) { this.predicates.push(row => String(row[key] || "") <= value); return this; }
  gt(key: string, value: string) { this.predicates.push(row => String(row[key] || "") > value); return this; }
  or(value: string) { assert.ok(value.startsWith("status.eq.deleting,and(status.eq.pending,")); this.predicates.push(row => row.status === "deleting" || row.status === "pending"); return this; }
  limit(value: number) { this.limitValue = value; return this; }
  order(key: string, options: { ascending?: boolean } = {}) { this.orders.push([key, options.ascending !== false]); return this; }
  range(start: number, end: number) { this.rangeValue = [start, end]; return this; }
  update(values: Row) { this.values = values; return this; }
  delete() { this.remove = true; return this; }
  async upsert(rows: Row | Row[]) {
    this.client.events.push(`upsert:${this.table}`);
    const target = this.client.tables[this.table] ||= [];
    for (const row of Array.isArray(rows) ? rows : [rows]) {
      const index = target.findIndex(candidate => candidate.user_id === row.user_id && (this.table !== "study_records" || candidate.record_type === row.record_type && candidate.local_id === row.local_id));
      const value = { id: index >= 0 ? target[index]!.id : crypto.randomUUID(), ...structuredClone(row) };
      if (index >= 0) target[index] = value; else target.push(value);
    }
    return { data: null, error: null };
  }
  execute() {
    const table = this.client.tables[this.table] || [];
    let rows = table.filter(row => this.predicates.every(predicate => predicate(row)));
    if (this.values) for (const row of rows) Object.assign(row, this.values);
    if (this.remove) this.client.tables[this.table] = table.filter(row => !rows.includes(row));
    for (const [key, ascending] of [...this.orders].reverse()) rows = [...rows].sort((a, b) => String(a[key] || "").localeCompare(String(b[key] || "")) * (ascending ? 1 : -1));
    if (this.rangeValue) rows = rows.slice(this.rangeValue[0], this.rangeValue[1] + 1);
    return { data: rows.slice(0, this.limitValue), error: null };
  }
  async maybeSingle() { const result = this.execute(); return { data: result.data[0] || null, error: null }; }
  then<TResult1 = { data: Row[]; error: null }, TResult2 = never>(onfulfilled?: ((value: { data: Row[]; error: null }) => TResult1 | PromiseLike<TResult1>) | null, onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null): Promise<TResult1 | TResult2> {
    return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
  }
}

class MemoryClient {
  events: string[] = [];
  tables: Record<string, Row[]> = {
    notebook_materials: [{ id: MATERIAL, user_id: USER, notebook_id: BOOK, status: "uploaded", deleted_at: null }],
    account_restrictions: [], study_records: [], study_backup_sync_state: [], admin_users: [], wrong_book_image_objects: [],
  };
  failure = "";
  declineBan = false;
  declineTombstone = false;
  bucket = new MemoryR2(this.events);
  from(table: string) { return new MemoryQuery(this, table); }
  async rpc(name: string, args: Row = {}) {
    this.events.push(`rpc:${name}`);
    if (this.failure === name) return { data: null, error: { message: "missing_or_unavailable" } };
    if (["study_backup_compare_and_set", "study_backup_prune_history"].includes(name)) return memoryBackupRpc(this.tables, name, args);
    if (name === "begin_account_deletion") { this.tables.account_restrictions = [{ user_id: USER, deleting: true }]; return { data: null, error: null }; }
    if (name === "schedule_notebook_material_account_sweep") return { data: null, error: null };
    if (name === "begin_notebook_material_banned_delete" && this.declineBan) { this.tables.account_restrictions = [{ user_id: USER, banned: false }]; return { data: false, error: null }; }
    if (name === "begin_notebook_material_tombstone_delete") {
      if (this.declineTombstone) return { data: false, error: null };
      assert.equal(args.p_notebook_id, BOOK);
      const book = this.tables.study_records!.find(row => row.user_id === args.p_user_id && row.local_id === args.p_notebook_id);
      assert.ok(book?.deleted_at, "The cloud tombstone must be committed before material cleanup");
    }
    if (name.startsWith("begin_notebook_material_")) { this.tables.notebook_materials![0]!.status = "deleting"; return { data: true, error: null }; }
    if (name === "finish_notebook_material_delete") { this.tables.notebook_materials![0]!.deleted_at = NOW.toISOString(); return { data: true, error: null }; }
    if (name === "cleanup_notebook_study_settings") return { data: null, error: null };
    if (["clear_wrong_book_image_usage", "purge_banned_learning_data", "mark_wrong_book_images_purged"].includes(name)) return { data: null, error: null };
    return { data: [], error: null };
  }
  storage = { from: (bucket: string) => ({ list: async () => { this.events.push(`legacy-list:${bucket}`); return { data: [], error: null }; }, remove: async () => ({ error: null }) }) };
  auth = { admin: { deleteUser: async (owner: string, soft: boolean) => { this.events.push(`auth:${owner}:${soft}`); return { error: null }; } } };
  native(): SupabaseClient { return this as unknown as SupabaseClient; }
  env(binding = true): CloudflareEnv {
    return { ASSETS: { fetch: async () => new Response() }, NOTEBOOK_STUDY_ENABLED: "false", ...(binding ? { R2_NOTEBOOK_MATERIALS: this.bucket as CloudflareR2BucketBinding } : {}) };
  }
  ban() { this.tables.account_restrictions = [{ user_id: USER, banned: true, banned_at: "2025-01-01T00:00:00.000Z", delete_after: "2025-04-01T00:00:00.000Z", purged_at: null, retention_pending: true }]; }
}

const request = (body: object) => new Request("https://example.test/api/cloud-backup", { method: "POST", body: JSON.stringify(body) });
const tombstone = () => ({ recordType: "notebook", localId: BOOK, payload: {}, updatedAt: NOW.toISOString(), deletedAt: NOW.toISOString() });
function cloudHandler(client: MemoryClient) {
  return createCloudBackupHandler({ getClient: () => client.native(), requireUser: async () => ({ id: USER }) as any, getProductMode: async () => "all_free", now: () => NOW });
}

test("Account deletion freezes, persists the late-upload marker, removes materials, then continues old files and Auth", async () => {
  const client = new MemoryClient();
  await deleteOwnedAccount(client.native(), USER, client.env());
  const events = client.events;
  assert.ok(events.indexOf("rpc:begin_account_deletion") < events.indexOf("rpc:schedule_notebook_material_account_sweep"));
  assert.ok(events.indexOf("rpc:schedule_notebook_material_account_sweep") < events.indexOf("rpc:begin_notebook_material_delete"));
  assert.ok(events.indexOf("rpc:finish_notebook_material_delete") < events.indexOf("legacy-list:payment-proofs"));
  assert.equal(events.at(-1), `auth:${USER}:false`);
  assert.equal(client.bucket.keys.size, 0, "Frozen account cleanup includes unindexed late objects");
});

for (const failure of ["begin_account_deletion", "schedule_notebook_material_account_sweep", "r2"]) test(`Account deletion failure (${failure}) never continues old storage or Auth deletion`, async () => {
  const client = new MemoryClient();
  if (failure === "r2") client.bucket.failDelete = true; else client.failure = failure;
  await assert.rejects(deleteOwnedAccount(client.native(), USER, client.env()));
  assert.equal(client.events.some(event => event.startsWith("legacy-list:") || event.startsWith("auth:")), false);
  if (failure === "begin_account_deletion") assert.equal(client.events.includes("rpc:schedule_notebook_material_account_sweep"), false);
  if (failure === "r2") assert.ok(client.events.includes("rpc:schedule_notebook_material_account_sweep"));
});

test("No materials binding keeps account deletion's old path and makes zero new table/RPC calls", async () => {
  const client = new MemoryClient();
  await deleteOwnedAccount(client.native(), USER, client.env(false));
  assert.equal(client.events.some(event => event.includes("notebook_material")), false);
  assert.equal(client.events.at(-1), `auth:${USER}:false`);
});

test("Due banned account cleanup removes materials before old image purge and preserves only non-material account prefixes", async () => {
  const client = new MemoryClient(); client.ban();
  const result = await accountRestriction(client.native(), USER, undefined, client.bucket);
  assert.equal(result.banned, true);
  assert.ok(client.events.indexOf("rpc:finish_notebook_material_delete") < client.events.indexOf("rpc:clear_wrong_book_image_usage"));
  assert.ok(client.events.indexOf("rpc:clear_wrong_book_image_usage") < client.events.indexOf("rpc:purge_banned_learning_data"));
  assert.equal(client.bucket.keys.has(`${USER}/late-upload`), true, "Only the claimed material prefix is removed");
});

test("An unban that revokes a material SQL claim stops accountRestriction's old purge chain", async () => {
  const client = new MemoryClient(); client.ban(); client.declineBan = true;
  const result = await accountRestriction(client.native(), USER, undefined, client.bucket);
  assert.equal(result.banned, false);
  assert.equal(client.events.includes("rpc:clear_wrong_book_image_usage"), false);
  assert.equal(client.events.includes("rpc:purge_banned_learning_data"), false);
  assert.equal(client.bucket.keys.size, 2);
});

test("Materials storage failure prevents due ban from reporting successful legacy purge", async () => {
  const client = new MemoryClient(); client.ban(); client.bucket.failDelete = true;
  await assert.rejects(accountRestriction(client.native(), USER, undefined, client.bucket));
  assert.equal(client.events.includes("rpc:purge_banned_learning_data"), false);
});

for (const binding of [false, true]) test(`Account status preserves optional restriction callback arity (${binding ? "four" : "three"})`, async () => {
  const client = new MemoryClient(); let argumentsSeen: unknown[] = [];
  const handler = createAccountStatusHandler({ getClient: () => client.native(), requireIdentity: async () => ({ id: USER }) as any,
    readRestriction: async (...args) => { argumentsSeen = args; return null; } });
  assert.equal((await handler(request({ action: "status" }), client.env(binding))).status, 200);
  assert.equal(argumentsSeen.length, binding ? 4 : 3);
  if (binding) assert.equal(argumentsSeen[3], client.bucket);
});

test("Retention callback gates material deletion on a current due ban and stops when SQL revokes that claim", async () => {
  const client = new MemoryClient(); client.ban(); client.declineBan = true;
  await assert.rejects(removeRetentionImages(client.native(), USER, client.env(), NOW));
  assert.equal(client.events.includes("rpc:clear_wrong_book_image_usage"), false);
});

test("Wrong-book subscription retention does not use its older expiry date to delete Max materials", async () => {
  const client = new MemoryClient();
  await removeRetentionImages(client.native(), USER, client.env(), NOW);
  assert.equal(client.events.includes("rpc:clear_wrong_book_image_usage"), true);
  assert.equal(client.events.some(event => event.includes("begin_notebook_material")), false);
  assert.equal(client.bucket.keys.size, 2);
});

for (const binding of [false, true]) test(`Scheduled material maintenance respects the binding guard while creation is disabled (${binding})`, async () => {
  const client = new MemoryClient(); client.tables.notebook_materials = [];
  const result = await runCloudflareMaintenance(client.env(binding), { client: client.native(), now: NOW });
  if (binding) { assert.equal(result.notebookMaterials.ok, true); assert.ok(client.events.includes("rpc:notebook_material_account_sweeps_due")); }
  else { assert.equal(Object.hasOwn(result, "notebookMaterials"), false); assert.equal(client.events.some(event => event.includes("notebook_material")), false); }
});

test("A material maintenance failure is isolated from the existing maintenance task results", async () => {
  const client = new MemoryClient(); client.tables.notebook_materials = []; client.failure = "notebook_material_retention_due";
  const result = await runCloudflareMaintenance(client.env(), { client: client.native(), now: NOW });
  assert.equal(result.notebookMaterials.ok, false); assert.equal(result.accountRetention.ok, true);
});

test("Cloud tombstone cleanup runs with the flag off, before sync success, and targets only the deleted book", async () => {
  const client = new MemoryClient();
  const response = await cloudHandler(client)(request({ action: "push", records: [tombstone()] }), client.env());
  assert.equal(response.status, 200);
  assert.ok(client.events.indexOf("rpc:study_backup_compare_and_set") < client.events.indexOf("rpc:begin_notebook_material_tombstone_delete"));
  assert.ok(client.events.indexOf("rpc:finish_notebook_material_delete") < client.events.indexOf("upsert:study_backup_sync_state"));
  assert.equal(client.events.includes("rpc:cleanup_notebook_study_settings"), false);
  assert.equal(client.bucket.keys.has(`${USER}/late-upload`), true);
});

test("Failed cloud material cleanup returns 503 without recording sync success; a repeated old tombstone retries", async () => {
  const client = new MemoryClient(); client.bucket.failDelete = true;
  const handler = cloudHandler(client);
  const failure = await handler(request({ action: "push", records: [tombstone()] }), client.env());
  assert.equal(failure.status, 503); assert.equal((await failure.json() as Row).reason, "material_deletion_incomplete");
  assert.equal(client.events.includes("upsert:study_backup_sync_state"), false);
  assert.ok(client.tables.study_records![0]!.deleted_at);
  client.bucket.failDelete = false; client.events.length = 0;
  const retry = await handler(request({ action: "push", records: [tombstone()] }), client.env());
  assert.equal(retry.status, 200); assert.ok(client.events.includes("rpc:begin_notebook_material_tombstone_delete"));
  assert.ok(client.events.includes("upsert:study_backup_sync_state"));
});

test("A revoked notebook tombstone SQL claim reports 503 without deleting materials or recording sync success", async () => {
  const client = new MemoryClient(); client.declineTombstone = true;
  const response = await cloudHandler(client)(request({ action: "push", records: [tombstone()] }), client.env());
  assert.equal(response.status, 503); assert.equal(client.bucket.keys.size, 2);
  assert.equal(client.events.includes("upsert:study_backup_sync_state"), false);
});

test("An older rejected tombstone does not clean the newer live book's materials", async () => {
  const client = new MemoryClient();
  client.tables.study_records = [{ id: "cloud-book", user_id: USER, record_type: "notebook", local_id: BOOK, deleted_at: null,
    updated_at: "2026-10-14T00:00:00.000Z", created_at: NOW.toISOString(), payload: { id: BOOK, name: "Science", cover: "physics", sections: [], sortOrder: 0, createdAt: NOW.toISOString(), updatedAt: "2026-10-14T00:00:00.000Z" } }];
  const response = await cloudHandler(client)(request({ action: "push", records: [tombstone()] }), client.env());
  assert.equal(response.status, 200); assert.equal(client.events.some(event => event.includes("notebook_material")), false); assert.equal(client.bucket.keys.size, 2);
});

test("Cloud backup without a materials binding retains the old no-new-query shape", async () => {
  const client = new MemoryClient();
  assert.equal((await cloudHandler(client)(request({ action: "push", records: [tombstone()] }), client.env(false))).status, 200);
  assert.equal(client.events.some(event => event.includes("notebook_material")), false);
});

test("Existing settings cleanup remains flag-gated and completes alongside material cleanup", async () => {
  const client = new MemoryClient();
  const response = await cloudHandler(client)(request({ action: "push", records: [tombstone()] }), { ...client.env(), NOTEBOOK_STUDY_ENABLED: "true" });
  assert.equal(response.status, 200); assert.ok(client.events.includes("rpc:cleanup_notebook_study_settings")); assert.ok(client.events.includes("rpc:finish_notebook_material_delete"));
});
