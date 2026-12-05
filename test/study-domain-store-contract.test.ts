import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { backupStatus, createSupabaseBackupStore, pruneCloudHistoryRecords, pullRecords, pushRecords } from "../cloudflare/api/backup/store.ts";
import { createD1BackupStore, D1_BACKUP_SQL } from "../cloudflare/api/backup/d1Store.ts";
import { canonicalJson, canonicalTimestamp, postgresJsonbBytes, postgresJsonbText, timestampMicros } from "../cloudflare/api/backup/d1Encoding.ts";
import type { BackupStore } from "../cloudflare/api/backup/types.ts";
import { createTestD1 } from "./support-d1.ts";
import { pgClient, postgresStudyDb } from "./support-study-domain.ts";

// 同一套用例分别跑 PGlite（Supabase 版 SQL 函数 + createSupabaseBackupStore）和 D1 版（createD1BackupStore），
// 都经过 store.ts 的 push / pull / status / 历史修剪；比较时去掉服务端 id，并把时间换成同一种写法。
// （docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §4 与 PR 2a）

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const now = () => new Date("2026-10-19T12:00:00.000Z");

type Backend = {
  name: string;
  store: BackupStore;
  /** Bulk-insert rows directly (bypassing the store), e.g. to fill a type up to its limit. */
  fill(userId: string, recordType: string, count: number, prefix: string): Promise<void>;
  /** Directly rewrite one row's payload, as another writer would. */
  touchRow(userId: string, localId: string, payload: Record<string, unknown>): Promise<void>;
  close(): Promise<void>;
};

async function postgresBackend(): Promise<Backend> {
  const db = await postgresStudyDb([A, B]);
  return {
    name: "postgres",
    store: createSupabaseBackupStore(pgClient(db)),
    fill: async (userId, recordType, count, prefix) => {
      await db.query(`insert into public.study_records(user_id,record_type,local_id,payload,updated_at,created_at)
        select $1::uuid, $2, $3 || n, jsonb_build_object('n', n), $4::timestamptz, $4::timestamptz from generate_series(1, $5) n`,
      [userId, recordType, prefix, "2026-01-01T00:00:00Z", count]);
    },
    touchRow: async (userId, localId, payload) => {
      await db.query("update public.study_records set payload = $3::jsonb where user_id = $1 and local_id = $2", [userId, localId, JSON.stringify(payload)]);
    },
    close: () => db.close(),
  };
}

async function d1Backend(): Promise<Backend> {
  const d1 = createTestD1();
  d1.sqlite.exec(await readFile(new URL("../d1/0002_study_records.sql", import.meta.url), "utf8"));
  return {
    name: "d1",
    store: createD1BackupStore(d1),
    fill: async (userId, recordType, count, prefix) => {
      const insert = d1.sqlite.prepare(`insert into study_records(id,user_id,record_type,local_id,payload,payload_bytes,updated_at,created_at)
        values (?,?,?,?,?,?,?,?)`);
      d1.sqlite.exec("BEGIN");
      for (let n = 1; n <= count; n += 1) {
        insert.run(crypto.randomUUID(), userId, recordType, `${prefix}${n}`, JSON.stringify({ n }), 8 + String(n).length,
          "2026-01-01T00:00:00.000000Z", "2026-01-01T00:00:00.000000Z");
      }
      d1.sqlite.exec("COMMIT");
    },
    touchRow: async (userId, localId, payload) => {
      d1.sqlite.prepare("update study_records set payload = ?, revision = revision + 1 where user_id = ? and local_id = ?")
        .run(JSON.stringify(payload), userId, localId);
    },
    close: async () => d1.sqlite.close(),
  };
}

const iso = (value: string | null | undefined) => (value ? canonicalTimestamp(value) : value ?? null);
const normalized = (records: Array<Record<string, any>>): Array<Record<string, any>> => records
  .map(({ id: _id, ...record }): Record<string, any> => ({ ...record, updatedAt: iso(record.updatedAt), createdAt: iso(record.createdAt), deletedAt: iso(record.deletedAt) }))
  .sort((left, right) => `${left.recordType}:${left.localId}`.localeCompare(`${right.recordType}:${right.localId}`));

