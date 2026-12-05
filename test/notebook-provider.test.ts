import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { ACCOUNT_LOCAL_STORAGE_KEYS as KEYS, accountStorageKey } from "../src/account/localAccountStorage.ts";
import { createNotebook } from "../src/notebooks/notebookModel.ts";
import type { Notebook } from "../src/notebooks/notebookModel.ts";
import { readLastNotebook, readNotebooks, writeNotebooks } from "../src/notebooks/notebookStore.ts";
import { seedNotebookMigration } from "./notebook-test-support.ts";
import { toCloudRecord, createCloudTombstone, type CloudRecord } from "../src/cloudStudySync.ts";
import { renderToStaticMarkup } from "react-dom/server";

// Keep the real Provider and all notebook/storage logic. Only unrelated auth,
// IndexedDB history and cloud transport are replaced; no login or network calls.
const fixture = {
  ownerId: "user-a",
  beforeLegacyMigration: async () => {},
  scheduled: [] as CloudRecord[][],
  deleteImages: async (_owner: string, _ids: string[]) => {},
  applyHistorySummary: async () => {},
  cloud: { schedule: (records: CloudRecord[]) => { fixture.scheduled.push(records); } },
};
Object.assign(globalThis, { __notebookProviderFixture: fixture });
const ref = "globalThis.__notebookProviderFixture";
const stubs: Record<string, string> = {
  "/src/auth/AuthContext.tsx": `export const useAuth = () => ({user: ${ref}.ownerId ? {id: ${ref}.ownerId} : null});`,
  "/src/cloud/useCloudSyncController.tsx": `export const useCloudSyncRuntime = () => ${ref}.cloud;`,
  "/src/cloud/ConversationSyncStatus.tsx": `export default function Status() {return null;}`,
  "/src/localStudyMigration.ts": `export class LocalStudyMigrationError extends Error {}
    export const migrateLocalStudyData = () => ${ref}.beforeLegacyMigration();`,
  "/src/localStudyStorage.ts": `export const LOCAL_HISTORY_LIMIT = 50;
    export const migrateLegacyStudyStorage = async () => {};
    export const requestPersistentLocalStorage = async () => {};
    export const deleteWrongBookImages = (owner, ids) => ${ref}.deleteImages(owner, ids);
    export const getLocalStudyStorageStats = async () => ({});
    export const applyLegacyHistorySummary = (...args) => ${ref}.applyHistorySummary(...args);`,
  "/src/history/useHistoryStore.ts": `const refresh = async () => [];
    export const useHistoryStore = () => ({historySessions: [], historyReady: true, historyError: '', refresh});
    export const historyPruneNoticeKey = owner => 'prune:' + owner;
    export const readHistoryPruneAcknowledged = () => true;`,
};
const vite = await createServer({
  server: { middlewareMode: true }, appType: "custom", logLevel: "silent",
  plugins: [{ name: "notebook-provider-boundaries", enforce: "pre", load(id) {
    return Object.entries(stubs).find(([suffix]) => id.endsWith(suffix))?.[1];
  } }],
});
const { StudyDataProvider, useStudyData } = await vite.ssrLoadModule("/src/study/StudyDataProvider.tsx");
test.after(async () => { await vite.close(); });

type ProviderApi = {
  ready: boolean; notebooks: Notebook[]; lastNotebookId: string | null;
  entries: Record<string, unknown>[]; flashcards: Record<string, unknown>[];
  localStorageError: string;
  persistNotebooks: (books: Notebook[], options?: { deletedNotebooks?: Notebook[] }) => boolean;
  persistLastNotebook: (id: string | null) => boolean;
  persistEntries: (entries: Record<string, unknown>[]) => boolean;
  applyCloudRemoteRecords: (records: unknown[]) => Promise<unknown>;
  readLocalRecords: () => CloudRecord[];
};

