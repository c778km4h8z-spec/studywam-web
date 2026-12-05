import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";
import { createStudyBackup, mergeStudyBackupData, validateStudyBackup, studyBackupSummary,
  persistStudyBackupLocalData, type StudyBackup } from "../src/studyBackup.ts";
import { buildNotebookMigration } from "../src/notebooks/notebookMigration.ts";
import { MIGRATED_NOTEBOOK_TIMESTAMP } from "../src/notebooks/notebookModel.ts";
import { createAccountStorageAdapter, ACCOUNT_LOCAL_STORAGE_KEYS as KEYS } from "../src/account/localAccountStorage.ts";
import { notebookMemoryStorage, NOW } from "./notebook-test-support.ts";
import { notebooksCopy } from "../src/copy/notebooks.ts";
import { JSDOM } from "jsdom";
import { exportRestrictedAccount, clearAccountLocalData } from "../src/community/accountData.ts";

Object.assign(globalThis, { indexedDB });
const entryFields = { problem: "题目", dateAdded: NOW, nextReview: NOW, status: "active" };
const cardFields = { front: "问题", back: "答案", nextReview: NOW, status: "active" };
const initial = buildNotebookMigration({ entries: [{ ...entryFields, id: "entry", subject: "physics", chapter: "力学", updatedAt: NOW }], flashcards: [], now: NOW });
const book = initial.notebooks[0];
const local = { entries: [], flashcards: [], customChaptersBySubject: {}, notebooks: [book] };
const backup = (data: Partial<StudyBackup["data"]> = {}): StudyBackup => ({
  format: "studywam-local-backup", version: 1, exportedAt: NOW,
  data: { entries: [], flashcards: [], customChaptersBySubject: {}, historySessions: [], images: [], ...data },
});

test("完整 JSON 备份导出导入包含书本、未知封面、归属和 null，数量统计包含书本", async () => {
  const books = [{ ...book, cover: "future-cover" }];
  const exported = await createStudyBackup({ notebooks: books, entries: initial.entries,
    flashcards: [{ ...cardFields, id: "card", notebookId: book.id, sectionId: null, interval: 60 }],
    customChaptersBySubject: {}, historyOwnerId: "test-notebook-backup" });
  const parsed = validateStudyBackup(JSON.parse(JSON.stringify(exported)));
  assert.deepEqual(parsed.data.notebooks, books);
  const restored = mergeStudyBackupData({ ...local, notebooks: [] }, parsed);
  assert.deepEqual(restored.notebooks, books);
  assert.equal(restored.entries[0].sectionId, book.sections[0].id);
  assert.equal(restored.flashcards[0].sectionId, null);
  assert.equal(restored.flashcards[0].interval, 60);
  assert.deepEqual(studyBackupSummary(parsed), { notebooks: 1, entries: 1, flashcards: 1, history: 0, images: 0 });
  assert.match(notebooksCopy.backupCounts(studyBackupSummary(parsed)), /书本 1/);
});

test("旧版无 notebooks 的备份兼容，书架和未知内容字段不被清空", () => {
  const old = validateStudyBackup(backup({ entries: [{ ...entryFields, id: "old", extra: { preserve: true } }] }));
  const restored = mergeStudyBackupData(local, old);
  assert.deepEqual(restored.notebooks, [book]);
  assert.equal(restored.entries[0].notebookId, undefined);
  assert.deepEqual(restored.entries[0].extra, { preserve: true });
});

test("备份书本同 ID 较新者生效，不同 ID 追加，旧版本不覆盖用户编辑", () => {
  const edited = { ...book, name: "整理过", sections: [], updatedAt: "2026-09-19T00:00:00.000Z" };
  const added = { ...book, id: "nb-added", name: "综合" };
  const restored = mergeStudyBackupData(local, backup({ notebooks: [edited, added] }));
  assert.deepEqual(restored.notebooks, [edited, added]);
  assert.equal(restored.notebooksAdded, 1);
  assert.equal(restored.notebooksUpdated, 1);
  assert.deepEqual(mergeStudyBackupData(restored, backup({ notebooks: [book] })).notebooks, [edited, added]);
});

test("备份两边未修改的迁移书本合并章节，重复导入幂等", () => {
  const other = buildNotebookMigration({ entries: [{ ...entryFields, id: "other", subject: "physics", chapter: "电学" }], flashcards: [], now: "2026-09-18T00:00:00.000Z" });
  const input = backup(other);
  const restored = mergeStudyBackupData(local, input);
  assert.deepEqual(restored.notebooks[0].sections.map((s) => s.name), ["力学", "电学"]);
  assert.equal(restored.notebooks[0].updatedAt, MIGRATED_NOTEBOOK_TIMESTAMP);
  const again = mergeStudyBackupData(restored, input);
  assert.deepEqual(again.notebooks, restored.notebooks);
  assert.equal(again.notebooksUpdated, 0);
});

test("内容指向导入文件未携带的书本时待整理，即使本机恰好有同 ID 也不关联", () => {
  const restored = mergeStudyBackupData(local, backup({ entries: initial.entries,
    flashcards: [{ ...cardFields, id: "orphan", notebookId: "missing", sectionId: "old", updatedAt: NOW }] }));
  for (const content of [...restored.entries, ...restored.flashcards]) {
    assert.equal(content.notebookId, "");
    assert.equal(content.sectionId, null);
    assert.equal(content.updatedAt, NOW);
  }
  assert.deepEqual(restored.notebooks, [book]);
});

