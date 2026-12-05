import test from "node:test";
import assert from "node:assert/strict";
import { createCloudStudySync, toCloudRecord, type CloudRecord } from "../src/cloudStudySync.ts";
import { pushRecords, pullRecords } from "../cloudflare/api/backup/store.ts";
import { NotebookCloudClient } from "./notebook-cloud-support.ts";
import { notebookMemoryStorage } from "./notebook-test-support.ts";
import { buildNotebookMigration } from "../src/notebooks/notebookMigration.ts";
import { readV2Queue, writeV2Queue } from "./fixtures/cloud-sync-v2-queue.ts";
import type { SupabaseClient } from "@supabase/supabase-js";

const old = "2026-10-01T10:01:00.000Z";
const newer = "2026-10-01T10:02:00.000Z";
const now = () => new Date("2026-10-01T10:03:00.000Z");
const record = (id = "m", stamp = old) => toCloudRecord("mistake", { id, problem: id, updatedAt: stamp })!;
const response = (data: Record<string, unknown>, status = 200) => Response.json(data, { status });
const pullResponse = () => response({ records: [], hasMore: false, syncedAt: now().toISOString() });
const pushResponse = () => response({ ok: true, action: "push", received: 1, skipped: 0, failed: [], pushed: 1, syncedAt: now().toISOString() });
const db = (client: NotebookCloudClient) => client as unknown as SupabaseClient;
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
async function settle() { for (let i = 0; i < 40; i += 1) await Promise.resolve(); }
function setup(fetchImpl: typeof fetch, options: Record<string, number> = {}) {
  const storage = notebookMemoryStorage();
  const sync = createCloudStudySync({ storage, fetchImpl, debounceMs: 100_000, pollMs: 0, ...options });
  sync.update({ userId: "user-a", enabled: true, accessToken: "fixture", getAccessToken: () => "fixture" });
  return { sync, storage };
}

for (const mutation of ["same-id", "new-id"] as const) {
  test(`late upload receipt retains a newer durable queue (${mutation})`, async () => {
    const first = deferred<Response>(); const began = deferred<void>(); const sent: CloudRecord[][] = [];
    const { sync, storage } = setup(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.action === "pull") return pullResponse();
      sent.push(body.records);
      if (sent.length === 1) { began.resolve(); return first.promise; }
      return pushResponse();
    });
    try {
      sync.schedule([record()]); const pending = sync.flush(); await began.promise;
      sync.schedule([record(mutation === "same-id" ? "m" : "n", newer)]);
      first.resolve(pushResponse()); await pending;
      assert.equal(sent.length, 2);
      assert.equal(sent[1][0].localId, mutation === "same-id" ? "m" : "n");
      assert.equal(sent[1][0].updatedAt, newer);
      assert.equal(sync.getState().pendingCount, 0);
      assert.equal(JSON.parse(storage.getItem("studywam-cloud-sync-queue-v1:user-a")!).items.length, 0);
    } finally { sync.destroy(); }
  });
}

for (const failure of ["per-record", "whole-request"] as const) {
  test(`late old ${failure} failure cannot poison a new queued version`, async () => {
    const first = deferred<Response>(); const began = deferred<void>(); let pushes = 0;
    const { sync } = setup(async (_url, init) => {
      if (JSON.parse(String(init?.body)).action === "pull") return pullResponse();
      pushes += 1; if (pushes === 1) { began.resolve(); return first.promise; } return pushResponse();
    });
    try {
      sync.schedule([record()]); const pending = sync.flush(); await began.promise; sync.schedule([record("m", newer)]);
      first.resolve(failure === "per-record" ? response({ ok: true, action: "push", received: 1, pushed: 0, skipped: 0, failed: [{ recordType: "mistake", localId: "m", reason: "invalid_payload" }] })
        : response({ reason: "internal_error" }, 503));
      await pending;
      assert.equal(sync.getState().permanentCount, 0);
      if (failure === "whole-request") { assert.equal(sync.getState().pendingCount, 1); await sync.flush(); }
      assert.equal(pushes, 2); assert.equal(sync.getState().pendingCount, 0);
    } finally { sync.destroy(); }
  });
}

