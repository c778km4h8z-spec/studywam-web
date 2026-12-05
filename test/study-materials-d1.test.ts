import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createD1MaterialStore, D1_MATERIAL_SQL, type MaterialAccountFacts, type MaterialRpcName, type MaterialStore } from "../cloudflare/api/studyDomain/materials.ts";
import { canonicalTimestamp } from "../cloudflare/api/backup/d1Encoding.ts";
import { createTestD1 } from "./support-d1.ts";
import { pgClient, postgresStudyDb } from "./support-study-domain.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-10-20T12:00:00.000Z";
const PAST = "2026-07-01T00:00:00.000Z";
const OLD = "2026-10-01T00:00:00.000Z";
const book = (id: string) => JSON.stringify({ id, name: id, sections: [{ id: "section-1", name: "Section" }] });
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const hash = (n: number) => n.toString(16).padStart(64, "0");
const key = (materialId: string, part: string, sha: string) => `${USER}/materials/${materialId}/${part}/${sha}`;
const PRELUDE = `
create table public.admin_users(user_id uuid primary key);
create table public.account_restrictions(user_id uuid primary key references auth.users(id) on delete cascade,
  banned boolean not null default false, deleting boolean not null default false,
  delete_after timestamptz, purged_at timestamptz, banned_at timestamptz);
create table public.usage_entitlements(user_id uuid primary key references auth.users(id) on delete cascade,
  plan_key text, unlocked boolean, period_ends_at timestamptz, max_gift_ends_at timestamptz, max_gift_queue_ends_at timestamptz);
create function public.resolve_effective_plan_key(p_user_id uuid) returns text language sql as $$
  select plan_key from public.usage_entitlements where user_id = p_user_id $$;
`;
const PG_FILES = ["cloud_backup", "notebooks", "notebook_materials"];
const D1_FILES = ["0002_study_records.sql", "0003_notebook_study_settings.sql", "0004_study_conversations.sql", "0005_study_mcp.sql", "0006_notebook_materials.sql"];

interface Backend {
  store: MaterialStore;
  writable(value: boolean): Promise<void>;
  banned(value: boolean): Promise<void>;
  deleting(value: boolean): Promise<void>;
  authPresent(value: boolean): Promise<void>;
  setAuth(userId: string, value: boolean): Promise<void>;
  addBook(id: string, deleted?: boolean): Promise<void>;
  addAsset(materialId: string, part: string, sha: string, bytes: number, status?: string, updated?: string): Promise<void>;
  setMaterial(materialId: string, fields: Record<string, unknown>): Promise<void>;
  setRetention(value: string | null): Promise<void>;
  addSweep(userId: string, before: string): Promise<void>;
  snapshot(): Promise<unknown>;
  close(): Promise<void>;
}

