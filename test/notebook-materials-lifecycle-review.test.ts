import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deleteNotebookMaterial, deleteNotebookMaterials, maintainNotebookMaterials } from "../cloudflare/api/notebookStudy/lifecycle.ts";
import { materialPrefix } from "../cloudflare/api/notebookStudy/storage.ts";
import type { CloudflareR2BucketBinding } from "../cloudflare/api/types.ts";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const MATERIAL = "22222222-2222-4222-8222-222222222222";
const NEW_MATERIAL = "44444444-4444-4444-8444-444444444444";
const BOOK = "nb-science";
const NOW = new Date("2026-10-13T12:00:00.000Z");
const OLD = "2026-01-01T00:00:00.000Z";
const CUTOFF = "2026-07-15T12:00:00.000Z";
type Row = { id: string; user_id: string; notebook_id: string; status: string; created_at: string; updated_at: string; deleted_at: string | null };
type Asset = { user_id: string; material_id: string; object_key: string; updated_at: string };
type RpcCall = { name: string; args: Record<string, unknown> };
const row = (overrides: Partial<Row> = {}): Row => ({ id: MATERIAL, user_id: OWNER, notebook_id: BOOK,
  status: "ready", created_at: OLD, updated_at: OLD, deleted_at: null, ...overrides });
const key = (owner = OWNER, material = MATERIAL) => `${materialPrefix(owner, material)}original/${"a".repeat(64)}`;

class PrivateObjects implements CloudflareR2BucketBinding {
  objects = new Map<string, string>();
  listedPrefixes: string[] = [];
  deletedKeys: string[] = [];
  failDelete = false;
  async get(objectKey: string) {
    const value = this.objects.get(objectKey);
    return value === undefined ? null : { body: new Blob([value]).stream(), size: value.length };
  }
  async head(objectKey: string) { return this.get(objectKey); }
  async put() { assert.fail("Lifecycle maintenance must not upload objects"); }
  async list({ prefix = "" }: { prefix?: string } = {}) {
    this.listedPrefixes.push(prefix);
    return { objects: [...this.objects.keys()].filter(objectKey => objectKey.startsWith(prefix)).map(objectKey => ({ key: objectKey })), truncated: false };
  }
  async delete(objectKeys: string | string[]) {
    if (this.failDelete) throw new Error("local_storage_unavailable");
    for (const objectKey of Array.isArray(objectKeys) ? objectKeys : [objectKeys]) {
      this.deletedKeys.push(objectKey);
      this.objects.delete(objectKey);
    }
  }
}