test("导入保留本机内容和 null，不把另一本的章节拼到本机归属上", () => {
  const entries = [{ ...entryFields, id: "same", notebookId: "nb-local", updatedAt: NOW }];
  const imported = backup({ notebooks: [book], entries: [{ ...entryFields, id: "same", notebookId: book.id, sectionId: book.sections[0].id }] });
  const restored = mergeStudyBackupData({ ...local, entries }, imported);
  assert.equal(restored.entries[0].notebookId, "nb-local");
  assert.equal(Object.hasOwn(restored.entries[0], "sectionId"), false);
  assert.equal(mergeStudyBackupData({ ...local, entries: [{ ...entries[0], sectionId: null }] }, imported).entries[0].sectionId, null);
});

test("损坏书本、重复 ID、非数组均拒绝，未知封面仍接受", () => {
  for (const notebooks of [null, {}, [{ ...book, sections: [{}] }], [book, book], [{ ...book, name: "" }]]) {
    assert.throws(() => validateStudyBackup(backup({ notebooks } as unknown as Partial<StudyBackup["data"]>)));
  }
  assert.equal(validateStudyBackup(backup({ notebooks: [{ ...book, cover: "future" }] })).data.notebooks?.[0].cover, "future");
});

test("四组本地数据事务保存与回滚包含书本，失败和显式回滚均不影响其他账号", () => {
  const storage = notebookMemoryStorage();
  const a = createAccountStorageAdapter("a", storage);
  const b = createAccountStorageAdapter("b", storage);
  a.setItem(KEYS.entries, "[]"); a.setItem(KEYS.notebooks, "[]"); b.setItem(KEYS.notebooks, JSON.stringify([book]));
  const before = new Map(storage.values);
  const next = { ...local, entries: initial.entries };
  assert.throws(() => persistStudyBackupLocalData(next, { ...a, setItem(key, value) {
    if (key === KEYS.notebooks && value !== "[]") throw new Error("quota");
    a.setItem(key, value);
  } }));
  assert.deepEqual(storage.values, before);
  const rollback = persistStudyBackupLocalData(next, a);
  assert.deepEqual(JSON.parse(a.getItem(KEYS.notebooks)!), [book]);
  rollback();
  assert.deepEqual(storage.values, before);
});

test("受限账号导出同时携带本机与云端书本，注销清理仅删除该账号的书本与同步队列", async () => {
  const dom = new JSDOM("<!doctype html><body></body>", { url: "https://test.invalid" });
  const keys = ["window", "document", "localStorage", "sessionStorage", "fetch"] as const;
  const descriptors = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  let downloaded: Blob | undefined;
  const originalCreateUrl = URL.createObjectURL;
  const remote = { ...book, id: "nb-cloud", name: "云端书本" };
  try {
    Object.defineProperties(globalThis, {
      window: { configurable: true, value: dom.window }, document: { configurable: true, value: dom.window.document },
      localStorage: { configurable: true, value: dom.window.localStorage }, sessionStorage: { configurable: true, value: dom.window.sessionStorage },
      fetch: { configurable: true, value: async (_url: string, init: RequestInit) => {
        const request = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ records: request.action === "export" ? [{ record_type: "notebook", local_id: remote.id,
          payload: remote, updated_at: remote.updatedAt, deleted_at: null }] : [] }));
      } },
    });
    dom.window.HTMLAnchorElement.prototype.click = () => {};
    URL.createObjectURL = (blob) => { downloaded = blob as Blob; return "blob:test-export"; };
    const a = createAccountStorageAdapter("export-a", dom.window.localStorage);
    const b = createAccountStorageAdapter("export-b", dom.window.localStorage);
    a.setItem(KEYS.notebooks, JSON.stringify([book]));
    a.setItem(KEYS.lastNotebook, book.id); a.setItem(KEYS.notebookMigration, "1");
    b.setItem(KEYS.notebooks, JSON.stringify([book]));
    dom.window.localStorage.setItem("studywam-cloud-sync-queue-v1:export-a", "queue-a");
    dom.window.localStorage.setItem("studywam-cloud-sync-queue-v1:export-b", "queue-b");
    dom.window.localStorage.setItem("studywam-cloud-sync-retry-policy-v3:export-a", "3");
    dom.window.localStorage.setItem("studywam-cloud-sync-retry-policy-v3:export-b", "3");
    await exportRestrictedAccount("export-a", { accessToken: "test-only" });
    assert.ok(downloaded);
    assert.deepEqual(JSON.parse(await downloaded.text()).data.notebooks.map((item: { id: string }) => item.id), [book.id, remote.id]);
    await clearAccountLocalData("export-a");
    assert.equal(a.getItem(KEYS.notebooks), null);
    assert.equal(a.getItem(KEYS.lastNotebook), null);
    assert.equal(a.getItem(KEYS.notebookMigration), null);
    assert.equal(dom.window.localStorage.getItem("studywam-cloud-sync-queue-v1:export-a"), null);
    assert.equal(dom.window.localStorage.getItem("studywam-cloud-sync-retry-policy-v3:export-a"), null);
    assert.deepEqual(JSON.parse(b.getItem(KEYS.notebooks)!), [book]);
    assert.equal(dom.window.localStorage.getItem("studywam-cloud-sync-queue-v1:export-b"), "queue-b");
    assert.equal(dom.window.localStorage.getItem("studywam-cloud-sync-retry-policy-v3:export-b"), "3");
  } finally {
    URL.createObjectURL = originalCreateUrl;
    dom.window.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
    }
  }
});