async function postgres(): Promise<Backend> {
  const db = await postgresStudyDb([USER, OTHER], PG_FILES, PRELUDE);
  const client = pgClient(db);
  await db.query("insert into public.usage_entitlements(user_id, plan_key) values ($1, 'max'), ($2, 'max')", [USER, OTHER]);
  const store: MaterialStore = {
    rpc: async (name, params) => {
      if (["notebook_material_assets_cleanup_due", "notebook_material_retention_due", "notebook_material_account_sweeps_due", "notebook_material_tombstone_cleanup_due"].includes(name)) {
        try {
          const names = Object.keys(params), values = Object.values(params);
          const result = await db.query<Record<string, unknown>>(`select * from public.${name}(${names.map((param, i) => `${param} => $${i + 1}`).join(", ")})`, values);
          return { data: result.rows, error: null };
        } catch (error: any) { return { data: null, error: { message: error.message } }; }
      }
      return await client.rpc(name, params) as { data: any; error: any };
    },
    ownedMaterial: async (userId, materialId) => await client.from("notebook_materials").select("*").eq("user_id", userId).eq("id", materialId).is("deleted_at", null).maybeSingle() as any,
    listMaterials: async (userId, notebookId) => await client.from("notebook_materials").select("*").eq("user_id", userId).eq("notebook_id", notebookId).is("deleted_at", null).order("created_at") as any,
    liveMaterialIds: async () => { throw new Error("unused"); },
    unfinished: async () => { throw new Error("unused"); },
  };
  return {
    store,
    writable: async (value) => { await db.query("update public.usage_entitlements set plan_key = $2 where user_id = $1", [USER, value ? "max" : "pro"]); },
    banned: async (value) => { await db.query(`insert into public.account_restrictions(user_id,banned,banned_at,delete_after)
      values ($1,$2,$3,$4) on conflict(user_id) do update set banned=excluded.banned,banned_at=excluded.banned_at,delete_after=excluded.delete_after`,
      [USER, value, OLD, OLD]); },
    deleting: async (value) => { await db.query(`insert into public.account_restrictions(user_id,deleting) values ($1,$2)
      on conflict(user_id) do update set deleting=excluded.deleting`, [USER, value]); },
    authPresent: async (value) => { if (value) await db.query("insert into auth.users(id) values ($1) on conflict do nothing", [USER]);
      else await db.query("delete from auth.users where id = $1", [USER]); },
    setAuth: async (userId, value) => { if (value) await db.query("insert into auth.users(id) values ($1) on conflict do nothing", [userId]);
      else await db.query("delete from auth.users where id = $1", [userId]); },
    addBook: async (bookId, deleted = false) => { await db.query(`insert into public.study_records(user_id,record_type,local_id,payload,deleted_at)
      values($1,'notebook',$2,$3::jsonb,$4) on conflict(user_id,record_type,local_id) do update set deleted_at=excluded.deleted_at`,
      [USER, bookId, book(bookId), deleted ? OLD : null]); },
    addAsset: async (materialId, part, sha, bytes, status = "pending", updated = OLD) => { await db.query(`insert into public.notebook_material_assets(user_id,material_id,part,object_key,sha256,byte_size,status,updated_at)
      values($1,$2,$3,$4,$5,$6,$7,$8)`, [USER, materialId, part, key(materialId, part, sha), sha, bytes, status, updated]); },
    setMaterial: async (materialId, fields) => { for (const [field, value] of Object.entries(fields)) {
      assert.match(field, /^(status|original_key|pages_key|updated_at|deleted_at|section_id)$/);
      await db.query(`update public.notebook_materials set ${field} = $2 where id = $1`, [materialId, value]);
    } },
    setRetention: async (value) => { await db.query(`insert into public.notebook_material_retention(user_id,access_lost_at) values($1,$2)
      on conflict(user_id) do update set access_lost_at=excluded.access_lost_at`, [USER, value]); },
    addSweep: async (userId, before) => { await db.query(`insert into public.notebook_material_account_sweeps(user_id,not_before)
      values($1,$2) on conflict(user_id) do update set not_before=excluded.not_before`, [userId, before]); },
    snapshot: async () => {
      const materials = (await db.query(`select id,user_id,notebook_id,section_id,kind,title,byte_size,page_count,sha256,content_type,status,original_key,pages_key,outline,text_tokens,deleted_at is not null as deleted
        from public.notebook_materials order by id`)).rows;
      const assets = (await db.query(`select material_id,part,object_key,sha256,byte_size,status from public.notebook_material_assets order by object_key`)).rows;
      const retention = (await db.query(`select user_id,access_lost_at from public.notebook_material_retention order by user_id`)).rows;
      const sweeps = (await db.query(`select user_id,not_before from public.notebook_material_account_sweeps order by user_id`)).rows;
      return { materials, assets, retention, sweeps };
    },
    close: () => db.close(),
  };
}

