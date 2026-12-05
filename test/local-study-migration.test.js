import test from "node:test";
import assert from "node:assert/strict";
import {
  LOCAL_MIGRATION_VERSION_KEY,
  LocalStudyMigrationError,
  createPreMigrationSnapshot,
  findFlashcardReferences,
  migrateLocalStudyData,
  repairFlashcardIds,
  restorePreMigrationSnapshot,
  getLatestPreMigrationSnapshot,
} from "../src/localStudyMigration.ts";

class MemoryStorage {
  constructor(values = {}) {
    this.values = new Map(Object.entries(values));
  }

  get length() {
    return this.values.size;
  }

  key(index) {
    return [...this.values.keys()][index] ?? null;
  }

  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }

  setItem(key, value) {
    this.values.set(String(key), String(value));
  }

  removeItem(key) {
    this.values.delete(key);
  }
}

class MemorySnapshotStore {
  constructor() {
    this.values = new Map();
  }

  async put(record) {
    this.values.set(record.id, structuredClone(record));
  }

  async get(id) {
    const value = this.values.get(id);
    return value ? structuredClone(value) : undefined;
  }

  async delete(id) {
    this.values.delete(id);
  }
}

function migrationOptions({ storage, store, sessions, now, makeFlashcardId } = {}) {
  let currentSessions = structuredClone(sessions || []);
  return {
    storage,
    snapshotStore: store,
    now,
    makeFlashcardId,
    readSessions: async () => structuredClone(currentSessions),
    replaceSessions: async (next) => {
      currentSessions = structuredClone(next);
    },
    getCurrentSessions: () => structuredClone(currentSessions),
  };
}

test("迁移前快照保存两份 localStorage 原文和完整 study-sessions", async () => {
  const storage = new MemoryStorage({
    "error-log": '[{"id":"entry-1","dateAdded":"2026-08-01"}]',
    flashcards: '[{"id":"card-1","front":"前","back":"后"}]',
  });
  const store = new MemorySnapshotStore();
  const sessions = [{
    id: "session-1",
    ownerId: "user-1",
    createdAt: "2026-08-01T00:00:00.000Z",
    messages: [{ role: "user", displayText: "原始内容" }],
  }];

  const snapshot = await createPreMigrationSnapshot({
    ...migrationOptions({
      storage,
      store,
      sessions,
      now: () => new Date("2026-09-02T01:02:03.000Z"),
    }),
  });

  assert.match(snapshot.key, /^backup-before-migration-/);
  assert.equal(storage.getItem(snapshot.key) !== null, true);
  assert.equal(snapshot.record.localStorage["error-log"], storage.getItem("error-log"));
  assert.equal(snapshot.record.localStorage.flashcards, storage.getItem("flashcards"));
  assert.deepEqual((await store.get(snapshot.key)).studySessions, sessions);
  assert.equal(storage.getItem(LOCAL_MIGRATION_VERSION_KEY), null);
});

test("快照保存失败时迁移立即中止，原始数据和历史都不动", async () => {
  const storage = new MemoryStorage({
    "error-log": "legacy-entries",
    flashcards: "legacy-cards",
  });
  const sessions = [{ id: "session-1", createdAt: "2026-08-01" }];
  let replaceCalled = false;
  const snapshotError = new LocalStudyMigrationError("snapshot failed", "snapshot_failed");

  await assert.rejects(
    migrateLocalStudyData({
      storage,
      readSessions: async () => structuredClone(sessions),
      replaceSessions: async () => { replaceCalled = true; },
      createSnapshot: async () => { throw snapshotError; },
    }),
    (error) => error === snapshotError
  );

  assert.equal(replaceCalled, false);
  assert.equal(storage.getItem("error-log"), "legacy-entries");
  assert.equal(storage.getItem("flashcards"), "legacy-cards");
  assert.equal(storage.getItem(LOCAL_MIGRATION_VERSION_KEY), null);
});

test("同一个本地存储上的并发迁移只创建一份快照", async () => {
  const storage = new MemoryStorage({ "error-log": "[]", flashcards: "[]" });
  const store = new MemorySnapshotStore();
  let snapshotCalls = 0;
  const options = {
    storage,
    readSessions: async () => [],
    replaceSessions: async () => {},
    createSnapshot: async (snapshotOptions) => {
      snapshotCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 0));
      return createPreMigrationSnapshot({ ...snapshotOptions, snapshotStore: store, now: () => new Date("2026-09-02T00:00:00.000Z") });
    },
    snapshotStore: store,
    now: () => new Date("2026-09-02T00:00:00.000Z"),
  };
  const [first, second] = await Promise.all([
    migrateLocalStudyData(options),
    migrateLocalStudyData(options),
  ]);
  assert.equal(first.snapshotKey, second.snapshotKey);
  assert.equal(snapshotCalls, 1);
});

