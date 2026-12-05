import test from "node:test";
import assert from "node:assert/strict";
import { ACCOUNT_LOCAL_STORAGE_KEYS as KEYS, accountStorageKey, createAccountStorageAdapter } from "../src/account/localAccountStorage.ts";
import { buildNotebookMigration, migrateNotebookStorage, recoverNotebookMigration } from "../src/notebooks/notebookMigration.ts";
import {
  createNotebook,
  MIGRATED_NOTEBOOK_TIMESTAMP,
  migratedSectionId,
} from "../src/notebooks/notebookModel.ts";
import { readNotebooks } from "../src/notebooks/notebookStore.ts";
import { notebookMemoryStorage, NOW, seedNotebookMigration } from "./notebook-test-support.ts";
import { mergeCloudStudyRecords, toCloudRecord } from "../src/cloudStudySync.ts";

test("多学科错题与中文学科卡片归到同一本，缺省数学，未知学科归其他且保留原值", () => {
  const entries = [{ id: "m" }, { id: "p", subject: "physics" }, { id: "c", subject: "chemistry" }, { id: "g", subject: "general" }];
  const flashcards = [{ id: "pm", subject: "数学" }, { id: "pp", subject: "物理" }, { id: "pc", subject: "化学" },
    { id: "pb", subject: "生物" }, { id: "pg", subject: "其他" }, { id: "unknown", subject: "经济" }];
  const result = buildNotebookMigration({ entries, flashcards, now: NOW });
  assert.deepEqual(result.notebooks.map((book) => [book.id, book.name]), [
    ["nb-migrated-math", "数学"], ["nb-migrated-chemistry", "化学"], ["nb-migrated-physics", "物理"],
    ["nb-migrated-biology", "生物"], ["nb-migrated-general", "其他"],
  ]);
  assert.deepEqual(result.flashcards.map((card) => card.notebookId), [
    "nb-migrated-math", "nb-migrated-physics", "nb-migrated-chemistry", "nb-migrated-biology", "nb-migrated-general", "nb-migrated-general",
  ]);
  assert.equal(result.entries[0].subject, undefined);
  assert.equal(result.flashcards.at(-1)?.subject, "经济");
  assert.equal(result.entries[1].notebookId, result.flashcards[1].notebookId);
  assert.deepEqual(entries, [{ id: "m" }, { id: "p", subject: "physics" }, { id: "c", subject: "chemistry" }, { id: "g", subject: "general" }]);
});

test("只有错题或只有卡片也会迁移；没有内容的新账号保持空书架", () => {
  const wrongOnly = buildNotebookMigration({ entries: [{ id: "e", subject: "biology" }], flashcards: [], now: NOW });
  const cardsOnly = buildNotebookMigration({ entries: [], flashcards: [{ id: "c", subject: "生物" }], now: NOW });
  assert.deepEqual(wrongOnly.notebooks, cardsOnly.notebooks);
  assert.equal(wrongOnly.entries[0].notebookId, "nb-migrated-biology");
  assert.equal(cardsOnly.flashcards[0].notebookId, "nb-migrated-biology");
  const fresh = buildNotebookMigration({ entries: [], flashcards: [], customChaptersBySubject: { math: ["旧自定义"] }, now: NOW });
  assert.deepEqual(fresh.notebooks, []);
});

test("章节合并错题、卡片和无内容自定义章节；兼容其他加自定义文字并排除占位值", () => {
  const entries = [
    { id: "e1", subject: "physics", chapter: "其他", chapterDetail: " 力学 " },
    { id: "e2", subject: "physics", chapter: "未分类" },
    { id: "e3", subject: "physics", chapter: "其他" },
    { id: "e4", subject: "physics", chapter: " " },
  ];
  const result = buildNotebookMigration({ entries,
    flashcards: [{ id: "c1", subject: "物理", chapter: "力学" }, { id: "c2", subject: "物理", chapter: "其他", chapterDetail: "电学" }],
    customChaptersBySubject: { physics: ["实验", "力学", " 实验 ", "其他", "未分类", ""], chemistry: ["化学实验"] }, now: NOW,
  });
  const book = result.notebooks[0];
  assert.deepEqual(book.sections.map((section) => section.name), ["力学", "实验", "电学"]);
  assert.equal(result.notebooks.length, 1);
  assert.equal(result.entries[0].sectionId, result.flashcards[0].sectionId);
  assert.equal(result.entries[0].chapter, "其他");
  assert.equal(result.entries[0].chapterDetail, " 力学 ");
  for (const item of result.entries.slice(1)) assert.equal(item.sectionId, undefined);
});

