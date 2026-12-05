import test from "node:test";
import assert from "node:assert/strict";
import { ACCOUNT_LOCAL_STORAGE_KEYS as KEYS, accountStorageKey, migrateLegacyAccountStorage } from "../src/account/localAccountStorage.ts";
import {
  createNotebook,
  displayNotebookCover,
  MIGRATED_NOTEBOOK_TIMESTAMP,
} from "../src/notebooks/notebookModel.ts";
import { parseNotebooks, readLastNotebook, readNotebooks, writeLastNotebook, writeNotebooks } from "../src/notebooks/notebookStore.ts";
import { notebookMemoryStorage } from "./notebook-test-support.ts";

test("书本和上次使用的书本按账号隔离，注销清理键表包含迁移状态", () => {
  const storage = notebookMemoryStorage();
  const book = createNotebook("数学", []);
  writeNotebooks("user-a", [book], storage);
  writeLastNotebook("user-a", book.id, storage);
  assert.deepEqual(readNotebooks("user-a", storage), [book]);
  assert.equal(readLastNotebook("user-a", storage), book.id);
  assert.deepEqual(readNotebooks("user-b", storage), []);
  assert.equal(readLastNotebook("user-b", storage), null);
  writeLastNotebook("user-a", null, storage);
  assert.equal(readLastNotebook("user-a", storage), null);
  assert.equal(storage.getItem(KEYS.notebooks), null);
  assert.throws(() => readNotebooks("", storage), /账号/);
  assert.equal(KEYS.notebooks, "notebooks-v1");
  assert.equal(KEYS.lastNotebook, "last-notebook-v1");
  assert.ok(Object.values(KEYS).includes(KEYS.notebookMigration));
  assert.ok(Object.values(KEYS).includes(KEYS.notebookMigrationPending));
});

test("未知封面和未来字段读写往返完整保留", () => {
  const storage = notebookMemoryStorage();
  const book = { ...createNotebook("未来书本", []), cover: "future-cover", future: { value: 1 } };
  writeNotebooks("user-a", [book], storage);
  const read = readNotebooks("user-a", storage);
  assert.equal(displayNotebookCover(read[0].cover), "plain");
  writeNotebooks("user-a", read, storage);
  assert.deepEqual(readNotebooks("user-a", storage), [book]);
});

test("读取旧版未修改的迁移书本时把时间戳归一为固定常量", () => {
  const legacyTimestamp = "2026-09-17T08:00:00.000Z";
  const storage = notebookMemoryStorage({
    [accountStorageKey("user-a", KEYS.notebooks)]: JSON.stringify([{
      ...createNotebook("物理", [], { now: legacyTimestamp, uuid: "ignored" }),
      id: "nb-migrated-physics",
    }]),
  });
  const [book] = readNotebooks("user-a", storage);
  assert.equal(book.createdAt, MIGRATED_NOTEBOOK_TIMESTAMP);
  assert.equal(book.updatedAt, MIGRATED_NOTEBOOK_TIMESTAMP);
});

test("损坏的书本数据报错且不覆盖，不能用空书架掩盖读取失败", () => {
  const storage = notebookMemoryStorage({ [accountStorageKey("user-a", KEYS.notebooks)]: "{broken" });
  assert.throws(() => readNotebooks("user-a", storage));
  assert.equal(storage.getItem(accountStorageKey("user-a", KEYS.notebooks)), "{broken");
  for (const value of ["null", "{}", "[null]", '[{"id":"nb-1"}]']) assert.throws(() => parseNotebooks(value));
});

test("从全局旧键认领数据时不会认领书本、上次使用及迁移标记", () => {
  const storage = notebookMemoryStorage({
    [KEYS.notebooks]: JSON.stringify([createNotebook("别人的书本", [])]),
    [KEYS.lastNotebook]: "other-book", [KEYS.notebookMigration]: "1", [KEYS.notebookMigrationPending]: "{}",
  });
  migrateLegacyAccountStorage("user-a", storage);
  for (const key of [KEYS.notebooks, KEYS.lastNotebook, KEYS.notebookMigration, KEYS.notebookMigrationPending]) {
    assert.equal(storage.getItem(accountStorageKey("user-a", key)), null);
  }
});