async function pullAll(store: BackupStore, userId: string, limit = 200) {
  const records: Array<Record<string, any>> = [];
  let afterId: string | null = null;
  for (let page = 0; page < 1000; page += 1) {
    const result: any = await pullRecords(store, userId, { limit, ...(afterId ? { afterId } : {}) }, now);
    records.push(...result.records);
    if (!result.hasMore) return records;
    afterId = result.nextAfterId;
  }
  throw new Error("pull did not finish");
}

const record = (localId: string, updatedAt: string, payload: Record<string, unknown> = { problem: localId }, extra: Record<string, unknown> = {}) =>
  ({ recordType: "mistake", localId, subject: "math", updatedAt, createdAt: "2026-10-01T00:00:00.000Z", payload, ...extra });

/** Run one scenario on both backends and require the same observable result. */
function contract(name: string, scenario: (backend: Backend) => Promise<unknown>) {
  test(`contract: ${name}`, async () => {
    const results: unknown[] = [];
    for (const make of [postgresBackend, d1Backend]) {
      const backend = await make();
      try { results.push(await scenario(backend)); } finally { await backend.close(); }
    }
    assert.deepEqual(results[1], results[0]);
  });
}

contract("push inserts, newer edits apply, older edits are skipped, tombstones stay, accounts are isolated", async ({ store }) => {
  const first = await pushRecords(store, A, { records: [record("m1", "2026-10-10T00:00:00.000Z"), record("m2", "2026-10-10T00:00:00.000Z")] }, now);
  const newer = await pushRecords(store, A, { records: [record("m1", "2026-10-11T00:00:00.000Z", { problem: "edited" })] }, now);
  const older = await pushRecords(store, A, { records: [record("m1", "2026-10-09T00:00:00.000Z", { problem: "stale" })] }, now);
  const deleted = await pushRecords(store, A, { records: [record("m2", "2026-10-12T00:00:00.000Z", {}, { deletedAt: "2026-10-12T00:00:00.000Z" })] }, now);
  await pushRecords(store, B, { records: [record("m1", "2026-10-10T00:00:00.000Z", { problem: "other account" })] }, now);
  const strip = ({ syncedAt: _s, ...rest }: any) => rest;
  return {
    results: [first, newer, older, deleted].map(strip),
    a: normalized(await pullAll(store, A)),
    b: normalized(await pullAll(store, B)),
    status: { ...(await backupStatus(store, A, { planKey: "pro" })), lastSyncAt: "checked separately" },
  };
});

contract("pull pages by id with afterId and offset, each row once", async ({ store }) => {
  await pushRecords(store, A, { records: Array.from({ length: 7 }, (_, i) => record(`p${i}`, "2026-10-10T00:00:00.000Z")) }, now);
  const byCursor = await pullAll(store, A, 3);
  const firstPage: any = await pullRecords(store, A, { limit: 3 }, now);
  const secondPage: any = await pullRecords(store, A, { limit: 3, offset: 3 }, now);
  const ids = byCursor.map((item) => item.id);
  return {
    count: byCursor.length,
    unique: new Set(ids).size,
    sorted: [...ids].sort().join() === ids.join(),
    offsetMatchesCursor: [...firstPage.records, ...secondPage.records].map((item: any) => item.id).join() === ids.slice(0, 6).join(),
    flags: [firstPage.hasMore, firstPage.nextOffset, secondPage.hasMore, secondPage.nextOffset],
  };
});