async function harness(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  let api: ProviderApi;
  const Probe = () => { api = useStudyData(); return null; };
  const view = await mount(() => React.createElement(StudyDataProvider, null, React.createElement(Probe)));
  return { view, get api() { return api; }, close() {
    view.unmount();
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else Reflect.deleteProperty(globalThis, "localStorage");
    fixture.ownerId = "user-a";
    fixture.beforeLegacyMigration = async () => {};
    fixture.scheduled = [];
    fixture.deleteImages = async () => {};
    fixture.applyHistorySummary = async () => {};
  } };
}

test("StudyDataProvider 首次加载完成迁移，旧字段照常读取，书本与上次使用可保存", async () => {
  const { storage } = seedNotebookMigration();
  const h = await harness(storage);
  try {
    assert.equal(h.api.ready, true);
    assert.equal(h.api.localStorageError, "");
    assert.equal(h.api.notebooks[0].name, "物理");
    assert.equal(h.api.entries[0].chapter, "其他");
    assert.equal(h.api.entries[0].interval, 60);
    assert.equal(h.api.entries[0].notebookId, h.api.notebooks[0].id);
    assert.equal(h.api.flashcards[0].notebookId, h.api.notebooks[0].id);
    const next = [...h.api.notebooks, createNotebook("综合", h.api.notebooks)];
    await act(async () => {
      assert.equal(h.api.persistNotebooks(next), true);
      assert.equal(h.api.persistLastNotebook(next[1].id), true);
    });
    assert.deepEqual(h.api.notebooks, next);
    assert.deepEqual(readNotebooks("user-a", storage), next);
    assert.equal(h.api.lastNotebookId, next[1].id);
    assert.equal(readLastNotebook("user-a", storage), next[1].id);
  } finally { h.close(); }
});

test("Provider 书本或上次使用写入失败时保持此前状态与存储", async () => {
  const { storage } = seedNotebookMigration();
  let fail = false;
  const fault = { ...storage, setItem(key: string, value: string) {
    if (fail && [KEYS.notebooks, KEYS.lastNotebook].some((suffix) => key === accountStorageKey("user-a", suffix))) throw new Error("quota");
    storage.setItem(key, value);
  } };
  const h = await harness(fault);
  try {
    const before = h.api.notebooks;
    fail = true;
    await act(async () => {
      assert.equal(h.api.persistNotebooks([]), false);
      assert.equal(h.api.persistLastNotebook(before[0].id), false);
    });
    assert.deepEqual(h.api.notebooks, before);
    assert.deepEqual(readNotebooks("user-a", storage), before);
    assert.equal(h.api.lastNotebookId, null);
    assert.equal(readLastNotebook("user-a", storage), null);
  } finally { h.close(); }
});

test("Provider 书本进入本地同步快照，删除保存墓碑而不删除错题卡片", async () => {
  const { storage } = seedNotebookMigration();
  const h = await harness(storage);
  try {
    const book = h.api.notebooks[0];
    assert.equal(h.api.readLocalRecords().filter((record) => record.recordType === "notebook").length, 1);
    await act(async () => { assert.equal(h.api.persistNotebooks([], { deletedNotebooks: [book] }), true); });
    assert.deepEqual(readNotebooks("user-a", storage), []);
    assert.equal(fixture.scheduled.flat().some((record) => record.recordType === "notebook" && record.localId === book.id && Boolean(record.deletedAt)), true);
    assert.equal(h.api.entries.length, 1);
    assert.equal(h.api.flashcards.length, 1);
  } finally { h.close(); }
});

test("Provider 云端书本、内容归属一起落盘，删除同步亦更新书架", async () => {
  const { storage, account } = seedNotebookMigration();
  const h = await harness(storage);
  try {
    const remote = createNotebook("远端", [], { now: "2026-09-19T00:00:00.000Z", uuid: "remote" });
    await act(async () => { await h.api.applyCloudRemoteRecords([
      toCloudRecord("notebook", remote),
      toCloudRecord("mistake", { id: "remote-entry", subject: "math", problem: "新内容", notebookId: remote.id, sectionId: null, updatedAt: remote.updatedAt }),
    ]); });
    assert.equal(h.api.notebooks.some((book) => book.id === remote.id), true);
    assert.deepEqual(readNotebooks("user-a", storage), h.api.notebooks);
    assert.equal(JSON.parse(account.getItem(KEYS.entries)!).find((item: { id: string }) => item.id === "remote-entry").sectionId, null);
    await act(async () => { await h.api.applyCloudRemoteRecords([
      createCloudTombstone({ recordType: "notebook", localId: remote.id, updatedAt: "2026-09-20T00:00:00.000Z" }),
    ]); });
    assert.equal(h.api.notebooks.some((book) => book.id === remote.id), false);
    assert.equal(h.api.entries.some((item) => item.id === "remote-entry"), true);
  } finally { h.close(); }
});

