import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";
import {
  reserveHistoryWrite, saveHistorySession, readAllHistorySessionsRaw,
  deleteHistorySession, clearHistorySessions, pruneHistorySessions,
  restoreCloudConversation, replaceHistorySessionsForOwner,
  saveWrongBookImages, getWrongBookImage, saveBatchCheckSource,
  clearBatchCheckSources, clearHistoryWriteFences,
} from "../src/localStudyStorage.ts";

Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
const session = (ownerId: string, id: string, text: string) => ({ ownerId, id,
  updatedAt: "2026-10-13T00:00:00Z", messages: [{ id: "reply", role: "assistant", displayText: text }] });
const read = async (owner: string, id: string) => (await readAllHistorySessionsRaw(owner)).find(row => row.id === id);

test("durable reservation rejects a late partial and leaves only the full answer", async () => {
  const old = await reserveHistoryWrite("order", "same");
  const full = await reserveHistoryWrite("order", "same");
  await saveHistorySession(session("order", "same", "full"), { writeTicket: full, prune: false });
  await assert.rejects(saveHistorySession({ ...session("order", "same", "partial"), messages: [{ displayText: "partial", generationStatus: "incomplete" }] }, { writeTicket: old, prune: false }), { code: "history_write_superseded" });
  assert.equal((await read("order", "same"))!.messages![0].displayText, "full");
  assert.deepEqual(Object.keys((await read("order", "same"))!).sort(), ["id", "messages", "ownerId", "updatedAt"]);
});

test("a newer direct edit invalidates an outstanding ticket without exposing metadata", async () => {
  await saveHistorySession(session("edit", "same", "original"), { prune: false });
  const old = await reserveHistoryWrite("edit", "same");
  await saveHistorySession({ ...session("edit", "same", "renamed"), title: "new title" }, { prune: false });
  await assert.rejects(saveHistorySession(session("edit", "same", "old"), { writeTicket: old, prune: false }), { code: "history_write_superseded" });
  assert.equal((await read("edit", "same"))!.title, "new title");
});

test("deleted history cannot be recreated by late writes or recovery reservations", async () => {
  await saveHistorySession(session("delete", "same", "original"), { prune: false });
  const old = await reserveHistoryWrite("delete", "same");
  await deleteHistorySession("delete", "same");
  await assert.rejects(saveHistorySession(session("delete", "same", "late"), { writeTicket: old }), { code: "history_deleted" });
  await assert.rejects(reserveHistoryWrite("delete", "same"), { code: "history_deleted" });
  assert.equal(await read("delete", "same"), undefined);
});

test("clear invalidates old tickets, legacy prune is harmless and accounts remain isolated", async () => {
  await saveHistorySession(session("clear", "same", "original"), { prune: false });
  await saveHistorySession(session("other", "same", "other"), { prune: false });
  const old = await reserveHistoryWrite("clear", "same");
  await clearHistorySessions("clear");
  await assert.rejects(saveHistorySession(session("clear", "same", "late"), { writeTicket: old }), { code: "history_deleted" });
  assert.equal((await read("other", "same"))!.messages![0].displayText, "other");
  const stale = await reserveHistoryWrite("prune", "old");
  await saveHistorySession({ ...session("prune", "old", "old"), updatedAt: "2020" }, { writeTicket: stale, prune: false });
  const late = await reserveHistoryWrite("prune", "old");
  for (let index = 0; index < 30; index++) await saveHistorySession({ ...session("prune", `new${index}`, "new"), updatedAt: `2026-${String(index).padStart(2, "0")}` }, { prune: false });
  assert.deepEqual(await pruneHistorySessions("prune"), []);
  await saveHistorySession(session("prune", "old", "late"), { writeTicket: late });
  assert.equal((await readAllHistorySessionsRaw("prune")).length, 31);
  assert.equal((await read("prune", "old"))!.messages![0].displayText, "late");
});

test("P4 restore and explicit backup replacement invalidate in-flight local writes", async () => {
  await saveHistorySession(session("restore", "same", "before"), { prune: false });
  const expected = await read("restore", "same");
  const old = await reserveHistoryWrite("restore", "same");
  await restoreCloudConversation({ ownerId: "restore", expected, session: session("restore", "same", "cloud") });
  await assert.rejects(saveHistorySession(session("restore", "same", "late"), { writeTicket: old }), { code: "history_write_superseded" });
  assert.equal((await read("restore", "same"))!.cloudCanonical, true);
  const replacement = await reserveHistoryWrite("restore", "same");
  await replaceHistorySessionsForOwner("restore", [session("restore", "same", "backup")]);
  await assert.rejects(saveHistorySession(session("restore", "same", "late again"), { writeTicket: replacement }), { code: "history_write_superseded" });
});

test("stale image persistence cannot replace images referenced by the full answer", async () => {
  const old = await reserveHistoryWrite("image", "same");
  const latest = await reserveHistoryWrite("image", "same");
  await saveWrongBookImages({ ownerId: "image", writeTicket: latest, images: [{ id: "history-img-same-0-0", blob: new Blob(["full bytes"]) }] });
  await saveHistorySession(session("image", "same", "full"), { writeTicket: latest, prune: false });
  await assert.rejects(saveWrongBookImages({ ownerId: "image", writeTicket: old, images: [{ id: "history-img-same-0-0", blob: new Blob(["old bytes"]) }] }), { code: "history_write_superseded" });
  assert.equal(await (await getWrongBookImage("image", "history-img-same-0-0"))!.blob!.text(), "full bytes");
});

test("legacy v3 opening and batch cleanup preserve the new internal fence", async () => {
  const ticket = await reserveHistoryWrite("legacy", "same");
  const oldClient = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("study-wam-local", 3);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  assert.equal(oldClient.version, 3);
  oldClient.close();
  await saveBatchCheckSource({ ownerId: "legacy", jobId: "batch", text: "temporary", createdAt: Date.now() });
  await clearBatchCheckSources("legacy");
  await saveHistorySession(session("legacy", "same", "valid"), { writeTicket: ticket, prune: false });
  assert.equal((await read("legacy", "same"))!.messages![0].displayText, "valid");
});

test("account erasure clears only its fences and never revalidates an old ticket", async () => {
  const old = await reserveHistoryWrite("erased", "same");
  const other = await reserveHistoryWrite("kept", "same");
  await clearHistoryWriteFences("erased");
  await assert.rejects(saveHistorySession(session("erased", "same", "late"), { writeTicket: old }), { code: "history_write_superseded" });
  const fresh = await reserveHistoryWrite("erased", "same");
  assert.equal(fresh.version, old.version);
  assert.notEqual(fresh.token, old.token, "a fresh counter cannot revive a pre-erasure ticket");
  await assert.rejects(saveHistorySession(session("erased", "same", "late"), { writeTicket: old }), { code: "history_write_superseded" });
  await saveHistorySession(session("kept", "same", "kept"), { writeTicket: other, prune: false });
});

test("recovery cannot reserve a missing history; forged owner tickets are rejected", async () => {
  await assert.rejects(reserveHistoryWrite("missing", "none", { requireExisting: true }), { code: "history_deleted" });
  const ticket = await reserveHistoryWrite("alice", "owned");
  await assert.rejects(saveHistorySession(session("bob", "owned", "wrong"), { writeTicket: ticket }), { code: "history_write_superseded" });
});