test("已有书本或迁移标记时原样跳过，反复运行不重复创建，删空书架也不重建", () => {
  const input = { entries: [{ id: "e" }], flashcards: [], now: NOW };
  const first = buildNotebookMigration(input);
  const second = buildNotebookMigration({ ...first, now: "2026-09-18T00:00:00Z" });
  assert.equal(second.migrated, false);
  assert.equal(second.entries, first.entries);
  assert.equal(second.notebooks, first.notebooks);
  assert.equal(buildNotebookMigration({ ...input, migrationComplete: true }).migrated, false);
  const storage = notebookMemoryStorage();
  const account = createAccountStorageAdapter("user-a", storage);
  migrateNotebookStorage("user-a", storage, NOW);
  account.setItem(KEYS.entries, JSON.stringify([{ id: "added-later" }]));
  assert.deepEqual(migrateNotebookStorage("user-a", storage, NOW), { migrated: false, notebooks: [] });
});

test("两台设备以不同内容顺序和时间迁移，同学科及章节仍使用相同 ID", () => {
  const entries = [{ id: "e1", subject: "physics", chapter: "力学" }, { id: "e2", chapter: "函数" }];
  const flashcards = [{ id: "c1", subject: "物理", chapter: "实验" }, { id: "c2", subject: "数学", chapter: "函数" }];
  const first = buildNotebookMigration({ entries, flashcards, now: NOW });
  const second = buildNotebookMigration({ entries: [...entries].reverse(), flashcards: [...flashcards].reverse(), now: "2026-09-18T00:00:00Z" });
  for (const book of [...first.notebooks, ...second.notebooks]) {
    assert.equal(book.createdAt, MIGRATED_NOTEBOOK_TIMESTAMP);
    assert.equal(book.updatedAt, MIGRATED_NOTEBOOK_TIMESTAMP);
  }
  const identity = (books: typeof first.notebooks) => books.map(({ createdAt, updatedAt, ...book }) => book);
  assert.deepEqual(identity(first.notebooks), identity(second.notebooks));
  const combinedBooks = new Map([...first.notebooks, ...second.notebooks].map((book) => [book.id, book]));
  assert.equal(combinedBooks.size, 2);
  for (const book of combinedBooks.values()) assert.equal(new Set(book.sections.map((section) => section.id)).size, book.sections.length);
  for (const content of [...first.entries, ...first.flashcards]) {
    const counterpart = [...second.entries, ...second.flashcards].find((item) => item.id === content.id);
    assert.equal(content.notebookId, counterpart?.notebookId);
    assert.equal(content.sectionId, counterpart?.sectionId);
  }
});

test("保存只新增归属，旧内容、SM-2、图片、卡点和全局旧键不变", () => {
  const { storage, account } = seedNotebookMigration();
  const oldEntry = JSON.parse(account.getItem(KEYS.entries)!)[0];
  const oldCard = JSON.parse(account.getItem(KEYS.flashcards)!)[0];
  const oldChapters = account.getItem(KEYS.customChapters);
  storage.setItem(KEYS.entries, "legacy-untouched");
  assert.equal(migrateNotebookStorage("user-a", storage, NOW).migrated, true);
  assert.deepEqual(JSON.parse(account.getItem(KEYS.entries)!), [{ ...oldEntry, notebookId: "nb-migrated-physics", sectionId: migratedSectionId("nb-migrated-physics", "力学") }]);
  assert.deepEqual(JSON.parse(account.getItem(KEYS.flashcards)!), [{ ...oldCard, notebookId: "nb-migrated-physics", sectionId: migratedSectionId("nb-migrated-physics", "力学") }]);
  assert.equal(account.getItem(KEYS.customChapters), oldChapters);
  assert.equal(storage.getItem(KEYS.entries), "legacy-untouched");
  assert.equal(account.getItem(KEYS.notebookMigration), "1");
  assert.equal(account.getItem(KEYS.notebookMigrationPending), null);
  assert.equal(migrateNotebookStorage("user-a", storage, NOW).migrated, false);
});

