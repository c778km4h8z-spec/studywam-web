import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { indexedDB } from "fake-indexeddb";
import {
  clearReplyRecoveries, getReplyRecovery, prepareReplyRecovery, retryFailedReplyRecovery, storeReplyResponse,
  listReplyRecoveries, stopReplyRecovery, acknowledgeReplyCancellation, finishReplyRecovery,
  type ReplyRecoveryIdentity, type ReplyRecoveryRecord,
  stopUnadmittedReplyRecovery, findStoppedReplyRecovery,
} from "../src/ai/replyRecoveryStorage.ts";
import { readAllHistorySessionsRaw, saveHistorySession } from "../src/localStudyStorage.ts";
import { canonicalSession, contentHash } from "../shared/conversationCloud.ts";
import { cancelDurableStudyReply } from "../src/ai/durableStudyReply.ts";

// A genuinely frozen old tab: execute PR14's exact original TypeScript bytes.
// Only its relative imports resolve to the shared copy/history dependencies;
// no current recovery export replaces or monkey-patches its implementation.
const root = fileURLToPath(new URL("../", import.meta.url));
const provenance = JSON.parse(await readFile(new URL("./fixtures/pr14-reply-recovery-storage.provenance.json", import.meta.url), "utf8")) as { commit: string; sha256: string };
const source = await readFile(new URL("./fixtures/pr14-reply-recovery-storage.ts.txt", import.meta.url));
assert.equal(provenance.commit, "4dea8f210d7d8e94932ebf49086bd5179f1ef05b");
assert.equal(createHash("sha256").update(source).digest("hex"), provenance.sha256);
const fixtureDir = await mkdtemp(resolve(tmpdir(), "studywam-frozen-pr14-"));
const fixturePath = resolve(fixtureDir, "replyRecoveryStorage.ts");
await writeFile(fixturePath, source);
const vite = await createServer({ root, configFile: false, envFile: false, cacheDir: resolve(fixtureDir, "cache"),
  server: { middlewareMode: true, hmr: false, watch: null, fs: { allow: [root, fixtureDir] } }, appType: "custom", logLevel: "silent",
  optimizeDeps: { noDiscovery: true, include: [] },
  plugins: [{ name: "frozen-pr14-relative-dependencies", enforce: "pre", resolveId(id, importer) {
    if (importer !== fixturePath || !id.startsWith(".")) return;
    return resolve(root, "src/ai", id);
  } }],
});
type LegacyStorage = Pick<typeof import("../src/ai/replyRecoveryStorage.ts"), "getReplyRecovery" | "storeReplyResponse" | "stopReplyRecovery" | "acknowledgeReplyCancellation" | "finishReplyRecovery" | "listReplyRecoveries" | "clearReplyRecoveries" | "finishSessionReplyRecoveries" | "stopSessionReplyRecoveries" | "finishDiscoveryRecoveries" | "saveDiscoveryQueue">;
const legacy = await vite.ssrLoadModule(fixturePath) as LegacyStorage;
test.after(async () => { await vite.close(); await rm(fixtureDir, { recursive: true, force: true }); });
Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
const key = "session:student";
const failedResponse = { statusCode: 502, body: JSON.stringify({ reason: "stream_failed", error: "Fixture settled terminal failure", usageRefunded: true }) };
const oldLateResponse = { statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: "LATE OLD ATTEMPT RESPONSE" }] }) };
const newResponse = { statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: "CURRENT NEW ATTEMPT RESPONSE" }] }) };

async function recoveryDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("studywam-reply-recovery-v1", 1);
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
}
async function rawOwnerRecords(ownerId: string): Promise<ReplyRecoveryRecord[]> {
  const db = await recoveryDb();
  try { return await new Promise<ReplyRecoveryRecord[]>((resolve, reject) => {
    const tx = db.transaction("pending", "readonly");
    const request = tx.objectStore("pending").index("ownerId").getAll(ownerId);
    request.onsuccess = () => resolve(request.result.map((row: ReplyRecoveryRecord | { record: ReplyRecoveryRecord }) => "record" in row ? row.record : row)); request.onerror = () => reject(request.error);
  }); } finally { db.close(); }
}
async function ageRecord(record: ReplyRecoveryRecord) {
  const db = await recoveryDb();
  try { await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("pending", "readwrite");
    const store = tx.objectStore("pending"), request = store.get(record.id);
    request.onsuccess = () => {
      const row = request.result as ReplyRecoveryRecord | { record: ReplyRecoveryRecord };
      const aged = { ...record, createdAt: Date.now() - 8 * 24 * 60 * 60_000 };
      store.put("record" in row ? { ...row, record: aged } : aged);
    };
    tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error);
  }); } finally { db.close(); }
}
async function removeFixtureRecord(record: ReplyRecoveryRecord) {
  const db = await recoveryDb();
  try { await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("pending", "readwrite"); tx.objectStore("pending").delete(record.id);
    tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error);
  }); } finally { db.close(); }
}