test("迁移只修复缺失/重复卡片 ID，并在完成后可从快照完整恢复", async () => {
  const originalEntries = [{ id: "entry-1", problem: "题目", dateAdded: "2026-08-01" }];
  const originalCards = [
    { id: "normal-card", front: "正常", back: "不变", dateAdded: "2026-08-01" },
    { id: "duplicate-card", front: "第一张", back: "保留原 ID", dateAdded: "2026-08-01" },
    { id: "duplicate-card", front: "第二张", back: "生成新 ID", dateAdded: "2026-08-02" },
    { front: "缺失", back: "生成 ID", dateAdded: "2026-08-03" },
  ];
  const originalEntryRaw = JSON.stringify(originalEntries);
  const originalCardsRaw = JSON.stringify(originalCards);
  const storage = new MemoryStorage({
    "error-log": originalEntryRaw,
    flashcards: originalCardsRaw,
  });
  const store = new MemorySnapshotStore();
  const sessions = [{ id: "session-1", createdAt: "2026-08-01T00:00:00.000Z" }];
  const options = migrationOptions({
    storage,
    store,
    sessions,
    now: () => new Date("2026-09-02T01:02:03.000Z"),
    makeFlashcardId: (_card, index) => `generated-${index}`,
  });

  const result = await migrateLocalStudyData(options);
  assert.equal(result.migrated, true);
  assert.equal(storage.getItem(LOCAL_MIGRATION_VERSION_KEY), "1");

  const migratedEntries = JSON.parse(storage.getItem("error-log"));
  const migratedCards = JSON.parse(storage.getItem("flashcards"));
  assert.equal(migratedEntries[0].updatedAt, "2026-08-01");
  assert.equal(migratedCards[0].id, "normal-card");
  assert.equal(migratedCards[1].id, "duplicate-card");
  assert.equal(migratedCards[2].id, "generated-2");
  assert.equal(migratedCards[3].id, "generated-3");
  assert.equal(options.getCurrentSessions()[0].updatedAt, "2026-08-01T00:00:00.000Z");

  // 模拟迁移后的数据继续变化，再走隐藏恢复路径。
  storage.setItem("error-log", "changed-entries");
  storage.setItem("flashcards", "changed-cards");
  storage.setItem(LOCAL_MIGRATION_VERSION_KEY, "1");
  await options.replaceSessions([{ id: "changed-session" }]);
  const restored = await restorePreMigrationSnapshot({
    snapshotKey: result.snapshotKey,
    storage,
    snapshotStore: store,
    readSessions: options.readSessions,
    replaceSessions: options.replaceSessions,
    keepMigrationMarker: true,
  });

  assert.equal(restored.studySessions, 1);
  assert.equal(storage.getItem("error-log"), originalEntryRaw);
  assert.equal(storage.getItem("flashcards"), originalCardsRaw);
  assert.equal(storage.getItem(LOCAL_MIGRATION_VERSION_KEY), "1");
  assert.deepEqual(options.getCurrentSessions(), sessions);
});

test("学习卡片正常 ID 不变，重复 ID 的引用会先被发现而不会盲目改错", () => {
  const repaired = repairFlashcardIds(
    [{ id: "same" }, { id: "same" }, { id: "normal" }],
    { makeId: (_card, index) => `new-${index}` }
  );
  assert.deepEqual(repaired.cards.map((card) => card.id), ["same", "new-1", "normal"]);
  assert.deepEqual(repaired.repairs, [{ index: 1, oldId: "same", newId: "new-1", reason: "duplicate" }]);

  const references = findFlashcardReferences(
    {
      entries: [{ flashcardId: "same", problem: "same" }],
      sessions: [{ reviewQueue: ["same"] }],
    },
    new Set(["same"])
  );
  assert.deepEqual(references.map((reference) => reference.path), [
    "entries[0].flashcardId",
    "sessions[0].reviewQueue[0]",
  ]);
});