test("temporary network and 5xx failures use bounded backoff and automatically recover after three failures", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); let pushes = 0;
  const { sync } = setup(async (_url, init) => {
    if (JSON.parse(String(init?.body)).action === "pull") return pullResponse();
    pushes += 1;
    if (pushes === 1 || pushes === 3) throw new TypeError("Failed to fetch");
    if (pushes === 2) return response({ reason: "internal_error" }, 503);
    return pushResponse();
  }, { retryBaseMs: 10, retryMaxMs: 20 });
  try {
    sync.schedule([record()]); await sync.flush(); assert.equal(pushes, 1);
    t.mock.timers.tick(9); await settle(); assert.equal(pushes, 1);
    t.mock.timers.tick(1); await settle(); assert.equal(pushes, 2);
    t.mock.timers.tick(20); await settle(); assert.equal(pushes, 3);
    assert.equal(sync.getState().pendingCount, 1); assert.equal(sync.getState().permanentCount, 0);
    t.mock.timers.tick(20); await settle(); assert.equal(pushes, 4); assert.equal(sync.getState().pendingCount, 0);
    t.mock.timers.tick(200); await settle(); assert.equal(pushes, 4);
  } finally { sync.destroy(); t.mock.timers.reset(); }
});

test("v2 migration revives only known transient failures and persists policy v3 once", async () => {
  const { sync, storage } = setup(async () => response({ reason: "internal_error" }, 503));
  storage.setItem("studywam-cloud-sync-queue-v1:user-a", JSON.stringify({ version: 2, items: [
    { key: "mistake:network", record: record("network"), attempts: 3, status: "permanent", reason: "Failed to fetch" },
    { key: "mistake:validation", record: record("validation"), attempts: 1, status: "permanent", reason: "invalid_payload" },
    { key: "mistake:large", record: record("large"), attempts: 0, status: "permanent", reason: "payload_too_large" },
    { key: "mistake:unknown", record: record("unknown"), attempts: 3, status: "permanent", reason: "unknown_server_reason" },
  ] }));
  try {
    await sync.start(); const queue = JSON.parse(storage.getItem("studywam-cloud-sync-queue-v1:user-a")!);
    assert.equal(queue.version, 2); assert.equal(queue.retryPolicyVersion, 3); assert.equal(queue.items[0].status, "pending");
    assert.equal(queue.items[0].attempts, 0); assert.equal(sync.getState().permanentCount, 3);
    queue.items[0].attempts = 4; storage.setItem("studywam-cloud-sync-queue-v1:user-a", JSON.stringify(queue));
    await sync.start(); assert.equal(JSON.parse(storage.getItem("studywam-cloud-sync-queue-v1:user-a")!).items[0].attempts, 4);
    // A writer losing unknown fields cannot make this one-time rescue repeat.
    delete queue.retryPolicyVersion; queue.items[0].status = "permanent"; queue.items[0].reason = "Failed to fetch";
    storage.setItem("studywam-cloud-sync-queue-v1:user-a", JSON.stringify(queue));
    await sync.start(); assert.equal(JSON.parse(storage.getItem("studywam-cloud-sync-queue-v1:user-a")!).items[0].status, "permanent");
  } finally { sync.destroy(); }
});

test("old-account upload receipt cannot write the new account queue", async () => {
  const first = deferred<Response>(); const began = deferred<void>();
  const { sync, storage } = setup(async (_url, init) => {
    if (JSON.parse(String(init?.body)).action === "pull") return pullResponse(); began.resolve(); return first.promise;
  });
  try {
    sync.schedule([record()]); const pending = sync.flush(); await began.promise;
    sync.update({ userId: "user-b", accessToken: "second" }); sync.schedule([record("b", newer)]);
    first.resolve(pushResponse()); await pending;
    assert.equal(JSON.parse(storage.getItem("studywam-cloud-sync-queue-v1:user-a")!).items.length, 1);
    assert.equal(JSON.parse(storage.getItem("studywam-cloud-sync-queue-v1:user-b")!).items[0].record.localId, "b");
  } finally { sync.destroy(); }
});

test("client performs a full pull on every run and uses keyset when available, offset for legacy server", async () => {
  for (const keyset of [false, true]) {
    const pulls: Record<string, any>[] = []; let pages = 0;
    const { sync } = setup(async (_url, init) => {
      const body = JSON.parse(String(init?.body)); assert.equal(body.action, "pull"); pulls.push(body); pages += 1;
      return response({ records: [], hasMore: pages % 2 === 1, nextOffset: 200,
        ...(keyset ? { nextAfterId: "00000000-0000-4000-8000-000000000200" } : {}), syncedAt: now().toISOString() });
    });
    try {
      await sync.flush(); await sync.flush();
      assert.equal(pulls.length, 4); assert.equal(pulls[2].offset, 0);
      assert.equal(pulls[0].since, undefined); assert.equal(pulls[2].since, undefined);
      assert.equal(pulls[1].afterId, keyset ? "00000000-0000-4000-8000-000000000200" : undefined);
      assert.equal(pulls[1].offset, 200);
    } finally { sync.destroy(); }
  }
});