contract("a stale snapshot never applies; a re-read one does", async ({ store, touchRow }) => {
  await pushRecords(store, A, { records: [record("cas", "2026-10-10T00:00:00.000Z")] }, now);
  const [snapshot] = await store.readRecords(A, ["cas"]);
  await touchRow(A, "cas", { problem: "another writer" });
  const proposed = { subject: "math", payload: { problem: "mine" }, deleted_at: null, updated_at: "2026-10-11T00:00:00.000Z", created_at: snapshot.created_at };
  const stale = await store.compareAndSet(A, "mistake", "cas", snapshot, proposed);
  const absent = await store.compareAndSet(A, "mistake", "cas", null, proposed);
  const [fresh] = await store.readRecords(A, ["cas"]);
  const applied = await store.compareAndSet(A, "mistake", "cas", fresh, proposed);
  const [final] = await store.readRecords(A, ["cas"]);
  return { stale, absent, applied, payload: final.payload, sameId: final.id === snapshot.id };
});

contract("100 KiB is measured as octet_length(payload::text), not compact JSON", async ({ store }) => {
  // Many short keys: compact JSON stays under 100 KiB (the Worker's pre-check) but jsonb text adds ", " and ": ".
  const payloadOfSize = (target: number) => {
    const payload: Record<string, string> = {};
    for (let i = 0; i < 2000; i += 1) payload[`k${String(i).padStart(4, "0")}`] = "x";
    const base = postgresJsonbBytes({ ...payload, pad: "" });
    payload.pad = "y".repeat(target - base);
    assert.equal(postgresJsonbBytes(payload), target);
    assert.ok(new TextEncoder().encode(JSON.stringify(payload)).byteLength <= 100 * 1024);
    return payload;
  };
  const result = await pushRecords(store, A, { records: [record("fits", "2026-10-10T00:00:00.000Z", payloadOfSize(102400)),
    record("over", "2026-10-10T00:00:00.000Z", payloadOfSize(102401))] }, now);
  return { pushed: result.pushed, failed: result.failed, stored: (await pullAll(store, A)).map((item) => item.localId) };
});

contract("each type holds at most 5,000 rows, tombstones included; existing rows still update at the limit", async ({ store, fill }) => {
  await fill(A, "mistake", 4999, "fill-");
  const result = await pushRecords(store, A, { records: [record("last", "2026-10-10T00:00:00.000Z"), record("one-too-many", "2026-10-10T00:00:00.000Z")] }, now);
  const update = await pushRecords(store, A, { records: [record("fill-1", "2026-10-11T00:00:00.000Z", { problem: "edited at the limit" })] }, now);
  const otherType = await pushRecords(store, A, { records: [{ ...record("card", "2026-10-10T00:00:00.000Z"), recordType: "flashcard" }] }, now);
  const status = await backupStatus(store, A, { planKey: "pro" });
  return { pushed: result.pushed, failed: result.failed, updated: update.pushed, otherType: otherType.pushed, counts: status.counts };
});

contract("history keeps all rows; the legacy prune entry point never writes tombstones", async ({ store }) => {
  const records = Array.from({ length: 32 }, (_, i) => ({ recordType: "history", localId: `h${String(i).padStart(2, "0")}`,
    updatedAt: new Date(Date.UTC(2026, 9, 1, 0, 0, i)).toISOString(), payload: { question: `q${i}`, conclusion: "a" } }));
  // The oldest one claims a future clock relative to the prune time below, but is still ranked by its own time.
  records[0].updatedAt = "2026-10-01T00:00:00.000Z";
  await pushRecords(store, A, { records }, now);
  const pruned = await pruneCloudHistoryRecords(store, A, () => new Date("2026-09-30T00:00:00.000Z"));
  const again = await pruneCloudHistoryRecords(store, A, now);
  const rows = normalized(await pullAll(store, A)).filter((item) => item.deletedAt);
  assert.equal(pruned, 0);
  assert.equal(again, 0);
  assert.equal(rows.length, 0);
  assert.equal((await pullAll(store, A)).length, 32);
  return { pruned, again, tombstones: rows.map((item) => [item.localId, item.deletedAt, item.updatedAt, item.payload, item.subject]) };
});