/** Claim decisions deliberately read current state, while query candidates are immutable snapshots. */
function lifecycleFixture(initialRows: Row[] = [row()]) {
  const rows = initialRows;
  const calls: RpcCall[] = [];
  const writable = new Set<string>();
  const bannedDue = new Set<string>();
  const tombstonedBooks = new Set<string>();
  const dueUsers: string[] = [];
  const unfinishedCandidates: Row[] = [];
  const staleAssets: Asset[] = [];
  const referencedAssets = new Set<string>();
  const assetMetadata = new Set<string>();
  const activeAuthUsers = new Set([OWNER, OTHER]);
  const accountSweepMarkers = new Map<string, string>();
  const bucket = new PrivateObjects();
  const hooks: { afterUnfinishedSnapshot?: () => void; afterOwnedSnapshot?: (snapshot: Row[]) => void } = {};
  for (const material of rows) bucket.objects.set(key(material.user_id, material.id), "private original");
  const client = {
    from(table: string) {
      assert.equal(table, "notebook_materials");
      const filters = new Map<string, unknown>();
      let books: string[] | null = null;
      let unfinished = false;
      let limit = 100;
      const query = {
        select() { return query; },
        eq(column: string, value: unknown) { filters.set(column, value); return query; },
        is() { return query; },
        in(column: string, values: string[]) { assert.equal(column, "notebook_id"); books = values; return query; },
        or() { unfinished = true; return query; },
        order() { return query; },
        limit(value: number) { limit = value; return query; },
        then(resolve: (result: { data: Row[]; error: null }) => unknown) {
          const candidates = unfinished ? unfinishedCandidates : rows.filter(material => !material.deleted_at
            && material.user_id === filters.get("user_id") && (!books || books.includes(material.notebook_id)));
          const snapshot = candidates.slice(0, limit).map(material => ({ ...material }));
          if (unfinished) hooks.afterUnfinishedSnapshot?.();
          else hooks.afterOwnedSnapshot?.(snapshot);
          return Promise.resolve({ data: snapshot, error: null }).then(resolve);
        },
      };
      return query;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      if (name === "notebook_material_retention_due") return { data: dueUsers.map(user_id => ({ user_id })), error: null };
      if (name === "notebook_material_assets_cleanup_due") return { data: staleAssets.map(asset => ({ ...asset })), error: null };
      if (name === "notebook_material_tombstone_cleanup_due") return { data: rows.filter(material => material.deleted_at
        && Date.parse(material.deleted_at) < Date.parse(String(args.p_before))).map(material => ({ ...material })), error: null };
      if (name === "finish_notebook_material_tombstone_cleanup") {
        const index = rows.findIndex(material => material.user_id === args.p_user_id && material.id === args.p_material_id
          && material.deleted_at && Date.parse(material.deleted_at) < Date.parse(String(args.p_before)));
        if (index >= 0) rows.splice(index, 1);
        return { data: index >= 0, error: null };
      }
      if (name === "notebook_material_account_sweeps_due") return { data: [...accountSweepMarkers]
        .filter(([userId, notBefore]) => !activeAuthUsers.has(userId) && Date.parse(notBefore) < Date.parse(String(args.p_before)))
        .map(([user_id, not_before]) => ({ user_id, not_before })), error: null };
      if (name === "finish_notebook_material_account_sweep") {
        const userId = String(args.p_user_id);
        return { data: !activeAuthUsers.has(userId) && accountSweepMarkers.delete(userId), error: null };
      }
      const material = rows.find(item => item.id === args.p_material_id && item.user_id === args.p_user_id && !item.deleted_at);
      if (name.startsWith("begin_notebook_material_")) {
        let allowed = Boolean(material);
        if (name === "begin_notebook_material_retention_delete") allowed &&= !writable.has(String(args.p_user_id));
        else if (name === "begin_notebook_material_banned_delete") allowed &&= bannedDue.has(String(args.p_user_id));
        else if (name === "begin_notebook_material_tombstone_delete") allowed &&= tombstonedBooks.has(`${args.p_user_id}/${args.p_notebook_id}`)
          && material?.notebook_id === args.p_notebook_id;
        else if (name === "begin_notebook_material_abandoned_delete") allowed &&= material?.status === "deleting"
          || material?.status === "pending" && Date.parse(material.updated_at) < Date.parse(String(args.p_before));
        else assert.equal(name, "begin_notebook_material_delete");
        if (allowed && material) material.status = "deleting";
        return { data: allowed, error: null };
      }
      if (name === "finish_notebook_material_delete") {
        const allowed = material?.status === "deleting";
        if (allowed && material) material.deleted_at = NOW.toISOString();
        return { data: allowed, error: null };
      }
      if (name === "claim_notebook_material_asset_cleanup") return { data: !referencedAssets.has(String(args.p_object_key)), error: null };
      if (name === "finish_notebook_material_asset_cleanup") { assetMetadata.delete(String(args.p_object_key)); return { data: true, error: null }; }
      assert.fail(`Unexpected lifecycle RPC: ${name}`);
    },
  };
  // Only the database operations exercised by lifecycle.ts are implemented in this fixture.
  return { client: client as any, rows, calls, writable, bannedDue, tombstonedBooks, dueUsers, unfinishedCandidates,
    staleAssets, referencedAssets, assetMetadata, activeAuthUsers, accountSweepMarkers, bucket, hooks };
}