async function fixture(label: string, kind: "reply" | "discovery" = "reply") {
  const ownerId = `combined-explicit-retry-legacy-${label}`;
  await clearReplyRecoveries(ownerId);
  await saveHistorySession({ ownerId, id: "session", updatedAt: new Date().toISOString(), messages: [
    { id: "student", role: "user", displayText: "Fixture original student turn" },
    { id: "reply", role: "assistant", displayText: "", generationStatus: "incomplete" },
  ] }, { prune: false });
  const identity: ReplyRecoveryIdentity = { ownerId, sessionId: "session", studentMessageId: "student", replyMessageId: "reply", kind, snapshot: { fixture: "original input" } };
  const old = await prepareReplyRecovery(identity, key, "chat", { subject: "math", mode: "chat", messages: [{ role: "user", content: "Fixture original input" }], webSearch: true });
  await storeReplyResponse(ownerId, key, failedResponse, old.jobId, { jobId: old.jobId, executionStatus: "failed", billingStatus: "refunded" });
  const next = await retryFailedReplyRecovery(ownerId, key, old.jobId);
  return { ownerId, old, next, identity };
}

test("frozen PR14 legacy tab: unfenced late response cannot contaminate the current retry attempt", async () => {
  const { ownerId, next } = await fixture("late-response");
  await legacy.storeReplyResponse(ownerId, key, oldLateResponse);
  const current = await getReplyRecovery(ownerId, key);
  assert.equal(current?.jobId, next.jobId, "the new pointer must not roll back to the old job");
  assert.equal(current?.state, "pending", "old source code cannot mark the new task complete");
  assert.equal(current?.response, undefined, "an old completion cannot become the new paid attempt's answer");
});

test("frozen PR14 legacy tab: original failed receipt remains readable at its unchanged record id", async () => {
  const { ownerId, old, next } = await fixture("original-readable");
  const oldView = await legacy.getReplyRecovery(ownerId, key);
  assert.equal(oldView?.id, old.id);
  assert.equal(oldView?.jobId, old.jobId);
  assert.equal(oldView?.state, "failed");
  assert.deepEqual(oldView?.response, failedResponse);
  assert.notEqual(next.id, old.id);
  assert.equal((await getReplyRecovery(ownerId, key))?.jobId, next.jobId);
  assert.deepEqual((await listReplyRecoveries(ownerId)).map(record => record.jobId), [next.jobId]);
});

test("frozen PR14 legacy tab: Stop and cancellation acknowledgement cannot stop or acknowledge the new attempt", async () => {
  const { ownerId, old, next } = await fixture("old-stop-ack");
  await legacy.stopReplyRecovery(ownerId, key);
  await legacy.acknowledgeReplyCancellation(ownerId, key);
  const oldView = await legacy.getReplyRecovery(ownerId, key);
  assert.equal(oldView?.jobId, old.jobId);
  assert.equal(oldView?.state, "stopped");
  assert.equal(oldView?.cancelAck, true);
  const current = await getReplyRecovery(ownerId, key);
  assert.equal(current?.jobId, next.jobId);
  assert.equal(current?.state, "pending");
  assert.notEqual(current?.cancelAck, true);
  await stopReplyRecovery(ownerId, key, undefined, next.jobId);
  await legacy.acknowledgeReplyCancellation(ownerId, key);
  assert.notEqual((await getReplyRecovery(ownerId, key))?.cancelAck, true, "late old ACK cannot acknowledge cancellation of the new execution");
  await acknowledgeReplyCancellation(ownerId, key, old.jobId);
  assert.notEqual((await getReplyRecovery(ownerId, key))?.cancelAck, true);
  await acknowledgeReplyCancellation(ownerId, key, next.jobId);
  assert.equal((await getReplyRecovery(ownerId, key))?.cancelAck, true);
});

test("retry cancellation outbox: an old job fence issues no cancellation of the newer attempt", async () => {
  const { ownerId, old, next } = await fixture("late-cancel-outbox");
  let calls = 0;
  const receipt = await cancelDurableStudyReply(ownerId, key, async () => {
    calls++; assert.fail("a delayed old cancellation replay cannot reach transport for a newer task");
  }, undefined, old.jobId);
  assert.equal(receipt, undefined);
  assert.equal(calls, 0);
  assert.equal((await getReplyRecovery(ownerId, key))?.jobId, next.jobId);
  assert.equal((await getReplyRecovery(ownerId, key))?.state, "pending");
});

