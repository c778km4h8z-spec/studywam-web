import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";

(globalThis as typeof globalThis & { indexedDB: IDBFactory }).indexedDB = indexedDB as unknown as IDBFactory;
const storage = await import("../src/localStudyStorage.ts");

async function putRaw(record: Record<string, unknown>) {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("study-wam-local");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("wrong-book-images", "readwrite");
      transaction.objectStore("wrong-book-images").put(record);
      transaction.oncomplete = () => { database.close(); resolve(); };
      transaction.onerror = () => { database.close(); reject(transaction.error); };
    };
  });
}

test("按键读图：本账号的新图、旧格式记录都能读到，别的账号的同名图读不到", async () => {
  const blob = new Blob(["x"], { type: "image/jpeg" });
  await storage.saveWrongBookImage({ ownerId: "owner-a", id: "img-1", blob });
  await storage.saveWrongBookImage({ ownerId: "owner-b", id: "img-1", blob: new Blob(["yy"], { type: "image/png" }) });
  // A record saved before keys were scoped: primary key is the bare id.
  await putRaw({ id: "legacy-1", ownerId: "owner-a", blob, size: 1, createdAt: "2026-01-01T00:00:00.000Z" });

  assert.equal((await storage.getWrongBookImage("owner-a", "img-1"))?.blob?.type, "image/jpeg");
  assert.equal((await storage.getWrongBookImage("owner-b", "img-1"))?.blob?.type, "image/png");
  assert.equal((await storage.getWrongBookImage("owner-a", "legacy-1"))?.id, "legacy-1");
  assert.equal(await storage.getWrongBookImage("owner-b", "legacy-1"), null);
  assert.deepEqual((await storage.listWrongBookImages("owner-a", ["img-1", "legacy-1", "missing"])).map((image) => image.id), ["img-1", "legacy-1"]);
  assert.equal(await storage.deleteWrongBookImages("owner-a", ["img-1", "legacy-1"]), 2);
  assert.equal(await storage.getWrongBookImage("owner-a", "img-1"), null);
  assert.equal((await storage.getWrongBookImage("owner-b", "img-1"))?.blob?.type, "image/png", "Another account's image is untouched");
});