test("legacy since cannot hide an offline early edit uploaded later or an older clock record", async () => {
  const client = new NotebookCloudClient();
  await pushRecords(db(client), "user-a", { records: [record("late", old), record("slow", "2020-01-01T00:00:00.000Z")] }, now);
  const pulled = await pullRecords(db(client), "user-a", { since: newer }, now);
  assert.deepEqual(pulled.records.map((value) => value.localId).sort(), ["late", "slow"]);
  assert.equal(pulled.pullMode, "full");
  assert.equal(pulled.since, newer);
});

test("id keyset remains stable when timestamps change; smaller new ids arrive on the next full round", async () => {
  const client = new NotebookCloudClient();
  await pushRecords(db(client), "user-a", { records: [record("one"), record("two"), record("three")] }, now);
  const first = await pullRecords(db(client), "user-a", { limit: 1 }, now);
  client.tables.study_records[0].updated_at = "2099-01-01T00:00:00.000Z";
  client.tables.study_records.push({ ...client.tables.study_records[0], id: "00000000-0000-4000-7000-000000000001", local_id: "inserted-earlier" });
  const second = await pullRecords(db(client), "user-a", { limit: 2, afterId: first.nextAfterId }, now);
  assert.deepEqual(second.records.map((value) => value.localId), ["two", "three"]);
  const nextRound = await pullRecords(db(client), "user-a", { limit: 200 }, now);
  assert.equal(nextRound.records.length, 4);
  assert.equal(nextRound.records[0].localId, "inserted-earlier");
});

for (const type of ["mistake", "notebook"] as const) {
  test(`concurrent stale reads remerge after database CAS (${type})`, async () => {
    const client = new NotebookCloudClient(); const original = client.rpc.bind(client); const secondDone = deferred<void>(); let attempts = 0;
    client.rpc = async (name, args) => {
      attempts += 1;
      if (attempts === 1) await secondDone.promise;
      const result = await original(name, args); if (attempts === 2) secondDone.resolve(); return result;
    };
    const book = (chapter: string, stamp: string) => toCloudRecord("notebook", buildNotebookMigration({ entries: [{ id: chapter, subject: "physics", chapter }], flashcards: [], now: stamp }).notebooks[0])!;
    const a = type === "mistake" ? record("m", old) : book("Mechanics", old);
    const b = type === "mistake" ? { ...record("m", newer), payload: { problem: "new" } } : book("Electricity", newer);
    await Promise.all([pushRecords(db(client), "user-a", { records: [a] }, now), pushRecords(db(client), "user-a", { records: [b] }, now)]);
    const stored = client.tables.study_records[0];
    if (type === "mistake") { assert.equal(stored.updated_at, newer); assert.equal(stored.payload.problem, "new"); }
    else assert.deepEqual(stored.payload.sections.map((s: any) => s.name).sort(), ["Electricity", "Mechanics"]);
    assert.ok(attempts >= (type === "notebook" ? 3 : 2));
  });
}

for (const fault of ["missing", "invalid", "contention"] as const) {
  test(`CAS ${fault} cannot fall back to unconditional writes`, async () => {
    const client = new NotebookCloudClient(); let calls = 0;
    client.rpc = async () => { calls += 1; return fault === "missing" ? { data: null as any, error: { code: "PGRST202" } as any }
      : { data: fault === "invalid" ? {} : { applied: false }, error: null } as any; };
    await assert.rejects(pushRecords(db(client), "user-a", { records: [record()] }, now), (error: any) => error.statusCode === 503);
    assert.equal(client.tables.study_records.length, 0); assert.equal(calls, fault === "contention" ? 5 : 1);
  });
}

test("custom history title survives sanitized summary round trip", async () => {
  const client = new NotebookCloudClient();
  const history = toCloudRecord("history", { id: "h", title: "  My saved title  ", problem: "problem", updatedAt: old, messages: [{ role: "assistant", displayText: "answer" }] })!;
  history.payload.image = "data:image/png;base64,no";
  await pushRecords(db(client), "user-a", { records: [history] }, now);
  const pulled = await pullRecords(db(client), "user-a", {}, now);
  assert.equal(pulled.records[0].payload.title, "My saved title"); assert.equal(pulled.records[0].payload.image, undefined);
});

