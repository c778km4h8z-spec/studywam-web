import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";
import { emptyClassroom, teammateInput, validClassroom } from "../shared/teammates.ts";
Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
const { deleteOwnerTeammateImages, deleteTeammateImages, readTeammateImages, saveTeammateImages, teammateImageBlocks } = await import("../src/teammates/teammateImages.ts");
const { deleteHistorySession, saveHistorySession } = await import("../src/localStudyStorage.ts");

const picture = (text: string) => ({ blob: new Blob([text], { type: "image/png" }), mediaType: "image/png" });

test("a learner message records how many pictures it has; only learner messages, one to four", () => {
  const at = new Date().toISOString();
  const room = (images: unknown, role = "user") => ({ ...emptyClassroom(), messages: [{ id: "msg-u", role, text: "Look", at, images, ...(role === "assistant" ? { speaker: "mate-0000a001" } : {}) }] });
  assert.ok(validClassroom(room(2)));
  for (const bad of [0, 5, 1.5, "2"]) assert.equal(validClassroom(room(bad)), false, String(bad));
  assert.equal(validClassroom(room(1, "assistant")), false);
  assert.equal(JSON.parse(teammateInput("", [], emptyClassroom(), "Look", undefined, "mate-0000a001", { images: 2 })).learnerImages, 2);
  assert.equal(JSON.parse(teammateInput("", [], emptyClassroom(), "Look")).learnerImages, undefined);
});

test("pictures are stored per account, conversation and message, become image blocks, and are deleted with their conversation", async () => {
  await saveTeammateImages("owner-a", "mates-1", "msg-1", [picture("one"), picture("two")]);
  await saveTeammateImages("owner-a", "mates-1", "msg-2", [picture("three")]);
  await saveTeammateImages("owner-b", "mates-1", "msg-1", [picture("other account")]);
  const read = await readTeammateImages("owner-a", "mates-1", "msg-1");
  assert.deepEqual(await Promise.all(read.map(image => image.blob.text())), ["one", "two"]);
  assert.deepEqual(await Promise.all((await readTeammateImages("owner-b", "mates-1", "msg-1")).map(image => image.blob.text())), ["other account"], "Accounts are isolated");
  const blocks = await teammateImageBlocks(read);
  assert.deepEqual(blocks[0], { type: "image", source: { type: "base64", media_type: "image/png", data: btoa("one") } });

  await deleteTeammateImages("owner-a", "mates-1", new Set(["msg-2"]));
  assert.equal((await readTeammateImages("owner-a", "mates-1", "msg-1")).length, 0, "Pictures of messages no longer kept are removed");
  assert.equal((await readTeammateImages("owner-a", "mates-1", "msg-2")).length, 1);

  await saveHistorySession({ ownerId: "owner-a", id: "mates-1", historyType: "chat", subject: "general", title: "Chat", problem: "", messages: [] }, { prune: false });
  await deleteHistorySession("owner-a", "mates-1");
  assert.equal((await readTeammateImages("owner-a", "mates-1", "msg-2")).length, 0, "Deleting the conversation deletes its pictures");
  assert.equal((await readTeammateImages("owner-b", "mates-1", "msg-1")).length, 1, "Another account's pictures stay");
  await deleteOwnerTeammateImages("owner-b");
  assert.equal((await readTeammateImages("owner-b", "mates-1", "msg-1")).length, 0, "Account erasure removes every picture of that account");
});

test("new pictures are stored as bytes; older blob rows are still read; an unreadable row counts as missing", async () => {
  await saveTeammateImages("owner-c", "mates-2", "msg-1", [picture("fresh")]);
  const database: IDBDatabase = await new Promise((resolve, reject) => { const r = indexedDB.open("studywam-teammate-images-v1", 1); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const put = (row: object) => new Promise<void>((resolve, reject) => { const t = database.transaction("images", "readwrite"); t.objectStore("images").put(row); t.oncomplete = () => resolve(); t.onerror = () => reject(t.error); });
  const rows: any[] = await new Promise(resolve => { const r = database.transaction("images").objectStore("images").getAll(); r.onsuccess = () => resolve(r.result); });
  const stored = rows.find(row => row.scope === "owner-c\u0000mates-2");
  assert.ok(stored.bytes instanceof ArrayBuffer && !("blob" in stored), "New rows hold bytes, not a Blob");
  const scope = "owner-c\u0000mates-3";
  await put({ key: `${scope}\u0000msg-1\u00000`, scope, messageId: "msg-1", index: 0, blob: new Blob(["legacy"], { type: "image/png" }), mediaType: "image/png" });
  await put({ key: `${scope}\u0000msg-1\u00001`, scope, messageId: "msg-1", index: 1, blob: { broken: true }, mediaType: "image/png" });
  database.close();
  assert.deepEqual(await Promise.all((await readTeammateImages("owner-c", "mates-2", "msg-1")).map(image => image.blob.text())), ["fresh"]);
  const legacy = await readTeammateImages("owner-c", "mates-3", "msg-1");
  assert.deepEqual(await Promise.all(legacy.map(image => image.blob.text())), ["legacy"], "The legacy blob reads; the unreadable one is skipped");
});