async function sqlite(): Promise<Backend> {
  const d1 = createTestD1();
  for (const file of D1_FILES) d1.sqlite.exec(await readFile(new URL(`../d1/${file}`, import.meta.url), "utf8"));
  const writable = new Set([USER, OTHER]);
  const banned = new Set<string>();
  const deleting = new Set<string>();
  const present = new Set([USER, OTHER]);
  const facts: MaterialAccountFacts = {
    canWrite: async (userId) => writable.has(userId) && !banned.has(userId) && !deleting.has(userId),
    bannedPurgeDue: async (userId) => banned.has(userId),
    accountDeleting: async (userId) => deleting.has(userId),
    authUserExists: async (userId) => present.has(userId),
  };
  const store = createD1MaterialStore(d1, facts, { now: () => new Date(NOW) });
  const run = (sql: string, ...values: any[]) => d1.sqlite.prepare(sql).run(...values);
  return {
    store,
    writable: async (value) => { if (value) writable.add(USER); else writable.delete(USER); },
    banned: async (value) => { if (value) banned.add(USER); else banned.delete(USER); },
    deleting: async (value) => { if (value) deleting.add(USER); else deleting.delete(USER); },
    authPresent: async (value) => { if (value) present.add(USER); else present.delete(USER); },
    setAuth: async (userId, value) => { if (value) present.add(userId); else present.delete(userId); },
    addBook: async (bookId, deleted = false) => { run(`insert into study_records(id,user_id,record_type,local_id,payload,payload_bytes,updated_at,created_at,deleted_at)
      values(?,?,'notebook',?,?,?,?,?,?) on conflict(user_id,record_type,local_id) do update set deleted_at=excluded.deleted_at`,
      crypto.randomUUID(), USER, bookId, book(bookId), book(bookId).length, canonicalTimestamp(OLD), canonicalTimestamp(OLD), deleted ? canonicalTimestamp(OLD) : null); },
    addAsset: async (materialId, part, sha, bytes, status = "pending", updated = OLD) => { run(`insert into notebook_material_assets(user_id,material_id,part,object_key,sha256,byte_size,status,created_at,updated_at)
      values(?,?,?,?,?,?,?,?,?)`, USER, materialId, part, key(materialId, part, sha), sha, bytes, status, canonicalTimestamp(updated), canonicalTimestamp(updated)); },
    setMaterial: async (materialId, fields) => { for (const [field, value] of Object.entries(fields)) {
      assert.match(field, /^(status|original_key|pages_key|updated_at|deleted_at|section_id)$/);
      run(`update notebook_materials set ${field} = ? where id = ?`, field.endsWith("_at") && value ? canonicalTimestamp(String(value)) : value as any, materialId);
    } },
    setRetention: async (value) => { run(`insert into notebook_material_retention(user_id,access_lost_at,updated_at) values(?,?,?)
      on conflict(user_id) do update set access_lost_at=excluded.access_lost_at`, USER, value ? canonicalTimestamp(value) : null, canonicalTimestamp(NOW)); },
    addSweep: async (userId, before) => { run(`insert into notebook_material_account_sweeps(user_id,not_before) values(?,?)
      on conflict(user_id) do update set not_before=excluded.not_before`, userId, canonicalTimestamp(before)); },
    snapshot: async () => ({
      materials: d1.sqlite.prepare(`select id,user_id,notebook_id,section_id,kind,title,byte_size,page_count,sha256,content_type,status,original_key,pages_key,outline,text_tokens,deleted_at is not null as deleted from notebook_materials order by id`).all(),
      assets: d1.sqlite.prepare(`select material_id,part,object_key,sha256,byte_size,status from notebook_material_assets order by object_key`).all(),
      retention: d1.sqlite.prepare(`select user_id,access_lost_at from notebook_material_retention order by user_id`).all(),
      sweeps: d1.sqlite.prepare(`select user_id,not_before from notebook_material_account_sweeps order by user_id`).all(),
    }),
    close: async () => d1.sqlite.close(),
  };
}

