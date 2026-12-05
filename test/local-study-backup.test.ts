import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";
import { createStudyBackup, restoreStudyBackupRecords } from "../src/studyBackup.ts";

// The production module deliberately uses the browser's IndexedDB global. This
// test supplies only that platform boundary and then exercises the real stores.
(globalThis as typeof globalThis & { indexedDB: IDBFactory }).indexedDB = indexedDB as unknown as IDBFactory;

const storage = await import("../src/localStudyStorage.ts");
const OWNER_ID = "backup-roundtrip-owner";

class TestFileReader {
  result: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;

  readAsDataURL(blob: Blob): void {
    void blob.arrayBuffer().then((buffer) => {
      this.result = `data:${blob.type || "application/octet-stream"};base64,${Buffer.from(buffer).toString("base64")}`;
      this.onload?.();
    }).catch(() => this.onerror?.());
  }
}

(globalThis as typeof globalThis & { FileReader: typeof FileReader }).FileReader =
  TestFileReader as unknown as typeof FileReader;

async function deleteDatabase(name: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error("IndexedDB delete failed"));
    request.onblocked = () => reject(new Error("IndexedDB delete was blocked"));
  });
}

async function clearStudyStores(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("study-wam-local", 3);
    request.onerror = () => reject(request.error || new Error("IndexedDB open failed"));
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction(["study-sessions", "wrong-book-images"], "readwrite");
      transaction.objectStore("study-sessions").clear();
      transaction.objectStore("wrong-book-images").clear();
      transaction.oncomplete = () => {
        database.close();
        resolve();
      };
      transaction.onerror = () => {
        database.close();
        reject(transaction.error || new Error("IndexedDB clear failed"));
      };
      transaction.onabort = () => {
        database.close();
        reject(transaction.error || new Error("IndexedDB clear aborted"));
      };
    };
  });
}

await deleteDatabase("study-wam-local");

test("完整备份在真实 IndexedDB 中补全同 ID 摘要，重复导入不重复消息或时长", async () => {
  const currentSummary = {
    id: "session-roundtrip",
    ownerId: OWNER_ID,
    historyType: "solve",
    problem: "当前设备的题目正文",
    summaryOnly: true,
    updatedAt: "2026-09-14T00:00:00.000Z",
    activeDurationMs: 4_000,
    evaluation: { quality: "again" },
    messages: [{ id: "summary-message", role: "assistant", displayText: "当前摘要" }],
  };
  await storage.saveHistorySession(currentSummary, { prune: false });

  const imported = {
    id: "session-roundtrip",
    ownerId: "from-backup",
    historyType: "solve",
    problem: "备份中的旧题目正文",
    summaryOnly: false,
    updatedAt: "2020-01-01T00:00:00.000Z",
    activeDurationMs: 7_000,
    stuckPoint: { text: "不会列出受力方程", source: "student", confirmed: true },
    revisions: [{ id: "revision-1", text: "先列式" }],
    messages: [
      {
        id: "msg-1700000000000-question",
        role: "user",
        displayText: "题目：当前设备的题目正文",
        imageIds: ["image-roundtrip"],
        hadImage: true,
      },
      {
        id: "msg-1700000000001-answer",
        role: "assistant",
        displayText: "我不会列出受力方程",
        annotations: [{ annotationId: "annotation-1", quote: "受力方程" }],
      },
    ],
  };
  const importedImage = {
    id: "image-roundtrip",
    blob: new Blob(["image bytes"], { type: "image/jpeg" }),
    createdAt: "2026-09-14T00:00:00.000Z",
  };

  const first = await storage.mergeLocalStudyBackupRecords({
    ownerId: OWNER_ID,
    sessions: [imported] as any,
    images: [importedImage] as any,
    prune: false,
    canStoreImages: true,
  });
  assert.equal(first.historyAdded, 0);
  assert.equal(first.historyUpdated, 1);
  assert.equal(first.imagesAdded, 1);

  const afterFirst = await storage.readAllHistorySessionsRaw(OWNER_ID);
  assert.equal(afterFirst.length, 1);
  assert.equal(afterFirst[0].problem, "当前设备的题目正文");
  assert.equal(afterFirst[0].summaryOnly, false);
  assert.equal(afterFirst[0].messages!.length, 2);
  assert.equal(afterFirst[0].activeDurationMs, 4_000, "累计快照不能相加或被较旧备份覆盖");
  assert.deepEqual(afterFirst[0].stuckPoint, {
    text: "不会列出受力方程",
    source: "student",
    confirmed: true,
  });
  assert.deepEqual(afterFirst[0].revisions, [{ id: "revision-1", text: "先列式" }]);
  assert.deepEqual(afterFirst[0].evaluation, { quality: "again" });
  assert.deepEqual(afterFirst[0].messages![1].annotations, [{ annotationId: "annotation-1", quote: "受力方程" }]);
  assert.equal((await storage.getWrongBookImage(OWNER_ID, "image-roundtrip"))?.blob?.type, "image/jpeg");

  const second = await storage.mergeLocalStudyBackupRecords({
    ownerId: OWNER_ID,
    sessions: [imported] as any,
    images: [importedImage] as any,
    prune: false,
    canStoreImages: true,
  });
  assert.equal(second.historyAdded, 0);
  assert.equal(second.historyUpdated, 0);
  assert.equal(second.imagesAdded, 0);
  const afterSecond = await storage.readAllHistorySessionsRaw(OWNER_ID);
  assert.equal(afterSecond.length, 1);
  assert.equal(afterSecond[0].messages!.length, 2);

  // Use the public backup export and restore path as a second leg of the
  // round trip, then clear both stores without deleting the open test DB.
  const backup = await createStudyBackup({
    entries: [{
      id: "entry-roundtrip",
      problem: "当前设备的题目正文",
      dateAdded: "2026-09-14",
      nextReview: "2026-09-15",
      status: "active",
    }],
    flashcards: [],
    customChaptersBySubject: {},
    historyOwnerId: OWNER_ID,
  });
  assert.equal(backup.data.historySessions.length, 1);
  assert.equal(backup.data.images.length, 1);
  await clearStudyStores();
  assert.equal((await storage.readAllHistorySessionsRaw(OWNER_ID)).length, 0);
  assert.equal(await storage.getWrongBookImage(OWNER_ID, "image-roundtrip"), null);

  const restored = await restoreStudyBackupRecords(backup, OWNER_ID, {
    prune: false,
    canStoreImages: true,
  });
  assert.equal(restored.historyAdded, 1);
  assert.equal(restored.imagesAdded, 1);
  const afterRoundTrip = await storage.readAllHistorySessionsRaw(OWNER_ID);
  assert.equal(afterRoundTrip.length, 1);
  assert.equal(afterRoundTrip[0].messages!.length, 2);
  assert.deepEqual(afterRoundTrip[0].stuckPoint, {
    text: "不会列出受力方程",
    source: "student",
    confirmed: true,
  });
  assert.equal((await storage.getWrongBookImage(OWNER_ID, "image-roundtrip"))?.blob?.type, "image/jpeg");
});