test("迁移前后每条错题和卡片的 updatedAt 原样保留，原来缺失的字段也不新增", () => {
  const entries = [{ id: "e1", updatedAt: "2026-09-01T00:00:00Z" }, { id: "e2" }];
  const flashcards = [{ id: "c1", updatedAt: "2026-09-03T00:00:00Z" }, { id: "c2", updatedAt: null }, { id: "c3" }];
  const result = buildNotebookMigration({ entries, flashcards, now: NOW });
  for (const [before, after] of [[entries, result.entries], [flashcards, result.flashcards]]) {
    before.forEach((item, index) => {
      assert.equal(after[index].updatedAt, item.updatedAt);
      assert.equal(Object.hasOwn(after[index], "updatedAt"), Object.hasOwn(item, "updatedAt"));
    });
  }
});

test("本机未同步旧内容迁移后不会覆盖云端较新的错题和卡片", () => {
  const old = { id: "same-id", problem: "旧题目", front: "旧卡片", updatedAt: "2026-09-01T00:00:00Z", interval: 1 };
  const fresh = { ...old, problem: "已修正题目", front: "已修正卡片", updatedAt: "2026-09-10T00:00:00Z", interval: 6 };
  const migrated = buildNotebookMigration({ entries: [old], flashcards: [old], now: NOW });
  const remote = [toCloudRecord("mistake", fresh)!, toCloudRecord("flashcard", fresh)!];
  const pulled = mergeCloudStudyRecords(migrated, remote);
  assert.equal(pulled.entries[0].problem, fresh.problem);
  assert.equal(pulled.flashcards[0].front, fresh.front);
  assert.equal(pulled.entries[0].interval, 6);
  assert.equal(pulled.flashcards[0].updatedAt, fresh.updatedAt);
  const receivingDevice = mergeCloudStudyRecords({ entries: [fresh], flashcards: [fresh] }, [
    toCloudRecord("mistake", migrated.entries[0])!, toCloudRecord("flashcard", migrated.flashcards[0])!,
  ]);
  assert.equal(receivingDevice.entries[0].problem, fresh.problem);
  assert.equal(receivingDevice.flashcards[0].front, fresh.front);
});

for (const failingKey of [KEYS.notebookMigrationPending, KEYS.entries, KEYS.flashcards, KEYS.notebooks, KEYS.notebookMigration]) {
  test(`写入 ${failingKey} 失败恢复原始字节且不写完成标记，下次可重试`, () => {
    const { storage, account } = seedNotebookMigration();
    const before = new Map(storage.values);
    const fault = {
      ...storage,
      setItem(key: string, value: string) {
        if (key === accountStorageKey("user-a", failingKey)) throw new Error("quota");
        storage.setItem(key, value);
      },
    };
    assert.throws(() => migrateNotebookStorage("user-a", fault, NOW), { code: "save_failed" });
    assert.deepEqual(storage.values, before);
    assert.equal(account.getItem(KEYS.notebookMigration), null);
    assert.equal(migrateNotebookStorage("user-a", storage, NOW).migrated, true);
    assert.equal(readNotebooks("user-a", storage).length, 1);
  });
}

