import test from "node:test";
import assert from "node:assert/strict";
import {
  StudyBackupError,
  mergeStudyBackupData,
  persistStudyBackupLocalData,
  studyBackupSummary,
  validateStudyBackup,
} from "../src/studyBackup.ts";

function sampleBackup(overrides = {}) {
  return {
    format: "studywam-local-backup",
    version: 1,
    exportedAt: "2026-08-31T00:00:00.000Z",
    data: {
      entries: [
        {
          id: "entry-1",
          problem: "示例错题",
          dateAdded: "2026-08-30",
          nextReview: "2026-09-01",
          status: "active",
        },
      ],
      flashcards: [
        {
          id: "card-1",
          front: "光合作用在哪里发生？",
          back: "叶绿体",
          nextReview: "2026-09-01",
          status: "active",
        },
      ],
      customChaptersBySubject: { biology: ["植物生理"] },
      historySessions: [
        {
          id: "history-1",
          updatedAt: "2026-08-31T00:00:00.000Z",
          messages: [{ role: "user", displayText: "先看这道题", hadImage: true }],
        },
      ],
      images: [],
      ...overrides,
    },
  };
}

test("StudyWAM 备份格式通过校验并能生成摘要", () => {
  const backup = validateStudyBackup(sampleBackup());
  assert.deepEqual(studyBackupSummary(backup), {
    notebooks: 0,
    entries: 1,
    flashcards: 1,
    history: 1,
    images: 0,
  });
});

test("拒绝未知格式、未来版本和不完整记录", () => {
  assert.throws(
    () => validateStudyBackup({ ...sampleBackup(), format: "other-app" }),
    StudyBackupError
  );
  assert.throws(
    () => validateStudyBackup({ ...sampleBackup(), version: 2 }),
    StudyBackupError
  );
  assert.throws(
    () => validateStudyBackup(sampleBackup({ flashcards: [{ id: "broken" }] })),
    /学习卡片/
  );
  assert.throws(
    () => validateStudyBackup(sampleBackup({ historySessions: [{ id: "history-1", updatedAt: "2026-08-31T00:00:00.000Z", historyType: "other", messages: [] }] })),
    /历史记录/
  );
});

test("导入采用非破坏性合并，相同 ID 保留当前记录", () => {
  const currentEntry = {
    id: "entry-1",
    problem: "当前设备已经修改过的题目",
    dateAdded: "2026-08-30",
    nextReview: "2026-09-05",
    status: "active",
  };
  const imported = sampleBackup({
    entries: [
      {
        ...sampleBackup().data.entries[0],
        problem: "备份里的旧题目正文",
        stuckPoint: { text: "不会列出受力方程", source: "student", confirmed: true },
      },
      {
        id: "entry-2",
        problem: "备份中的新题目",
        dateAdded: "2026-08-31",
        nextReview: "2026-09-02",
        status: "active",
      },
    ],
  });
  const merged = mergeStudyBackupData(
    {
      entries: [currentEntry],
      flashcards: [],
      customChaptersBySubject: { biology: ["遗传"] },
    },
    imported
  );

  assert.equal(merged.entries.length, 2);
  assert.equal(merged.entries[0].problem, "当前设备已经修改过的题目");
  assert.deepEqual(merged.entries[0].stuckPoint, {
    text: "不会列出受力方程",
    source: "student",
    confirmed: true,
  });
  assert.equal(merged.entriesAdded, 1);
  assert.equal(merged.entriesUpdated, 1);
  assert.equal(merged.flashcardsAdded, 1);
  assert.deepEqual(merged.customChaptersBySubject.biology, ["遗传", "植物生理"]);
});

test("写入本地存储后返回可恢复旧值的回滚函数", () => {
  const values = new Map([
    ["error-log", "old-entries"],
    ["flashcards", "old-cards"],
  ]);
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const rollback = persistStudyBackupLocalData(
    { entries: [], flashcards: [], customChaptersBySubject: {} },
    storage
  );
  assert.equal(values.get("error-log"), "[]");
  rollback();
  assert.equal(values.get("error-log"), "old-entries");
  assert.equal(values.get("flashcards"), "old-cards");
  assert.equal(values.has("custom-chapters-v2"), false);
});