const normalize = (value: any): any => {
  if (Array.isArray(value)) return value.map(normalize);
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return canonicalTimestamp(value.toISOString());
  return Object.fromEntries(Object.entries(value).filter(([field]) => !["created_at", "updated_at"].includes(field))
    .map(([field, item]) => [field, field === "outline" && typeof item === "string" ? JSON.parse(item)
      : field === "deleted" ? Boolean(item) : normalize(item)]));
};
const call = async (backend: Pick<Backend, "store">, name: MaterialRpcName, params: Record<string, unknown>) => {
  const answer = await backend.store.rpc(name, params);
  if (answer.error) return { error: String(answer.error.message) };
  if (["notebook_material_refresh_retention", "schedule_notebook_material_account_sweep"].includes(name) && answer.data === "") return null;
  return normalize(answer.data);
};
const prepare = (backend: Pick<Backend, "store">, n: number, notebook = "book-a", sha = hash(n), section: string | null = "section-1") => call(backend, "prepare_notebook_material", {
  p_user_id: USER, p_id: id(n), p_notebook_id: notebook, p_section_id: section, p_kind: "pdf", p_title: `File ${n}`, p_byte_size: 100,
  p_page_count: 2, p_sha256: sha, p_content_type: "application/pdf",
});
const reserve = (backend: Pick<Backend, "store">, materialId: string, part: string, sha: string, size: number, expected: string | null = null) =>
  call(backend, "reserve_notebook_material_asset", { p_user_id: USER, p_material_id: materialId, p_part: part,
    p_object_key: key(materialId, part, sha), p_sha256: sha, p_byte_size: size, p_expected_pages_sha256: expected });
const finalize = (backend: Pick<Backend, "store">, materialId: string, part: string, sha: string, expected: string | null = null) =>
  call(backend, "finalize_notebook_material_asset", { p_user_id: USER, p_material_id: materialId,
    p_object_key: key(materialId, part, sha), p_status: "ready", p_outline: [], p_text_tokens: 10, p_expected_pages_sha256: expected });
const result = async (backend: Backend, values: unknown[]) => ({ values, snapshot: normalize(await backend.snapshot()) });
function contract(name: string, scenario: (backend: Backend) => Promise<unknown>) {
  test(`materials PG/D1: ${name}`, async () => {
    const answers: unknown[] = [];
    for (const make of [postgres, sqlite]) {
      const backend = await make();
      try { answers.push(normalize(await scenario(backend))); } finally { await backend.close(); }
    }
    assert.deepEqual(answers[1], answers[0]);
  });
}

contract("prepare duplicate, book isolation, missing book, and twenty per book", async (b) => {
  await b.addBook("book-a"); await b.addBook("book-b");
  const values = [await prepare(b, 1), await prepare(b, 2, "book-a", hash(1)), await prepare(b, 3, "book-b", hash(1))];
  for (let n = 4; n <= 22; n++) values.push(await prepare(b, n));
  values.push(await prepare(b, 23), await prepare(b, 24, "missing"));
  assert.equal((values[1] as any).duplicate, true);
  assert.equal((values[2] as any).duplicate, false);
  assert.deepEqual(values.at(-2), { ok: false, reason: "quota" });
  assert.match((values.at(-1) as any).error, /notebook_not_found/);
  return result(b, values);
});

contract("reserve validates path, sizes, duplicate, account quota and publishes only confirmed keys", async (b) => {
  await b.addBook("book-a"); await prepare(b, 1);
  const m = id(1), values = [await reserve(b, m, "original", hash(1), 100), await reserve(b, m, "original", hash(1), 100)];
  values.push(await reserve(b, m, "pages", hash(2), 100));
  values.push(await reserve(b, m, "scan-0", hash(2), 100));
  values.push(await reserve(b, m, "original", hash(1), 101));
  values.push(await finalize(b, m, "original", hash(1)));
  values.push(await reserve(b, m, "pages", hash(2), 9_437_185));
  values.push(await reserve(b, m, "scan-1", hash(3), 921_601));
  values.push(await reserve(b, m, "pages", hash(2), 100));
  values.push(await finalize(b, m, "pages", hash(2)));
  values.push(await reserve(b, m, "pages", hash(2), 100));
  // Large counted pending artifacts reach the 2 GiB boundary without allocating R2 bytes.
  await b.addAsset(m, "scan-2", hash(30), 2_147_483_648 - 200);
  values.push(await reserve(b, m, "scan-3", hash(31), 1));
  assert.deepEqual(values[0], { ok: true, status: "pending" });
  assert.deepEqual(values[1], { ok: true, status: "pending" });
  assert.deepEqual(values[3], { ok: false, reason: "invalid" });
  assert.deepEqual(values[10], { ok: true, status: "ready" });
  assert.deepEqual(values.at(-1), { ok: false, reason: "quota" });
  return result(b, values);
});