test("Retention candidates that regained Max before destructive claim retain every object", async () => {
  const s = lifecycleFixture();
  s.dueUsers.push(OWNER);
  s.writable.add(OWNER);
  const result = await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.deepEqual(result, { purgedAccounts: 0, cleanedMaterials: 0 });
  assert.equal(s.rows[0].status, "ready");
  assert.equal(s.rows[0].deleted_at, null);
  assert.equal(s.bucket.objects.has(key()), true);
  assert.deepEqual(s.bucket.listedPrefixes, []);
  assert.ok(s.calls.some(call => call.name === "begin_notebook_material_retention_delete" && call.args.p_cutoff === CUTOFF));
  assert.equal(s.calls.some(call => call.name === "begin_notebook_material_delete" || call.name === "finish_notebook_material_delete"), false);
});

test("Retention purges only claimed materials, preserving a new upload after the final empty snapshot", async () => {
  const s = lifecycleFixture();
  s.dueUsers.push(OWNER);
  let inserted = false;
  s.hooks.afterOwnedSnapshot = snapshot => {
    if (snapshot.length || inserted) return;
    inserted = true;
    s.writable.add(OWNER);
    s.rows.push(row({ id: NEW_MATERIAL, created_at: NOW.toISOString(), updated_at: NOW.toISOString() }));
    s.bucket.objects.set(key(OWNER, NEW_MATERIAL), "newly renewed private original");
  };
  const result = await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.equal(result.purgedAccounts, 1);
  assert.equal(s.rows[0].deleted_at, NOW.toISOString());
  assert.equal(s.rows[1].deleted_at, null);
  assert.equal(s.bucket.objects.has(key(OWNER, NEW_MATERIAL)), true);
  assert.equal(s.bucket.listedPrefixes.includes(`${OWNER}/`), false);
  assert.deepEqual(s.bucket.deletedKeys, [key()]);
});

test("A delayed notebook tombstone callback cannot delete a restored book's material", async () => {
  const s = lifecycleFixture();
  const deleted = await deleteNotebookMaterials(s.client, OWNER, s.bucket, [BOOK], { tombstoneNotebookId: BOOK });
  assert.equal(deleted, false);
  assert.equal(s.rows[0].deleted_at, null);
  assert.equal(s.rows[0].status, "ready");
  assert.deepEqual(s.bucket.listedPrefixes, []);
  assert.deepEqual(s.calls.map(call => call.name), ["begin_notebook_material_tombstone_delete"]);
  assert.equal(s.calls[0].args.p_notebook_id, BOOK);
});

test("A still-deleted notebook deletes its own material and leaves other books intact", async () => {
  const s = lifecycleFixture([row(), row({ id: NEW_MATERIAL, notebook_id: "nb-other" })]);
  s.tombstonedBooks.add(`${OWNER}/${BOOK}`);
  assert.equal(await deleteNotebookMaterials(s.client, OWNER, s.bucket, [BOOK], { tombstoneNotebookId: BOOK }), true);
  assert.equal(s.rows[0].deleted_at, NOW.toISOString());
  assert.equal(s.rows[1].deleted_at, null);
  assert.equal(s.bucket.objects.has(key(OWNER, NEW_MATERIAL)), true);
  assert.deepEqual(s.bucket.listedPrefixes, [materialPrefix(OWNER, MATERIAL)]);
});

test("An abandoned pending candidate that became ready before claim survives maintenance", async () => {
  const s = lifecycleFixture([row({ status: "pending" })]);
  s.unfinishedCandidates.push({ ...s.rows[0] });
  s.hooks.afterUnfinishedSnapshot = () => { s.rows[0].status = "ready"; s.rows[0].updated_at = NOW.toISOString(); };
  const result = await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.equal(result.cleanedMaterials, 0);
  assert.equal(s.rows[0].status, "ready");
  assert.equal(s.rows[0].deleted_at, null);
  assert.equal(s.bucket.objects.has(key()), true);
  assert.deepEqual(s.bucket.listedPrefixes, []);
  assert.ok(s.calls.some(call => call.name === "begin_notebook_material_abandoned_delete" && call.args.p_before === "2026-10-12T12:00:00.000Z"));
  assert.equal(s.calls.some(call => call.name === "begin_notebook_material_delete"), false);
});