for (const fault of ["html", "empty", "unknown-failure", "invalid-failure", "invalid-count"] as const) {
  test(`an unconfirmed HTTP 200 receipt preserves pending (${fault})`, async () => {
    const { sync, storage } = setup(async (_url, init) => {
      if (JSON.parse(String(init?.body)).action === "pull") return pullResponse();
      if (fault === "html") return new Response("<html>upstream error</html>", { status: 200 });
      const base = { ok: true, action: "push", received: 1, pushed: 0, skipped: 0, failed: [] as Record<string, unknown>[] };
      return response(fault === "empty" ? {} : fault === "unknown-failure" ? { ...base, failed: [{ recordType: "mistake", localId: "not-sent", reason: "invalid_payload" }] }
        : fault === "invalid-failure" ? { ...base, failed: [{ recordType: "mistake", localId: "m" }] }
          : { ...base, pushed: 2 });
    });
    try {
      sync.schedule([record()]); await sync.flush();
      assert.equal(sync.getState().pendingCount, 1); assert.equal(sync.getState().permanentCount, 0);
      const queue = JSON.parse(storage.getItem("studywam-cloud-sync-queue-v1:user-a")!);
      assert.equal(queue.acknowledged["mistake:m"], undefined);
      assert.equal(queue.items[0].record.updatedAt, old);
      assert.equal(queue.items[0].lastError, "cloud_backup_write_unconfirmed");
    } finally { sync.destroy(); }
  });
}

test("identified validation and exact database row limits fail per record, not a valid sibling", async () => {
  const client = new NotebookCloudClient(); const original = client.rpc.bind(client);
  client.rpc = async (name, args) => args.p_local_id === "capacity" ? { data: null as any, error: { code: "23514", message: "study_records per-user record limit reached" } as any } : original(name, args);
  const pushed = await pushRecords(db(client), "user-a", { records: [record("valid"), { ...record("invalid"), payload: [] }, record("capacity")] }, now);
  assert.equal(pushed.received, 3); assert.equal(pushed.pushed, 1); assert.equal(pushed.skipped, 0);
  assert.deepEqual(pushed.failed.map((r) => r.reason).sort(), ["invalid_payload", "record_limit_reached"]);
  assert.deepEqual(client.tables.study_records.map((r) => r.local_id), ["valid"]);
});

test("equal logical timestamps retain the existing whole-record LWW tie rule", async () => {
  const client = new NotebookCloudClient();
  await pushRecords(db(client), "user-a", { records: [record()] }, now);
  const result = await pushRecords(db(client), "user-a", { records: [{ ...record(), payload: { problem: "different same timestamp" } }] }, now);
  assert.equal(result.pushed, 0); assert.equal(result.skipped, 1);
  assert.equal(client.tables.study_records[0].payload.problem, "m");
});

test("an unidentified malformed record rejects the batch before any write", async () => {
  const client = new NotebookCloudClient();
  await assert.rejects(pushRecords(db(client), "user-a", { records: [record(), null] }, now), (error: any) => error.statusCode === 400 && error.reason === "invalid_record");
  assert.equal(client.tables.study_records.length, 0);
});

test("cached v2 reader/writer preserves new pending tombstones and retry policy metadata", async () => {
  const { sync, storage } = setup(async () => pullResponse());
  try {
    sync.schedule([{ ...record("deleted-a"), deletedAt: old, payload: {} }]);
    const legacy = readV2Queue(storage, "user-a");
    assert.equal(legacy.items.length, 1); assert.equal(legacy.items[0].record.deletedAt, old);
    assert.equal(legacy.version, 2); assert.equal(legacy.retryPolicyVersion, 3);
    legacy.items.push({ key: "mistake:deleted-b", record: { ...record("deleted-b"), deletedAt: old, payload: {} }, attempts: 0, status: "pending", reason: null, lastError: null, lastAttemptAt: null });
    writeV2Queue(storage, "user-a", legacy);
    sync.update({ accessToken: "second-token" });
    assert.equal(sync.getState().pendingCount, 2);
    assert.equal(JSON.parse(storage.getItem("studywam-cloud-sync-queue-v1:user-a")!).retryPolicyVersion, 3);
  } finally { sync.destroy(); }
});