test("Provider 云端书本写入失败时内容和书本共同回滚，不确认不完整合并", async () => {
  const { storage } = seedNotebookMigration();
  let fail = false;
  const fault = { ...storage, setItem(key: string, value: string) {
    if (fail && key === accountStorageKey("user-a", KEYS.notebooks)) throw new Error("quota");
    storage.setItem(key, value);
  } };
  const h = await harness(fault);
  try {
    const before = new Map(storage.values);
    const entries = h.api.entries;
    const notebooks = h.api.notebooks;
    fail = true;
    await act(async () => {
      await assert.rejects(() => h.api.applyCloudRemoteRecords([
        toCloudRecord("notebook", createNotebook("远端", [])),
        toCloudRecord("mistake", { id: "new", problem: "不应单独写入", updatedAt: "2026-09-20T00:00:00Z" }),
      ]));
    });
    assert.deepEqual(storage.values, before);
    assert.equal(h.api.entries, entries);
    assert.equal(h.api.notebooks, notebooks);
  } finally { h.close(); }
});

test("备份页真实组件同时展示本机和云端书本数量", async () => {
  const { default: BackupPage } = await vite.ssrLoadModule("/src/backup/BackupPage.tsx");
  const html = renderToStaticMarkup(React.createElement(BackupPage, {
    counts: { notebooks: 3, entries: 1, flashcards: 2, history: 0, images: 0 }, imageBytesLabel: "0 B",
    onExport() {}, onImport() {}, cloudBackup: { entitled: true, status: { counts: { notebook: 4 } } },
  }));
  assert.match(html, /<dt>书本<\/dt><dd>3<\/dd>/);
  assert.match(html, /书本 4/);
});

test("Provider 切换账号及退出清空书本状态，旧账号保存回调不会写入新账号", async () => {
  const { storage } = seedNotebookMigration();
  const b = createNotebook("B 的书", []);
  writeNotebooks("user-b", [b], storage);
  const h = await harness(storage);
  try {
    const old = h.api;
    fixture.ownerId = "user-b";
    await h.view.rerender();
    assert.deepEqual(h.api.notebooks, [b]);
    assert.equal(h.api.lastNotebookId, null);
    assert.equal(old.persistNotebooks([]), false);
    assert.equal(old.persistLastNotebook("old"), false);
    assert.deepEqual(readNotebooks("user-b", storage), [b]);
    assert.equal(readNotebooks("user-a", storage).length, 1);
    fixture.ownerId = "";
    await h.view.rerender();
    assert.deepEqual(h.api.notebooks, []);
    assert.equal(h.api.lastNotebookId, null);
    assert.equal(h.api.persistNotebooks([b]), false);
  } finally { h.close(); }
});

test("Provider 迁移保存失败仍显示原错题，重新加载后可完成迁移", async () => {
  const { storage, account } = seedNotebookMigration();
  const original = account.getItem(KEYS.entries);
  const fault = { ...storage, setItem(key: string, value: string) {
    if (key === accountStorageKey("user-a", KEYS.notebooks)) throw new Error("quota");
    storage.setItem(key, value);
  } };
  const first = await harness(fault);
  try {
    assert.equal(first.api.ready, true);
    assert.match(first.api.localStorageError, /书本整理未完成/);
    assert.equal(first.api.entries.length, 1);
    assert.equal(first.api.entries[0].notebookId, undefined);
    assert.deepEqual(first.api.notebooks, []);
    assert.equal(first.api.persistNotebooks([]), false);
    assert.equal(account.getItem(KEYS.entries), original);
  } finally { first.close(); }
  const retry = await harness(storage);
  try {
    assert.equal(retry.api.localStorageError, "");
    assert.equal(retry.api.notebooks.length, 1);
    assert.equal(account.getItem(KEYS.notebookMigration), "1");
  } finally { retry.close(); }
});