test("An old pending material refreshed by a resumed upload is not abandoned", async () => {
  const s = lifecycleFixture([row({ status: "pending" })]);
  s.unfinishedCandidates.push({ ...s.rows[0] });
  s.hooks.afterUnfinishedSnapshot = () => { s.rows[0].updated_at = NOW.toISOString(); };
  const result = await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.equal(result.cleanedMaterials, 0);
  assert.equal(s.rows[0].status, "pending");
  assert.equal(s.rows[0].deleted_at, null);
  assert.equal(s.bucket.objects.has(key()), true);
});

test("A previously claimed deletion can resume and finish after R2 recovers", async () => {
  const s = lifecycleFixture([row({ status: "deleting", updated_at: NOW.toISOString() })]);
  s.unfinishedCandidates.push({ ...s.rows[0] });
  const result = await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.equal(result.cleanedMaterials, 1);
  assert.equal(s.rows[0].deleted_at, NOW.toISOString());
  assert.equal(s.bucket.objects.has(key()), false);
});

test("R2 deletion failure preserves metadata and never publishes a successful deletion", async () => {
  const s = lifecycleFixture();
  s.bucket.failDelete = true;
  await assert.rejects(deleteNotebookMaterial(s.client, OWNER, MATERIAL, s.bucket), { statusCode: 503, reason: "material_deletion_incomplete" });
  assert.equal(s.rows[0].status, "deleting");
  assert.equal(s.rows[0].deleted_at, null);
  assert.equal(s.bucket.objects.has(key()), true);
  assert.equal(s.calls.some(call => call.name === "finish_notebook_material_delete"), false);
  s.bucket.failDelete = false;
  assert.equal(await deleteNotebookMaterial(s.client, OWNER, MATERIAL, s.bucket), true);
  assert.equal(s.rows[0].deleted_at, NOW.toISOString());
  assert.equal(s.bucket.objects.has(key()), false);
});

test("An asset re-referenced after the cleanup snapshot is not deleted or rolled back", async () => {
  const s = lifecycleFixture();
  const obsolete = `${materialPrefix(OWNER, MATERIAL)}pages/${"b".repeat(64)}`;
  s.staleAssets.push({ user_id: OWNER, material_id: MATERIAL, object_key: obsolete, updated_at: OLD });
  s.bucket.objects.set(obsolete, "re-referenced extracted text");
  s.referencedAssets.add(obsolete);
  s.assetMetadata.add(obsolete);
  await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.equal(s.bucket.objects.has(obsolete), true);
  assert.equal(s.assetMetadata.has(obsolete), true);
  assert.equal(s.calls.some(call => call.name === "rollback_notebook_material_asset"), false);
  assert.deepEqual(s.bucket.deletedKeys, []);
});

test("Failed obsolete asset deletion retains its counted ledger for the next retry", async () => {
  const s = lifecycleFixture();
  const obsolete = `${materialPrefix(OWNER, MATERIAL)}pages/${"b".repeat(64)}`;
  s.staleAssets.push({ user_id: OWNER, material_id: MATERIAL, object_key: obsolete, updated_at: OLD });
  s.bucket.objects.set(obsolete, "obsolete extracted text");
  s.assetMetadata.add(obsolete);
  s.bucket.failDelete = true;
  await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.equal(s.assetMetadata.has(obsolete), true);
  assert.equal(s.bucket.objects.has(obsolete), true);
  assert.equal(s.calls.some(call => call.name === "rollback_notebook_material_asset"), false);
  s.bucket.failDelete = false;
  await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.equal(s.assetMetadata.has(obsolete), false);
  assert.equal(s.bucket.objects.has(obsolete), false);
});

test("No materials binding issues zero new-table queries or cleanup RPCs", async () => {
  const client = { from() { assert.fail("Unexpected new-table access"); }, rpc() { assert.fail("Unexpected cleanup RPC"); } } as any;
  assert.equal(await deleteNotebookMaterials(client, OWNER, undefined), true);
  assert.deepEqual(await maintainNotebookMaterials(client, undefined, NOW), { purgedAccounts: 0, cleanedMaterials: 0 });
});