test("frozen PR14 legacy tab: late save completion retires only the original receipt", async () => {
  const { ownerId, old, next } = await fixture("old-finish");
  await storeReplyResponse(ownerId, key, newResponse, next.jobId);
  await legacy.storeReplyResponse(ownerId, key, oldLateResponse);
  await legacy.finishReplyRecovery(ownerId, key);
  assert.equal((await legacy.getReplyRecovery(ownerId, key))?.state, "saved");
  assert.equal((await legacy.getReplyRecovery(ownerId, key))?.jobId, old.jobId);
  const current = await getReplyRecovery(ownerId, key);
  assert.equal(current?.jobId, next.jobId);
  assert.equal(current?.state, "complete");
  assert.deepEqual(current?.response, newResponse);
  await finishReplyRecovery(ownerId, key);
  await finishReplyRecovery(ownerId, key, old.jobId);
  assert.equal((await getReplyRecovery(ownerId, key))?.state, "complete", "an unfenced or stale save receipt cannot retire a rotated attempt");
  await finishReplyRecovery(ownerId, key, next.jobId);
  assert.equal((await getReplyRecovery(ownerId, key))?.state, "saved");
});

test("frozen PR14 legacy tab: repeated explicit attempts preserve all failed receipts and only expose the current attempt", async () => {
  const { ownerId, old, next } = await fixture("multiple-attempts");
  await storeReplyResponse(ownerId, key, failedResponse, next.jobId, { jobId: next.jobId, executionStatus: "failed", billingStatus: "refunded" });
  const [a, b] = await Promise.all([
    retryFailedReplyRecovery(ownerId, key, next.jobId), retryFailedReplyRecovery(ownerId, key, next.jobId),
  ]);
  assert.equal(a.jobId, b.jobId);
  assert.equal(a.attempt, 2);
  assert.equal(new Set([old.id, next.id, a.id]).size, 3);
  assert.equal(new Set([old.jobId, next.jobId, a.jobId]).size, 3);
  const records = await rawOwnerRecords(ownerId);
  assert.deepEqual(new Set(records.map(record => record.jobId)), new Set([old.jobId, next.jobId, a.jobId]));
  for (const failed of records.filter(record => record.jobId !== a.jobId)) {
    assert.equal(failed.state, "failed"); assert.deepEqual(failed.response, failedResponse);
    assert.equal(failed.body.jobId, failed.jobId, "every original body retains its own executor identity");
  }
  assert.deepEqual((await listReplyRecoveries(ownerId)).map(record => record.jobId), [a.jobId]);
  assert.equal((await legacy.getReplyRecovery(ownerId, key))?.jobId, old.jobId);
  await assert.rejects(retryFailedReplyRecovery(ownerId, key, old.jobId), { reason: "study_reply_attempt_changed" });
  await assert.rejects(storeReplyResponse(ownerId, key, oldLateResponse, next.jobId), { reason: "study_reply_attempt_changed" });
  assert.equal((await getReplyRecovery(ownerId, key))?.state, "pending");
});

test("frozen PR14 legacy tab: old account clear fences its epoch and recreates only the original deterministic identity", async () => {
  const a = await fixture("old-clear-a"), b = await fixture("old-clear-b");
  await legacy.clearReplyRecoveries(a.ownerId);
  assert.equal(await getReplyRecovery(a.ownerId, key), undefined);
  assert.deepEqual(await listReplyRecoveries(a.ownerId), []);
  assert.deepEqual(await rawOwnerRecords(a.ownerId), []);
  const sameTurn = await prepareReplyRecovery(a.identity, key, "chat", a.old.body);
  assert.equal(sameTurn.jobId, a.old.jobId, "recreating a receipt after account erasure reuses its original deterministic identity");
  assert.notEqual(sameTurn.jobId, a.next.jobId, "an erased random retry cannot become a new random retry without consent");
  assert.equal(sameTurn.id, a.old.id);
  assert.equal(sameTurn.attempt || 0, 0);
  assert.equal((await getReplyRecovery(b.ownerId, key))?.jobId, b.next.jobId);
  assert.deepEqual((await listReplyRecoveries(b.ownerId)).map(record => record.jobId), [b.next.jobId]);
  const fresh = await prepareReplyRecovery(a.identity, "session:fresh-explicit-turn", "chat", { messages: [{ role: "user", content: "Fresh explicit turn" }] });
  assert.equal(fresh.state, "pending", "an orphan of an old turn must not block every future user turn");
  await clearReplyRecoveries(a.ownerId);
  assert.equal(await getReplyRecovery(a.ownerId, key), undefined);
  assert.deepEqual(await listReplyRecoveries(a.ownerId), []);
  assert.equal((await getReplyRecovery(b.ownerId, key))?.jobId, b.next.jobId);
});