contract("CAS, missing book, rollback and cleanup keep referenced bytes", async (b) => {
  await b.addBook("book-a"); await prepare(b, 1);
  const m = id(1), original = key(m, "original", hash(1));
  const values = [await reserve(b, m, "original", hash(1), 100), await finalize(b, m, "original", hash(1))];
  values.push(await call(b, "rollback_notebook_material_asset", { p_user_id: USER, p_material_id: m, p_object_key: original }));
  values.push(await call(b, "claim_notebook_material_asset_cleanup", { p_user_id: USER, p_material_id: m, p_object_key: original, p_before: null }));
  values.push(await call(b, "finish_notebook_material_asset_cleanup", { p_user_id: USER, p_material_id: m, p_object_key: original, p_before: NOW }));
  await b.addAsset(m, "scan-1", hash(3), 10);
  const scan = key(m, "scan-1", hash(3));
  values.push(await call(b, "claim_notebook_material_asset_cleanup", { p_user_id: USER, p_material_id: m, p_object_key: scan, p_before: NOW }));
  values.push(await call(b, "finish_notebook_material_asset_cleanup", { p_user_id: USER, p_material_id: m, p_object_key: scan, p_before: NOW }));
  await b.addBook("book-a", true);
  values.push(await reserve(b, m, "pages", hash(2), 100), await finalize(b, m, "original", hash(1)));
  assert.deepEqual(values.slice(2, 5), [false, false, false]);
  assert.deepEqual(values[5], true);
  assert.match((values.at(-1) as any).error, /notebook_not_found/);
  return result(b, values);
});

contract("delete, ban, retention, tombstone and abandoned claims recheck current state", async (b) => {
  await b.addBook("book-a"); await prepare(b, 1);
  const m = id(1), base = { p_user_id: USER, p_material_id: m };
  const values = [await call(b, "begin_notebook_material_banned_delete", base)];
  await b.banned(true);
  values.push(await call(b, "begin_notebook_material_banned_delete", base));
  values.push(await call(b, "finish_notebook_material_delete", base));
  values.push(await call(b, "finish_notebook_material_delete", base));
  await b.banned(false); await prepare(b, 2);
  await b.setRetention(PAST); await b.writable(false);
  values.push(await call(b, "begin_notebook_material_retention_delete", { ...base, p_material_id: id(2), p_cutoff: OLD }));
  await b.writable(true); await prepare(b, 3);
  values.push(await call(b, "begin_notebook_material_retention_delete", { ...base, p_material_id: id(3), p_cutoff: OLD }));
  values.push(await call(b, "begin_notebook_material_tombstone_delete", { ...base, p_material_id: id(3), p_notebook_id: "book-a" }));
  await b.addBook("book-a", true);
  values.push(await call(b, "begin_notebook_material_tombstone_delete", { ...base, p_material_id: id(3), p_notebook_id: "book-a" }));
  values.push(await call(b, "begin_notebook_material_abandoned_delete", { ...base, p_material_id: id(3), p_before: OLD }));
  assert.deepEqual(values, [false, true, true, false, true, false, false, true, true]);
  return result(b, values);
});

contract("move clears section, rejects duplicates and capacity", async (b) => {
  await b.addBook("book-a"); await b.addBook("book-b");
  await prepare(b, 1); await prepare(b, 2, "book-b", hash(1));
  const values = [await call(b, "move_notebook_materials", { p_user_id: USER, p_source_id: "book-a", p_destination_id: "book-b" })];
  await b.setMaterial(id(2), { deleted_at: OLD });
  values.push(await call(b, "move_notebook_materials", { p_user_id: USER, p_source_id: "book-a", p_destination_id: "book-b" }));
  assert.deepEqual(values, [{ ok: false, reason: "quota" }, { ok: true }]);
  return result(b, values);
});