test("Provider 恢复日志尚未处理完时拒绝本地和云端覆盖部分迁移的数据", async () => {
  const { storage, account } = seedNotebookMigration();
  account.setItem(KEYS.notebookMigrationPending, "{damaged");
  const h = await harness(storage);
  try {
    assert.match(h.api.localStorageError, /书本整理未完成/);
    assert.equal(h.api.persistEntries([]), false);
    assert.equal(h.api.persistNotebooks([]), false);
    await assert.rejects(() => h.api.applyCloudRemoteRecords([]), { code: "recovery_failed" });
    assert.equal(JSON.parse(account.getItem(KEYS.entries)!).length, 1);
  } finally { h.close(); }
});

test("Provider 加载期间切换账号，旧账号异步完成不能迁移或覆盖新账号书架", async () => {
  const { storage, account } = seedNotebookMigration();
  const b = createNotebook("B 的书", []);
  writeNotebooks("user-b", [b], storage);
  let release: () => void = () => {};
  const pending = new Promise<void>((resolve) => { release = resolve; });
  fixture.beforeLegacyMigration = () => fixture.ownerId === "user-a" ? pending : Promise.resolve();
  const h = await harness(storage);
  try {
    assert.equal(h.api.ready, false);
    fixture.ownerId = "user-b";
    await h.view.rerender();
    assert.deepEqual(h.api.notebooks, [b]);
    await act(async () => { release(); await pending; });
    assert.deepEqual(h.api.notebooks, [b]);
    assert.equal(account.getItem(KEYS.notebooks), null);
    assert.equal(account.getItem(KEYS.notebookMigration), null);
  } finally { release(); h.close(); }
});

test("Provider 云端合并等待期间本地改了错题：落盘时合并到最新列表，不被旧快照覆盖（审计 F2）", async () => {
  const { storage, account } = seedNotebookMigration();
  const h = await harness(storage);
  try {
    const kept = h.api.entries[0];
    const doomed = { ...kept, id: "doomed-entry", imageIds: ["img-doomed"], updatedAt: "2026-09-19T00:00:00.000Z" };
    await act(async () => { assert.equal(h.api.persistEntries([...h.api.entries, doomed]), true); });
    // Since #232 a remote deletion no longer awaits image deletion; the pull still awaits the history writes
    // (applyLegacyHistorySummary), which is where a learner's edit can land in the middle of the merge.
    fixture.applyHistorySummary = async () => {
      // The learner edits another mistake while the pull writes history summaries.
      h.api.persistEntries(h.api.entries.map((entry) => entry.id === kept.id ? { ...entry, problem: "改过的题目" } : entry));
    };
    const remoteSession = toCloudRecord("history", {
      id: "remote-session", problem: "远端的会话", subject: "physics", updatedAt: "2026-09-20T00:00:00.000Z",
      messages: [{ id: "m1", role: "user", content: "远端的会话" }, { id: "m2", role: "assistant", content: "回答" }],
    }, { updatedAt: "2026-09-20T00:00:00.000Z" });
    assert.ok(remoteSession);
    await act(async () => { await h.api.applyCloudRemoteRecords([
      remoteSession!,
      createCloudTombstone({ recordType: "mistake", localId: doomed.id, updatedAt: "2026-09-20T00:00:00.000Z" }),
    ]); });
    assert.equal(h.api.entries.some((entry) => entry.id === doomed.id), false);
    assert.equal(h.api.entries.find((entry) => entry.id === kept.id)?.problem, "改过的题目");
    const stored = JSON.parse(account.getItem(KEYS.entries)!) as { id: string; problem: string }[];
    assert.equal(stored.find((entry) => entry.id === kept.id)?.problem, "改过的题目");
  } finally { h.close(); }
});