contract("status counts active rows per type and reports the last sync", async ({ store }) => {
  const before = await backupStatus(store, A, { planKey: "pro" });
  await pushRecords(store, A, { records: [record("s1", "2026-10-10T00:00:00.000Z"), { ...record("s2", "2026-10-10T00:00:00.000Z"), recordType: "flashcard" },
    record("s3", "2026-10-10T00:00:00.000Z", {}, { deletedAt: "2026-10-10T00:00:00.000Z" })] }, now);
  const after = await backupStatus(store, A, { planKey: "pro" });
  return { before: [before.total, before.lastSyncAt], after: [after.counts, after.total, iso(after.lastSyncAt)] };
});

test("every D1 backup statement is scoped by user_id", () => {
  for (const [name, statement] of Object.entries(D1_BACKUP_SQL)) {
    const text = typeof statement === "function" ? statement(3) : statement;
    assert.match(text, /user_id\s*=\s*\?\d|VALUES \(\?1/, `${name} must bind user_id`);
    // Every subquery that reads study_records must also be scoped.
    for (const from of text.matchAll(/FROM study_records(?:\s+WHERE\s+([^)]*))?/g)) assert.match(from[1] ?? "", /user_id/, `${name}: ${from[0]}`);
  }
});

test("timestamps keep microseconds and compare as instants, as Postgres does", async () => {
  const db = await postgresStudyDb([A, B]);
  try {
    const inputs = ["2026-10-13T10:00:00.123456Z", "2026-10-13T18:00:00.123456+08:00", "2026-10-13 05:30:00.123456-04:30",
      "2026-10-13T10:00:00Z", "2026-10-13T10:00:00.1+00", "2026-10-13T10:00:00.1234565Z", "2026-12-31T23:59:59.9999996Z",
      "1970-01-01T00:00:00.000001Z", "1969-12-31T23:59:59.999999Z", "2026-02-28T23:00:00.5-01:00"];
    for (const input of inputs) {
      const { rows } = await db.query<{ t: string }>(`select to_char($1::timestamptz at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as t`, [input]);
      assert.equal(canonicalTimestamp(input), rows[0].t, input);
    }
  } finally { await db.close(); }
  assert.equal(canonicalTimestamp("2026-10-13T18:00:00.123456+08:00"), canonicalTimestamp("2026-10-13T10:00:00.123456Z"));
  assert.notEqual(canonicalTimestamp("2026-10-13T10:00:00.123457Z"), canonicalTimestamp("2026-10-13T10:00:00.123456Z"));
  assert.ok(canonicalTimestamp("2026-10-13T10:00:00.123457Z") > canonicalTimestamp("2026-10-13T10:00:00.123456Z"));
  assert.equal(timestampMicros("2026-10-13T10:00:00.123457Z") - timestampMicros("2026-10-13T10:00:00.123456Z"), 1n);
  for (const bad of ["2026-02-30T00:00:00Z", "2026-10-13", "+275760-09-13T00:00:00.000Z", "0050-01-01T00:00:00Z", "not a date"]) {
    assert.throws(() => canonicalTimestamp(bad), bad);
  }
});

test("jsonb text, key order and size match Postgres for tricky values", async () => {
  const db = await postgresStudyDb([A, B]);
  try {
    const values: unknown[] = [
      {}, [], { b: 1, a: 2, aa: 3, ä: 4, Z: 5 }, { nested: { list: [1, 2.5, -0, 1e21, 1.5e-7, 123456789.125], deep: [{ y: null, x: true }] } },
      { text: "引号\"反斜杠\\换行\n制表\t\u0001\u001f emoji 😀 é" }, [[], {}, [{}]], { "": "", " ": " " }, { big: 2 ** 53, small: -1e-10, neg: -42 },
    ];
    for (const value of values) {
      const json = JSON.stringify(value);
      const { rows } = await db.query<{ t: string; n: number }>("select $1::jsonb::text as t, octet_length($1::jsonb::text) as n", [json]);
      assert.equal(postgresJsonbText(value), rows[0].t, json);
      assert.equal(postgresJsonbBytes(value), rows[0].n, json);
      // Compact storage keeps jsonb key order and reads back to the same value.
      const { rows: compact } = await db.query<{ t: string }>("select $1::jsonb::text as t", [canonicalJson(value)]);
      assert.equal(compact[0].t, rows[0].t);
      assert.deepEqual(JSON.parse(canonicalJson(value)), JSON.parse(json));
    }
  } finally { await db.close(); }
  assert.throws(() => canonicalJson({ text: "nul \u0000" }));
  assert.throws(() => canonicalJson({ text: "lone \ud800" }));
});