test("迁移快照只能由所属账号恢复，旧快照只能由 legacy claim 持有者恢复", async () => {
  const ownerStorage = new MemoryStorage({
    "studywam-account-v1:legacy-claim": JSON.stringify({ userId: "user-a" }),
  });
  const store = new MemorySnapshotStore();
  const snapshot = await createPreMigrationSnapshot({
    storage: ownerStorage,
    snapshotStore: store,
    ownerId: "user-a",
    readSessions: async () => [{ id: "legacy-session" }],
    now: () => new Date("2026-09-03T00:00:00.000Z"),
  });

  assert.equal((await getLatestPreMigrationSnapshot({ storage: ownerStorage, ownerId: "user-a" })).key, snapshot.key);
  assert.equal(await getLatestPreMigrationSnapshot({ storage: ownerStorage, ownerId: "user-b" }), null);
  await assert.rejects(
    restorePreMigrationSnapshot({
      snapshotKey: snapshot.key,
      storage: ownerStorage,
      snapshotStore: store,
      historyOwnerId: "user-b",
      readSessions: async () => [],
      replaceSessions: async () => {},
    }),
    (error) => error?.code === "snapshot_forbidden"
  );

  const legacyStore = new MemorySnapshotStore();
  const legacyStorage = new MemoryStorage({
    "studywam-account-v1:legacy-claim": JSON.stringify({ userId: "user-a" }),
  });
  const legacySnapshot = await createPreMigrationSnapshot({
    storage: legacyStorage,
    snapshotStore: legacyStore,
    readSessions: async () => [],
    now: () => new Date("2026-09-03T01:00:00.000Z"),
  });
  assert.equal((await getLatestPreMigrationSnapshot({ storage: legacyStorage, ownerId: "user-a" })).key, legacySnapshot.key);
  assert.equal(await getLatestPreMigrationSnapshot({ storage: legacyStorage, ownerId: "user-b" }), null);
});

test("账号级恢复不会把快照内容写回浏览器全局旧 key", async () => {
  const storage = new MemoryStorage({
    "error-log": "current-global-entries",
    flashcards: "current-global-cards",
    [LOCAL_MIGRATION_VERSION_KEY]: "1",
  });
  const store = new MemorySnapshotStore();
  const snapshot = await createPreMigrationSnapshot({
    storage,
    snapshotStore: store,
    ownerId: "user-a",
    readSessions: async () => [{ id: "old-session" }],
    now: () => new Date("2026-09-04T00:00:00.000Z"),
  });
  let replaced;
  const restored = await restorePreMigrationSnapshot({
    snapshotKey: snapshot.key,
    storage,
    snapshotStore: store,
    historyOwnerId: "user-a",
    readOwnerSessions: async () => [{ id: "current-session" }],
    replaceOwnerSessions: async (_ownerId, sessions) => { replaced = sessions; },
    keepMigrationMarker: true,
  });

  assert.equal(restored.entriesRaw, "current-global-entries");
  assert.deepEqual(replaced, [{ id: "old-session" }]);
  assert.equal(storage.getItem("error-log"), "current-global-entries");
  assert.equal(storage.getItem("flashcards"), "current-global-cards");
  assert.equal(storage.getItem(LOCAL_MIGRATION_VERSION_KEY), "1");
});

test("账号级恢复保留本账号的旧记录，同时排除其他账号的记录", async () => {
  const storage = new MemoryStorage({
    "studywam-account-v1:legacy-claim": JSON.stringify({ userId: "user-a" }),
  });
  const store = new MemorySnapshotStore();
  const snapshot = await createPreMigrationSnapshot({
    storage,
    snapshotStore: store,
    ownerId: "user-a",
    readSessions: async () => [
      { id: "a-session", ownerId: "user-a" },
      { id: "b-session", ownerId: "user-b" },
      { id: "legacy-session" },
    ],
    now: () => new Date("2026-09-04T01:00:00.000Z"),
  });
  let replaced;
  await restorePreMigrationSnapshot({
    snapshotKey: snapshot.key,
    storage,
    snapshotStore: store,
    historyOwnerId: "user-a",
    readOwnerSessions: async () => [],
    replaceOwnerSessions: async (_ownerId, sessions) => { replaced = sessions; },
  });

  assert.deepEqual(replaced, [
    { id: "a-session", ownerId: "user-a" },
    { id: "legacy-session" },
  ]);
});