test("frozen PR14 legacy tab: a same-epoch orphan cannot recreate or stop an uncertain random attempt", async () => {
  const { ownerId, old, next, identity } = await fixture("same-epoch-orphan");
  await removeFixtureRecord(next);
  assert.equal(await getReplyRecovery(ownerId, key), undefined);
  assert.deepEqual(await listReplyRecoveries(ownerId), []);
  await assert.rejects(prepareReplyRecovery(identity, key, "chat", old.body), { reason: "study_job_cancelled" });
  assert.equal(await stopReplyRecovery(ownerId, key, { sessionId: "session", studentMessageId: "student", replyMessageId: "reply", mode: "chat" }), undefined);
  assert.equal((await legacy.getReplyRecovery(ownerId, key))?.jobId, old.jobId);
  assert.equal((await legacy.getReplyRecovery(ownerId, key))?.state, "failed", "Stop cannot overwrite the old terminal receipt to repair an orphan");
});

test("frozen PR14 legacy tab: bulk finish and Stop cannot mutate a newer same-session reply", async () => {
  for (const operation of ["finish", "stop"] as const) {
    const { ownerId, next } = await fixture(`old-bulk-${operation}`);
    if (operation === "finish") await storeReplyResponse(ownerId, key, newResponse, next.jobId);
    const before = await getReplyRecovery(ownerId, key);
    if (operation === "finish") await legacy.finishSessionReplyRecoveries(ownerId, "session", "reply");
    else await legacy.stopSessionReplyRecoveries(ownerId, "session", "reply");
    assert.deepEqual(await getReplyRecovery(ownerId, key), before, `the old ${operation} bulk loop must not interpret a newer attempt as its own reply`);
  }
});

test("frozen PR14 legacy tab: discovery retirement and queue snapshots cannot touch a newer discovery attempt", async () => {
  for (const operation of ["finish-discovery", "save-queue"] as const) {
    const { ownerId, next } = await fixture(`old-bulk-${operation}`, "discovery");
    await storeReplyResponse(ownerId, key, newResponse, next.jobId);
    const before = await getReplyRecovery(ownerId, key);
    if (operation === "finish-discovery") await legacy.finishDiscoveryRecoveries(ownerId);
    else await legacy.saveDiscoveryQueue(ownerId, { selectedIds: ["LATE OLD SELECTION"], doneIds: ["LATE OLD DONE"] });
    assert.deepEqual(await getReplyRecovery(ownerId, key), before, `the old ${operation} bulk loop must leave the new typed record untouched`);
  }
});

test("frozen PR14 legacy tab: its owner list exposes only records understood by the old contract", async () => {
  const { ownerId, old, next } = await fixture("old-list");
  const oldList = await legacy.listReplyRecoveries(ownerId);
  assert.deepEqual(oldList.map(record => record.jobId), [old.jobId]);
  assert.deepEqual((await listReplyRecoveries(ownerId)).map(record => record.jobId), [next.jobId]);
});

test("frozen PR14 legacy tab: seven-day original cleanup cannot erase a fresh retry, and current cleanup retains its identity", async () => {
  const { ownerId, old, next } = await fixture("retention");
  const original = await legacy.getReplyRecovery(ownerId, key);
  assert.ok(original); await ageRecord(original);
  await legacy.listReplyRecoveries(ownerId);
  assert.equal((await legacy.getReplyRecovery(ownerId, key))?.state, "expired");
  assert.deepEqual((await legacy.getReplyRecovery(ownerId, key))?.body, {});
  assert.equal((await getReplyRecovery(ownerId, key))?.jobId, next.jobId);
  assert.deepEqual((await listReplyRecoveries(ownerId)).map(record => record.jobId), [next.jobId]);
  const current = await getReplyRecovery(ownerId, key);
  assert.ok(current); await ageRecord(current);
  assert.deepEqual(await listReplyRecoveries(ownerId), []);
  const expired = await getReplyRecovery(ownerId, key);
  assert.equal(expired?.jobId, next.jobId);
  assert.equal(expired?.state, "expired");
  assert.deepEqual(expired?.body, {}); assert.deepEqual(expired?.snapshot, {}); assert.equal(expired?.response, undefined);
  assert.equal((await legacy.getReplyRecovery(ownerId, key))?.jobId, old.jobId);
  await assert.rejects(retryFailedReplyRecovery(ownerId, key, next.jobId));
  assert.equal((await prepareReplyRecovery({ ownerId, sessionId: "session", studentMessageId: "student", replyMessageId: "reply", kind: "reply", snapshot: {} }, key, "chat", { messages: [] })).jobId, next.jobId, "expiry is a retained identity, never an admission 404");
});