test("D1 schema backstops: identity is immutable, the 5,000 limit holds without the Worker, upserts at the limit pass", async () => {
  const d1 = createTestD1();
  d1.sqlite.exec(await readFile(new URL("../d1/0002_study_records.sql", import.meta.url), "utf8"));
  d1.sqlite.exec(await readFile(new URL("../d1/0002_study_records.sql", import.meta.url), "utf8")); // repeatable
  const store = createD1BackupStore(d1);
  await pushRecords(store, A, { records: [record("x", "2026-10-10T00:00:00.000Z")] }, now);
  assert.throws(() => d1.sqlite.prepare("update study_records set local_id = 'y' where user_id = ?").run(A), /identity columns are immutable/);
  assert.throws(() => d1.sqlite.prepare("update study_records set updated_at = '2026-10-10T00:00:00.000Z' where user_id = ?").run(A), /CHECK/);
  const insert = d1.sqlite.prepare(`insert into study_records(id,user_id,record_type,local_id,payload,payload_bytes,updated_at,created_at)
    values (?,?,?,?,'{}',2,'2026-01-01T00:00:00.000000Z','2026-01-01T00:00:00.000000Z')
    on conflict (user_id, record_type, local_id) do update set revision = revision + 1`);
  d1.sqlite.exec("BEGIN");
  for (let n = 1; n < 5000; n += 1) insert.run(crypto.randomUUID(), A, "mistake", `raw-${n}`);
  d1.sqlite.exec("COMMIT");
  assert.throws(() => insert.run(crypto.randomUUID(), A, "mistake", "raw-5000"), /record limit reached/);
  insert.run(crypto.randomUUID(), A, "mistake", "raw-1");
  d1.sqlite.close();
});

test("a D1 push re-checks the account once before writing; a snapshot without a revision never overwrites", async () => {
  const d1 = createTestD1();
  d1.sqlite.exec(await readFile(new URL("../d1/0002_study_records.sql", import.meta.url), "utf8"));
  const checked: string[] = [];
  const store = createD1BackupStore(d1, { assertActive: async (userId) => { checked.push(userId); if (userId === B) throw Object.assign(new Error("banned"), { status: 403 }); } });
  await pushRecords(store, A, { records: [record("a1", "2026-10-10T00:00:00.000Z"), record("a2", "2026-10-10T00:00:00.000Z")] }, now);
  assert.deepEqual(checked, [A]);
  await assert.rejects(pushRecords(store, B, { records: [record("b1", "2026-10-10T00:00:00.000Z")] }, now), /banned/);
  assert.deepEqual(await store.readRecords(B, ["b1"]), []);
  const [row] = await store.readRecords(A, ["a1"]);
  const { revision: _revision, ...withoutRevision } = row;
  await assert.rejects(store.compareAndSet(A, "mistake", "a1", withoutRevision, { subject: null, payload: {}, deleted_at: null,
    updated_at: "2026-10-11T00:00:00.000Z", created_at: row.created_at }), (error: any) => error.statusCode === 503);
  await store.deleteUser(A);
  assert.deepEqual(await store.readRecords(A, ["a1", "a2"]), []);
  assert.equal((await store.status(A)).lastSyncAt, null);
});