test("Frozen account cleanup deletes only the authenticated account's prefix", async () => {
  const s = lifecycleFixture([row(), row({ user_id: OTHER, id: NEW_MATERIAL })]);
  s.bucket.objects.set(`${OWNER}/orphaned/object`, "owned orphan");
  s.bucket.objects.set(`${OTHER}/orphaned/object`, "other account orphan");
  assert.equal(await deleteNotebookMaterials(s.client, OWNER, s.bucket, undefined, { frozenAccount: true }), true);
  assert.equal(s.rows[0].deleted_at, NOW.toISOString());
  assert.equal(s.rows[1].deleted_at, null);
  assert.equal(s.bucket.objects.has(key(OTHER, NEW_MATERIAL)), true);
  assert.equal(s.bucket.objects.has(`${OTHER}/orphaned/object`), true);
  assert.equal(s.bucket.objects.has(`${OWNER}/orphaned/object`), false);
  assert.ok(s.bucket.listedPrefixes.every(prefix => prefix.startsWith(`${OWNER}/`)));
});

test("Banned cleanup rechecks the current restriction and never sweeps a living user's whole account prefix", async () => {
  const s = lifecycleFixture();
  s.bucket.objects.set(`${OWNER}/other-new/object`, "new account object");
  assert.equal(await deleteNotebookMaterials(s.client, OWNER, s.bucket, undefined, { bannedPurge: true }), false);
  assert.equal(s.bucket.deletedKeys.length, 0, "A stale banned candidate that was unbanned loses its destructive claim");
  s.bannedDue.add(OWNER);
  assert.equal(await deleteNotebookMaterials(s.client, OWNER, s.bucket, undefined, { bannedPurge: true }), true);
  assert.equal(s.bucket.objects.has(`${OWNER}/other-new/object`), true);
  assert.deepEqual(s.bucket.listedPrefixes, [materialPrefix(OWNER, MATERIAL)]);
});

test("A material tombstone removes late objects only from its own prefix before removing metadata", async () => {
  const s = lifecycleFixture([row({ deleted_at: OLD }), row({ id: NEW_MATERIAL }), row({ user_id: OTHER, id: "55555555-5555-4555-8555-555555555555" })]);
  const lateKey = `${materialPrefix(OWNER, MATERIAL)}pages/${"b".repeat(64)}`;
  s.bucket.objects.set(lateKey, "late upload after the original delete acknowledgement");
  await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.equal(s.rows.some(material => material.user_id === OWNER && material.id === MATERIAL), false);
  assert.equal(s.rows.length, 2);
  assert.equal(s.bucket.objects.has(lateKey), false);
  assert.equal(s.bucket.objects.has(key(OWNER, NEW_MATERIAL)), true);
  assert.equal(s.bucket.objects.has(key(OTHER, "55555555-5555-4555-8555-555555555555")), true);
  assert.deepEqual(s.bucket.listedPrefixes, [materialPrefix(OWNER, MATERIAL)]);
  assert.ok(s.calls.some(call => call.name === "finish_notebook_material_tombstone_cleanup" && call.args.p_user_id === OWNER && call.args.p_material_id === MATERIAL));
});

test("A failed late-object cleanup retains its material tombstone until storage recovers", async () => {
  const s = lifecycleFixture([row({ deleted_at: OLD })]);
  s.bucket.failDelete = true;
  await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.equal(s.rows.length, 1);
  assert.equal(s.rows[0].deleted_at, OLD);
  assert.equal(s.bucket.objects.has(key()), true);
  assert.equal(s.calls.some(call => call.name === "finish_notebook_material_tombstone_cleanup"), false);
  s.bucket.failDelete = false;
  await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.equal(s.rows.length, 0);
  assert.equal(s.bucket.objects.has(key()), false);
});

test("Account sweeps require an absent Auth identity and preserve active accounts' markers and objects", async () => {
  const s = lifecycleFixture([]);
  s.activeAuthUsers.delete(OWNER);
  s.accountSweepMarkers.set(OWNER, OLD);
  s.accountSweepMarkers.set(OTHER, OLD);
  s.bucket.objects.set(`${OWNER}/late/original`, "late object after Auth cascade");
  s.bucket.objects.set(`${OTHER}/late/original`, "active user's private object");
  await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.equal(s.bucket.objects.has(`${OWNER}/late/original`), false);
  assert.equal(s.bucket.objects.has(`${OTHER}/late/original`), true);
  assert.equal(s.accountSweepMarkers.has(OWNER), false);
  assert.equal(s.accountSweepMarkers.has(OTHER), true);
  assert.deepEqual(s.bucket.listedPrefixes, [`${OWNER}/`]);
  assert.deepEqual(s.calls.filter(call => call.name === "finish_notebook_material_account_sweep").map(call => call.args.p_user_id), [OWNER]);
});