test("回滚也失败时保留恢复日志，下次读取前恢复完整旧数据再迁移", () => {
  const { storage, account } = seedNotebookMigration();
  const oldEntries = account.getItem(KEYS.entries)!;
  const fault = { ...storage, setItem(key: string, value: string) {
    if (key === accountStorageKey("user-a", KEYS.flashcards)
      || (key === accountStorageKey("user-a", KEYS.entries) && value === oldEntries)) throw new Error("storage unavailable");
    storage.setItem(key, value);
  } };
  assert.throws(() => migrateNotebookStorage("user-a", fault, NOW), { code: "recovery_failed" });
  assert.notEqual(account.getItem(KEYS.entries), oldEntries);
  assert.notEqual(account.getItem(KEYS.notebookMigrationPending), null);
  assert.equal(account.getItem(KEYS.notebookMigration), null);
  recoverNotebookMigration("user-a", storage);
  assert.equal(account.getItem(KEYS.entries), oldEntries);
  assert.equal(account.getItem(KEYS.notebooks), null);
  assert.equal(account.getItem(KEYS.notebookMigrationPending), null);
  assert.equal(migrateNotebookStorage("user-a", storage, NOW).migrated, true);
});

test("完成标记提交后日志清理失败不回滚，下次保留迁移后的数据", () => {
  const { storage, account } = seedNotebookMigration();
  const fault = { ...storage, removeItem(key: string) {
    if (key === accountStorageKey("user-a", KEYS.notebookMigrationPending)) throw new Error("cleanup failed");
    storage.removeItem(key);
  } };
  assert.equal(migrateNotebookStorage("user-a", fault, NOW).migrated, true);
  const committed = account.getItem(KEYS.entries);
  assert.equal(migrateNotebookStorage("user-a", storage, NOW).migrated, false);
  assert.equal(account.getItem(KEYS.entries), committed);
  assert.equal(account.getItem(KEYS.notebookMigrationPending), null);
});

test("账号独立迁移与独立完成标记，恢复不会触碰另一账号", () => {
  const { storage, account } = seedNotebookMigration("user-a");
  const b = createAccountStorageAdapter("user-b", storage);
  b.setItem(KEYS.flashcards, JSON.stringify([{ id: "b", subject: "化学" }]));
  migrateNotebookStorage("user-a", storage, NOW);
  assert.equal(b.getItem(KEYS.notebookMigration), null);
  assert.equal(b.getItem(KEYS.notebooks), null);
  const aEntries = account.getItem(KEYS.entries);
  migrateNotebookStorage("user-b", storage, NOW);
  assert.equal(account.getItem(KEYS.entries), aEntries);
  assert.deepEqual(readNotebooks("user-b", storage).map((book) => book.name), ["化学"]);
  assert.deepEqual(readNotebooks("user-a", storage).map((book) => book.name), ["物理"]);
});

test("已有书本直接跳过，不要求旧内容可解析，也不重写任何键", () => {
  const storage = notebookMemoryStorage();
  const account = createAccountStorageAdapter("user-a", storage);
  const book = createNotebook("已有书本", []);
  account.setItem(KEYS.notebooks, JSON.stringify([book]));
  account.setItem(KEYS.entries, "unreadable legacy");
  const before = new Map(storage.values);
  assert.deepEqual(migrateNotebookStorage("user-a", storage, NOW), { migrated: false, notebooks: [book] });
  assert.deepEqual(storage.values, before);
});

test("损坏内容、章节或书本时不写标记、不丢弃原数据", () => {
  for (const [key, invalid] of [[KEYS.entries, "{broken"], [KEYS.flashcards, "[null]"], [KEYS.customChapters, "[]"], [KEYS.notebooks, "{}"]]) {
    const { storage, account } = seedNotebookMigration();
    account.setItem(key, invalid);
    const before = new Map(storage.values);
    assert.throws(() => migrateNotebookStorage("user-a", storage, NOW), { code: "invalid_data" });
    assert.deepEqual(storage.values, before);
  }
});

test("仍使用 custom-chapters 的数学用户保留无内容章节", () => {
  const storage = notebookMemoryStorage();
  const account = createAccountStorageAdapter("user-a", storage);
  account.setItem(KEYS.entries, JSON.stringify([{ id: "e" }]));
  account.setItem(KEYS.legacyCustomChapters, '["圆","函数"]');
  migrateNotebookStorage("user-a", storage, NOW);
  assert.deepEqual(readNotebooks("user-a", storage)[0].sections.map((section) => section.name), ["函数", "圆"]);
  assert.equal(account.getItem(KEYS.legacyCustomChapters), '["圆","函数"]');
});
