import test from "node:test";
import assert from "node:assert/strict";
import {
  ACCOUNT_LOCAL_STORAGE_KEYS,
  accountStorageKey,
  createAccountStorageAdapter,
  migrateLegacyAccountStorage,
  readAccountStorageValue,
} from "../src/account/localAccountStorage.ts";

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    values,
  };
}

test("第一个账号只认领一次旧版全局学习数据", () => {
  const storage = memoryStorage({
    "error-log": JSON.stringify([{ id: "mistake-a" }]),
    flashcards: JSON.stringify([{ id: "card-a" }]),
    "msc-draft-problem-text": "还没发出的题目",
  });

  const first = migrateLegacyAccountStorage(
    "user-a",
    storage,
    () => new Date("2026-09-05T00:00:00.000Z")
  );
  assert.equal(first.ownsLegacy, true);
  assert.equal(first.claimedLegacy, true);
  assert.equal(
    readAccountStorageValue("user-a", ACCOUNT_LOCAL_STORAGE_KEYS.problemDraft, storage),
    "还没发出的题目"
  );

  const second = migrateLegacyAccountStorage("user-b", storage);
  assert.equal(second.ownsLegacy, false);
  assert.equal(second.claimedLegacy, false);
  assert.equal(readAccountStorageValue("user-b", ACCOUNT_LOCAL_STORAGE_KEYS.entries, storage), null);
  assert.equal(storage.getItem("error-log"), JSON.stringify([{ id: "mistake-a" }]));
});

test("账号存储适配器把相同逻辑 key 写进不同命名空间", () => {
  const storage = memoryStorage();
  const userA = createAccountStorageAdapter("user-a", storage);
  const userB = createAccountStorageAdapter("user-b", storage);

  userA.setItem("flashcards", "A");
  userB.setItem("flashcards", "B");

  assert.equal(userA.getItem("flashcards"), "A");
  assert.equal(userB.getItem("flashcards"), "B");
  assert.equal(storage.getItem(accountStorageKey("user-a", "flashcards")), "A");
  assert.equal(storage.getItem("flashcards"), null);
});