test("A failed vanished-account sweep keeps its marker and retries without requiring a material row", async () => {
  const s = lifecycleFixture([]);
  s.activeAuthUsers.delete(OWNER);
  s.accountSweepMarkers.set(OWNER, OLD);
  s.bucket.objects.set(`${OWNER}/late/original`, "unknown finalize object");
  s.bucket.failDelete = true;
  await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.equal(s.accountSweepMarkers.has(OWNER), true);
  assert.equal(s.bucket.objects.has(`${OWNER}/late/original`), true);
  assert.equal(s.calls.some(call => call.name === "finish_notebook_material_account_sweep"), false);
  s.bucket.failDelete = false;
  await maintainNotebookMaterials(s.client, s.bucket, NOW);
  assert.equal(s.accountSweepMarkers.has(OWNER), false);
  assert.equal(s.bucket.objects.has(`${OWNER}/late/original`), false);
});

function sqlFunction(name: string): string {
  const sql = readFileSync(new URL("../supabase_notebook_materials.sql", import.meta.url), "utf8").toLowerCase();
  const start = sql.indexOf(`create or replace function public.${name}(`);
  assert.ok(start >= 0, `Missing SQL function ${name}`);
  const next = sql.indexOf("create or replace function", start + 1);
  return sql.slice(start, next < 0 ? sql.length : next);
}

test("SQL cleanup candidates exclude current pointers before applying the bounded limit", () => {
  const definition = sqlFunction("notebook_material_assets_cleanup_due");
  const limit = definition.indexOf(" limit ");
  assert.ok(limit > 0);
  for (const pointer of ["original_key", "pages_key"]) {
    const filter = definition.indexOf(`a.object_key is distinct from m.${pointer}`);
    assert.ok(filter >= 0 && filter < limit, `${pointer} must be excluded before LIMIT`);
  }
  assert.match(definition, /a\.part in \('original','pages'\)/);
});

test("SQL retention and notebook deletion claims revalidate their current authorization under locks", () => {
  const retention = sqlFunction("begin_notebook_material_retention_delete");
  assert.match(retention, /pg_advisory_xact_lock/);
  assert.match(retention, /notebook_material_can_write\(p_user_id\)/);
  assert.match(retention, /r\.access_lost_at\s*<\s*p_cutoff/);
  assert.ok(retention.indexOf("return false") < retention.indexOf("return public.begin_notebook_material_delete"));
  const tombstone = sqlFunction("begin_notebook_material_tombstone_delete");
  assert.match(tombstone, /from public\.study_records[\s\S]+for update/);
  assert.match(tombstone, /removed_at is null then return false/);
  assert.match(tombstone, /m\.user_id=p_user_id[\s\S]+m\.notebook_id=p_notebook_id/);
});

test("SQL abandoned claims use current pending activity rather than the old creation timestamp", () => {
  const abandoned = sqlFunction("begin_notebook_material_abandoned_delete");
  assert.match(abandoned, /pg_advisory_xact_lock/);
  assert.match(abandoned, /status\s*=\s*'pending'/);
  assert.match(abandoned, /updated_at\s*<\s*p_before/);
  assert.doesNotMatch(abandoned, /created_at\s*<\s*p_before/);
  const reservation = sqlFunction("reserve_notebook_material_asset");
  assert.match(reservation, /update public\.notebook_materials[\s\S]+updated_at\s*=\s*now\(\)/);
});

