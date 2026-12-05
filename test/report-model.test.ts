import test from "node:test";
import assert from "node:assert/strict";
import { buildLearningReport } from "../src/report/reportModel.ts";

test("报告模型只使用观察窗口内的真实日期，并限制证据为三条", () => {
  const report = buildLearningReport({
    now: "2026-09-14T12:00:00+08:00",
    entries: [
      {
        id: "due",
        status: "active",
        chapter: "函数",
        category: "计算错了",
        nextReview: "2026-09-13",
        dateAdded: "2026-09-01",
        reviewCount: 3,
      },
      {
        id: "new",
        status: "active",
        chapter: "",
        category: "",
        nextReview: "2026-09-20",
        dateAdded: "2026-09-14",
        reviewCount: 0,
      },
      {
        id: "old",
        status: "active",
        chapter: "函数",
        category: "其他",
        categoryDetail: "旧记录",
        nextReview: "2026-09-20",
        dateAdded: "2026-01-01",
        reviewCount: 0,
      },
    ],
    historySessions: [
      { id: "history-current", createdAt: "2026-09-10T09:00:00+08:00" },
      { id: "history-old", createdAt: "2026-01-01T09:00:00+08:00" },
    ],
    flashcards: [{ id: "card-1" }],
  });

  assert.equal(report.period.start, "2026-08-16");
  assert.equal(report.period.end, "2026-09-14");
  assert.equal(report.counts.dueEntries, 1);
  assert.equal(report.counts.recentEntries, 2);
  assert.equal(report.counts.historySessions, 1);
  assert.equal(report.evidence.length, 3);
  assert.match(report.summary, /3 道未掌握错题/);
  assert.match(report.change.detail, /无法可靠比较/);
  assert.equal(report.distribution.find((item) => item.label === "计算错了")?.count, 1);
  assert.equal(report.distribution.find((item) => item.label === "未填写")?.count, 1);
});

test("没有记录时报告明确降级，不生成趋势或伪造下一步", () => {
  const report = buildLearningReport({ now: "2026-09-14", entries: [], historySessions: [], flashcards: [] });
  assert.match(report.summary, /没有足够的学习记录/);
  assert.equal(report.evidence.length, 0);
  assert.equal(report.nextSteps.length, 0);
  assert.equal(report.distribution.length, 0);
  assert.match(report.change.detail, /不画推算趋势/);
});

test("旧卡片和日期未知卡片不被描述成观察窗口内的新卡片", () => {
  const report = buildLearningReport({
    now: "2026-09-14",
    entries: [],
    historySessions: [],
    flashcards: [
      { id: "old-card", createdAt: "2020-01-01T00:00:00.000Z" },
      { id: "unknown-card" },
    ],
  });
  assert.equal(report.counts.cards, 2);
  assert.equal(report.counts.recentCards, 0);
  assert.equal(report.counts.unknownDateCards, 1);
  assert.match(report.summary, /观察窗口内有 0 条历史记录和 0 张有日期的新卡片/);
  assert.match(report.summary, /1 张卡片日期未知/);
  assert.doesNotMatch(report.summary, /本周期保存了 2 张/);
});

test("报告的错题、历史和卡片都按当前科目范围过滤", () => {
  const report = buildLearningReport({
    now: "2026-09-14",
    subjectKeys: ["physics"],
    subjectLabels: ["物理"],
    entries: [
      { id: "physics-entry", subject: "physics", problem: "物理题", status: "active" },
      { id: "chemistry-entry", subject: "chemistry", problem: "化学题", status: "active" },
    ],
    historySessions: [
      { id: "physics-history", subject: "物理", createdAt: "2026-09-14" },
      { id: "chemistry-history", subject: "chemistry", createdAt: "2026-09-14" },
    ],
    flashcards: [
      { id: "physics-card", subject: "物理", createdAt: "2026-09-14" },
      { id: "chemistry-card", subject: "chemistry", createdAt: "2026-09-14" },
    ],
  });
  assert.equal(report.counts.entries, 1);
  assert.equal(report.counts.historySessions, 1);
  assert.equal(report.counts.cards, 1);
  assert.equal(report.evidence.every((item) => !/化学/.test(`${item.label}${item.detail}`)), true);
});