contract("move rejects twenty-one combined materials", async (b) => {
  await b.addBook("book-a"); await b.addBook("book-b");
  await prepare(b, 1);
  for (let n = 2; n <= 21; n++) await prepare(b, n, "book-b");
  const move = await call(b, "move_notebook_materials", { p_user_id: USER, p_source_id: "book-a", p_destination_id: "book-b" });
  assert.deepEqual(move, { ok: false, reason: "quota" });
  const snapshot = await b.snapshot() as any;
  assert.equal(snapshot.materials.find((row: any) => row.id === id(1)).notebook_id, "book-a");
  return result(b, [move]);
});

contract("unreferenced asset cleanup and material tombstone remove counted bytes", async (b) => {
  await b.addBook("book-a"); await prepare(b, 1);
  const m = id(1);
  await reserve(b, m, "original", hash(1), 100);
  await finalize(b, m, "original", hash(1));
  await b.addAsset(m, "pages", hash(2), 17, "ready", OLD);
  const due = await call(b, "notebook_material_assets_cleanup_due", { p_before: NOW, p_limit: 30 }) as any[];
  assert.deepEqual(due.map((row) => row.object_key), [key(m, "pages", hash(2))]);
  const args = { p_user_id: USER, p_material_id: m, p_object_key: key(m, "pages", hash(2)), p_before: NOW };
  const values = [due, await call(b, "claim_notebook_material_asset_cleanup", args),
    await call(b, "finish_notebook_material_asset_cleanup", args)];
  assert.deepEqual(values.slice(1), [true, false], "fresh claim keeps counted metadata for 24-hour resweep");
  await b.setMaterial(m, { deleted_at: OLD, status: "deleting", original_key: null, pages_key: null });
  const tombstones = await call(b, "notebook_material_tombstone_cleanup_due", { p_before: NOW, p_limit: 20 }) as any[];
  assert.deepEqual(tombstones.map((row) => row.id), [m]);
  values.push(await call(b, "finish_notebook_material_tombstone_cleanup", { p_user_id: USER, p_material_id: m, p_before: NOW }));
  assert.equal(values.at(-1), true);
  return result(b, values);
});

contract("abandoned claim requires old pending activity, not just old creation", async (b) => {
  await b.addBook("book-a"); await prepare(b, 1);
  const args = { p_user_id: USER, p_material_id: id(1), p_before: "2026-10-12T00:00:00.000Z" };
  const values = [await call(b, "begin_notebook_material_abandoned_delete", args)];
  await b.setMaterial(id(1), { updated_at: OLD });
  values.push(await call(b, "begin_notebook_material_abandoned_delete", args));
  assert.deepEqual(values, [false, true]);
  return result(b, values);
});

contract("lost access starts ninety-day clock once and renewal clears it", async (b) => {
  await b.addBook("book-a"); await prepare(b, 1);
  await b.writable(false);
  const values = [await call(b, "notebook_material_refresh_retention", { p_user_id: USER })];
  const first = (await b.snapshot() as any).retention[0].access_lost_at;
  assert.ok(first, "first observed loss starts retention");
  await call(b, "notebook_material_refresh_retention", { p_user_id: USER });
  assert.equal(String((await b.snapshot() as any).retention[0].access_lost_at), String(first), "repeated observations preserve first loss");
  await b.setRetention(PAST);
  values.push(await call(b, "notebook_material_retention_due", { p_cutoff: OLD, p_limit: 20 }));
  await b.writable(true);
  values.push(await call(b, "notebook_material_retention_due", { p_cutoff: OLD, p_limit: 20 }));
  assert.deepEqual(values.slice(1), [[{ user_id: USER }], []]);
  return result(b, values);
});