test("Immediate obsolete cleanup claims the unreferenced asset before deleting R2 bytes", () => {
  const source = readFileSync(new URL("../cloudflare/api/notebookStudy/materials.ts", import.meta.url), "utf8");
  const cleanup = source.slice(source.indexOf('if (typeof result.obsoleteKey === "string")'), source.indexOf("return result.material"));
  const claim = cleanup.indexOf('store.rpc("claim_notebook_material_asset_cleanup"');
  assert.ok(claim >= 0);
  assert.ok(cleanup.indexOf("bucket.delete(result.obsoleteKey)") > claim);
  assert.match(cleanup, /p_before: null[\s\S]+=== true\)\s*\{/);
});

test("SQL late-upload cleanup persists after Auth cascade and excludes living Auth identities before LIMIT", () => {
  const sql = readFileSync(new URL("../supabase_notebook_materials.sql", import.meta.url), "utf8").toLowerCase();
  const marker = /create table if not exists public\.notebook_material_account_sweeps\s*\(([\s\S]*?)\);/.exec(sql);
  assert.ok(marker);
  assert.doesNotMatch(marker[1], /references|on delete cascade/);
  const due = sqlFunction("notebook_material_account_sweeps_due");
  const absentAuth = due.indexOf("not exists(select 1 from auth.users u where u.id=s.user_id)");
  assert.ok(absentAuth >= 0 && absentAuth < due.indexOf(" limit "));
  assert.match(due, /s\.not_before\s*<\s*p_before/);
  const finish = sqlFunction("finish_notebook_material_account_sweep");
  assert.match(finish, /if exists\(select 1 from auth\.users u where u\.id=p_user_id\) then return false/);
  assert.match(finish, /delete from public\.notebook_material_account_sweeps s where s\.user_id=p_user_id/);
});

test("SQL material tombstone cleanup excludes live rows and finishes only the same account's old tombstone", () => {
  const due = sqlFunction("notebook_material_tombstone_cleanup_due");
  assert.match(due, /m\.deleted_at\s*<\s*p_before/);
  const finish = sqlFunction("finish_notebook_material_tombstone_cleanup");
  assert.match(finish, /pg_advisory_xact_lock/);
  assert.match(finish, /m\.user_id=p_user_id and m\.id=p_material_id and m\.deleted_at<p_before/);
});

test("SQL entitlement AFTER trigger skips ordinary quota updates and writes only F11 retention markers", () => {
  const trigger = sqlFunction("notebook_material_entitlement_changed");
  const skip = trigger.slice(trigger.indexOf("if tg_op='update'"), trigger.indexOf("then return new; end if;"));
  assert.match(skip, /jsonb_build_array\(to_jsonb\(new\)/);
  assert.match(skip, /=jsonb_build_array\(to_jsonb\(old\)/);
  for (const field of ["plan_key", "unlocked", "period_ends_at"]) assert.ok(skip.includes(`'${field}'`));
  assert.doesNotMatch(skip, /quota|credit|tokens|usage_count/);
  assert.ok(trigger.indexOf("then return new; end if;") < trigger.indexOf("perform public.notebook_material_refresh_retention"));
  assert.match(trigger, /create trigger notebook_material_entitlement_changed after insert or update on public\.usage_entitlements/);
  const refresh = sqlFunction("notebook_material_refresh_retention");
  assert.match(refresh, /if not exists\(select 1 from public\.notebook_materials[\s\S]+then return; end if/);
  assert.match(refresh, /insert into public\.notebook_material_retention/);
  assert.doesNotMatch(trigger + refresh, /(?:insert into|update|delete from)\s+public\.(?:usage_entitlements|payment_orders|account_restrictions)\b/);
  const sql = readFileSync(new URL("../supabase_notebook_materials.sql", import.meta.url), "utf8").toLowerCase();
  const changedFunctions = [...sql.matchAll(/create or replace function public\.([a-z_]+)\(/g)].map(match => match[1]);
  assert.ok(changedFunctions.every(name => /^(?:notebook_material_|prepare_notebook_material$|reserve_notebook_material_asset$|finalize_notebook_material_asset$|rollback_notebook_material_asset$|claim_notebook_material_asset_cleanup$|begin_notebook_material_|finish_notebook_material_|move_notebook_materials$|schedule_notebook_material_account_sweep$)/.test(name)), "Existing billing RPC definitions must remain unchanged");
});
