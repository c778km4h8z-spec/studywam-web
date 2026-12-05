import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import { selectBackupStore, studyRecordsStoreMode } from "../cloudflare/api/backup/storeSelection.ts";
import { pruneCloudHistoryRecords, pullRecords, pushRecords } from "../cloudflare/api/backup/store.ts";
import { createCloudBackupHandler } from "../cloudflare/api/handlers/cloud-backup.ts";
import { PRODUCT_MODES } from "../shared/productMode.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import { createTestD1 } from "./support-d1.ts";

// STUDY_RECORDS_STORE（docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §4 第三项）：
// 未设置 = supabase；readonly 冻结写入；d1 走 STUDY_DB；取值不明或 d1 没绑定都返回 503，绝不退回旧库。

const A = "11111111-1111-4111-8111-111111111111";
const now = () => new Date("2026-10-19T12:00:00.000Z");
const record = (localId: string) => ({ recordType: "mistake", localId, updatedAt: "2026-10-10T00:00:00.000Z", payload: { problem: localId } });

/** A Supabase stand-in that records which table / RPC each call touched and serves one stored row. */
function fakeSupabase() {
  const calls: string[] = [];
  const row = { id: "00000000-0000-4000-8000-000000000001", record_type: "mistake", local_id: "old", subject: null,
    payload: { problem: "old" }, deleted_at: null, updated_at: "2026-10-01T00:00:00+00:00", created_at: "2026-10-01T00:00:00+00:00" };
  const from = (table: string) => {
    let kind = "select";
    const builder: any = {
      select: () => builder, eq: () => builder, in: () => builder, gt: () => builder, is: () => builder, order: () => builder, range: () => builder,
      upsert: () => { kind = "upsert"; return builder; },
      maybeSingle: async () => { calls.push(`${table}:${kind}`); return { data: null, error: null }; },
      then: (resolve: (value: unknown) => unknown) => { calls.push(`${table}:${kind}`); return Promise.resolve({ data: table === "study_records" ? [row] : null, error: null }).then(resolve); },
    };
    return builder;
  };
  const rpc = async (name: string) => { calls.push(`rpc:${name}`); return { data: name === "study_backup_prune_history" ? 0 : { applied: true }, error: null }; };
  return { client: { from, rpc } as unknown as SupabaseClient, calls };
}

async function boundD1() {
  const d1 = createTestD1();
  d1.sqlite.exec(await readFile(new URL("../d1/0002_study_records.sql", import.meta.url), "utf8"));
  return d1;
}

test("mode parsing: unset is supabase, values are trimmed and case-insensitive, anything else is unknown", () => {
  assert.equal(studyRecordsStoreMode({}), "supabase");
  assert.equal(studyRecordsStoreMode({ STUDY_RECORDS_STORE: "" }), "supabase");
  assert.equal(studyRecordsStoreMode({ STUDY_RECORDS_STORE: " ReadOnly " }), "readonly");
  assert.equal(studyRecordsStoreMode({ STUDY_RECORDS_STORE: "D1" }), "d1");
  assert.equal(studyRecordsStoreMode({ STUDY_RECORDS_STORE: "sqlite" }), null);
});

test("an unknown mode or d1 without the binding fails closed with 503 instead of falling back to Supabase", () => {
  const { client, calls } = fakeSupabase();
  const log: string[] = [];
  assert.throws(() => selectBackupStore({ STUDY_RECORDS_STORE: "sqlite" }, client, { log: (message) => log.push(message) }),
    (error: any) => error.statusCode === 503 && error.reason === "study_records_store_invalid");
  assert.throws(() => selectBackupStore({ STUDY_RECORDS_STORE: "d1" }, client, { log: (message) => log.push(message) }),
    (error: any) => error.statusCode === 503 && error.reason === "study_records_store_unbound");
  assert.deepEqual(log, ["study_records_store_invalid", "study_records_d1_unbound"]);
  assert.deepEqual(calls, []);
});

test("readonly: push is refused before any read or write; pull and retention skip their writes", async () => {
  const { client, calls } = fakeSupabase();
  const store = selectBackupStore({ STUDY_RECORDS_STORE: "readonly" }, client);
  await assert.rejects(pushRecords(store, A, { records: [record("new")] }, now),
    (error: any) => error.statusCode === 503 && error.reason === "cloud_backup_readonly");
  assert.deepEqual(calls, []);
  assert.equal(await pruneCloudHistoryRecords(store, A, now), 0);
  const pulled: any = await pullRecords(store, A, {}, now);
  assert.equal(pulled.records[0].localId, "old");
  assert.deepEqual(calls, ["study_records:select"]);
});

test("supabase mode calls CAS and sync state, never the legacy retention RPC", async () => {
  const { client, calls } = fakeSupabase();
  const store = selectBackupStore({}, client);
  await pruneCloudHistoryRecords(store, A, now);
  await pushRecords(store, A, { records: [record("new")] }, now);
  assert.deepEqual(calls, ["study_records:select", "rpc:study_backup_compare_and_set", "study_backup_sync_state:upsert"]);
});

test("d1 mode writes only to STUDY_DB and re-checks the account once per push", async () => {
  const { client, calls } = fakeSupabase();
  const d1 = await boundD1();
  const checked: string[] = [];
  const store = selectBackupStore({ STUDY_RECORDS_STORE: "d1", STUDY_DB: d1 }, client, { assertActive: async (_client, userId) => { checked.push(userId); } });
  const pushed = await pushRecords(store, A, { records: [record("one"), record("two")] }, now);
  assert.equal(pushed.pushed, 2);
  assert.deepEqual(checked, [A]);
  assert.deepEqual(calls, []);
  const rows = d1.sqlite.prepare("select local_id, user_id from study_records order by local_id").all();
  assert.deepEqual(rows.map((row: any) => [row.local_id, row.user_id]), [["one", A], ["two", A]]);
});

test("the handler serves push and pull from D1 in d1 mode and answers 503 for an unknown mode", async () => {
  const { client, calls } = fakeSupabase();
  const d1 = await boundD1();
  const handler = createCloudBackupHandler({
    getClient: () => client,
    requireUser: async () => ({ id: A }) as any,
    getProductMode: async () => PRODUCT_MODES.allFree,
    now,
  });
  const post = (env: CloudflareEnv, body: Record<string, unknown>) => handler(new Request("https://example.test/api/cloud-backup",
    { method: "POST", body: JSON.stringify(body) }), env);
  // assertAccountActive reads account_restrictions through the client; the fake answers "not banned".
  const env = { STUDY_RECORDS_STORE: "d1", STUDY_DB: d1 } as unknown as CloudflareEnv;
  const push = await post(env, { action: "push", records: [record("via-handler")] });
  assert.equal(push.status, 200);
  assert.equal((await push.json() as any).pushed, 1);
  const pull = await post(env, { action: "pull" });
  const pulled = await pull.json() as any;
  assert.deepEqual(pulled.records.map((item: any) => item.localId), ["via-handler"]);
  assert.match(pulled.records[0].updatedAt, /^2026-10-10T00:00:00\.000000Z$/);
  assert.deepEqual(calls, ["account_restrictions:select"]);
  const bad = await post({ STUDY_RECORDS_STORE: "sqlite" } as unknown as CloudflareEnv, { action: "status" });
  assert.equal(bad.status, 503);
  assert.equal((await bad.json() as any).reason, "study_records_store_invalid");
});