contract("account sweeps survive Auth deletion and guard living identities", async (b) => {
  await b.deleting(true);
  const values = [await call(b, "schedule_notebook_material_account_sweep", { p_user_id: USER })];
  await b.addSweep(USER, OLD);
  values.push(await call(b, "notebook_material_account_sweeps_due", { p_before: NOW, p_limit: 20 }));
  values.push(await call(b, "finish_notebook_material_account_sweep", { p_user_id: USER }));
  assert.deepEqual(values.slice(1, 3), [[], false]);
  await b.authPresent(false);
  values.push(await call(b, "notebook_material_account_sweeps_due", { p_before: NOW, p_limit: 20 }));
  values.push(await call(b, "finish_notebook_material_account_sweep", { p_user_id: USER }));
  assert.equal((values[3] as any[])[0]?.user_id, USER);
  assert.equal(values[4], true);
  return result(b, values);
});

contract("sweep scans beyond living Auth markers across equal-time page boundaries", async (b) => {
  for (let n = 0; n < 31; n++) { await b.setAuth(id(n + 100), true); await b.addSweep(id(n + 100), OLD); }
  const target = id(999);
  await b.addSweep(target, OLD);
  const due = await call(b, "notebook_material_account_sweeps_due", { p_before: NOW, p_limit: 5 });
  assert.deepEqual((due as Array<{ user_id: string }>).map((row) => row.user_id), [target]);
  assert.equal(await call(b, "finish_notebook_material_account_sweep", { p_user_id: id(100) }), false);
  return result(b, [due]);
});

test("D1 rejects orphan asset with foreign keys enabled", async () => {
  const d1 = createTestD1();
  try {
    for (const file of D1_FILES) d1.sqlite.exec(await readFile(new URL(`../d1/${file}`, import.meta.url), "utf8"));
    assert.equal(d1.sqlite.prepare("PRAGMA foreign_keys").get()?.foreign_keys, 1);
    assert.throws(() => d1.sqlite.prepare(`insert into notebook_material_assets(user_id,material_id,part,object_key,sha256,byte_size,created_at,updated_at)
      values(?,?,?,?,?,?,?,?)`).run(USER, id(999), "original", key(id(999), "original", hash(1)), hash(1), 1, canonicalTimestamp(NOW), canonicalTimestamp(NOW)), /FOREIGN KEY/);
  } finally { d1.sqlite.close(); }
});

test("D1 reserve retries a lost revision without creating a partial asset", async () => {
  const d1 = createTestD1();
  try {
    for (const file of D1_FILES) d1.sqlite.exec(await readFile(new URL(`../d1/${file}`, import.meta.url), "utf8"));
    const payload = book("book-a");
    d1.sqlite.prepare(`insert into study_records(id,user_id,record_type,local_id,payload,payload_bytes,updated_at,created_at)
      values(?,?,'notebook',?,?,?,?,?)`).run(id(501), USER, "book-a", payload, payload.length, canonicalTimestamp(OLD), canonicalTimestamp(OLD));
    const facts: MaterialAccountFacts = {
      canWrite: async () => true, bannedPurgeDue: async () => false,
      accountDeleting: async () => false, authUserExists: async () => true,
    };
    const store = createD1MaterialStore(d1, facts, { now: () => new Date(NOW) });
    assert.equal((await prepare({ store }, 1) as any).ok, true);
    const originalBatch = d1.batch;
    let injected = 0;
    (d1 as any).batch = async (statements: any[]) => {
      if (!injected && statements.some((statement) => statement.sql === D1_MATERIAL_SQL.touchMaterial)) {
        injected += 1;
        d1.sqlite.prepare("update notebook_materials set revision = revision + 1 where id = ?").run(id(1));
      }
      return originalBatch(statements);
    };
    assert.deepEqual(await reserve({ store }, id(1), "original", hash(1), 100), { ok: true, status: "pending" });
    assert.equal(injected, 1);
    assert.equal(d1.sqlite.prepare("select revision from notebook_materials where id = ?").get(id(1))?.revision, 3);
    assert.equal(d1.sqlite.prepare("select count(*) as n from notebook_material_assets where material_id = ?").get(id(1))?.n, 1);
  } finally { d1.sqlite.close(); }
});