test("frozen PR14 legacy tab: isolated recovery aliases do not alter P4 canonical bytes or content hash", async () => {
  const { ownerId, next } = await fixture("canonical-boundary");
  const before = JSON.stringify(canonicalSession((await readAllHistorySessionsRaw(ownerId))[0]));
  const hash = await contentHash(before);
  await legacy.storeReplyResponse(ownerId, key, oldLateResponse);
  await legacy.finishReplyRecovery(ownerId, key);
  await storeReplyResponse(ownerId, key, newResponse, next.jobId);
  await finishReplyRecovery(ownerId, key, next.jobId);
  const after = JSON.stringify(canonicalSession((await readAllHistorySessionsRaw(ownerId))[0]));
  assert.equal(after, before);
  assert.equal(await contentHash(after), hash);
  assert.equal(/current-attempt|retryOfJobId|failureProof/.test(after), false);
});

async function localStopFixture(label: string) {
  const ownerId = `combined-local-stop-${label}`;
  await clearReplyRecoveries(ownerId);
  await saveHistorySession({ ownerId, id: "session", updatedAt: new Date().toISOString(), messages: [
    { id: "student", role: "user", displayText: "The immutable local checkpoint" },
    { id: "reply", role: "assistant", displayText: "", generationStatus: "incomplete" },
  ] }, { prune: false });
  return { ownerId, sessionId: "session", studentMessageId: "student", replyMessageId: "reply", kind: "explain-check" as const, snapshot: {} };
}
test("never-admitted Stop keeps an exact local tombstone without claiming a server cancel receipt", async () => {
  const identity = await localStopFixture("exact");
  const records = await stopUnadmittedReplyRecovery(identity, "explain", () => true, Promise.resolve());
  assert.equal(records.length, 1); assert.equal(records[0].notAdmitted, true); assert.equal(records[0].cancelAck, undefined);
  assert.equal(records[0].state, "stopped");
  assert.equal((await findStoppedReplyRecovery(identity.ownerId, "explain", "session", "student", "reply"))?.jobId, records[0].jobId);
  assert.equal(await findStoppedReplyRecovery(identity.ownerId, "chat", "session", "student", "reply"), undefined);
  assert.equal(await findStoppedReplyRecovery(identity.ownerId, "explain", "session", "another-student", "reply"), undefined);
});
test("a truly frozen old tab account clear prevents a late never-admitted Stop from reviving recovery data", async () => {
  const identity = await localStopFixture("old-tab-clear");
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const pending = stopUnadmittedReplyRecovery(identity, "explain", () => true, held);
  // Serialize a real read after the helper's epoch capture transaction.
  const db = await recoveryDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("pending", "readonly"); tx.objectStore("pending").get(`account-epoch:${identity.ownerId}`);
    tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error);
  }); db.close();
  await legacy.clearReplyRecoveries(identity.ownerId);
  release(); assert.deepEqual(await pending, []);
  assert.deepEqual(await rawOwnerRecords(identity.ownerId), []);
});
test("a late local Stop cannot write after the caller has revoked its account authorization", async () => {
  const identity = await localStopFixture("current-fence");
  let current = true, release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const pending = stopUnadmittedReplyRecovery(identity, "explain", () => current, held);
  current = false; release(); assert.deepEqual(await pending, []);
  assert.deepEqual(await rawOwnerRecords(identity.ownerId), []);
});
test("an existing pending job is returned for real cancellation and is never replaced by a local-only Stop", async () => {
  const identity = await localStopFixture("admitted-pending");
  const original = await prepareReplyRecovery(identity, "student:check:direct-0", "explain", { messages: [{ role: "user", content: "Original checkpoint" }] });
  const selected = await stopUnadmittedReplyRecovery(identity, "explain", () => true, Promise.resolve());
  assert.deepEqual(selected, [original]); assert.equal(selected[0].notAdmitted, undefined);
  assert.deepEqual(await getReplyRecovery(identity.ownerId, original.generationKey), original);
  assert.equal((await rawOwnerRecords(identity.ownerId)).length, 1);
});
