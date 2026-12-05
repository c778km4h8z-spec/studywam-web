import test from "node:test";
import assert from "node:assert/strict";
import { buildReviewQueue, reviewItemKey, type ReviewItemView } from "../src/review/reviewQueue.ts";
import { createReviewController } from "../src/review/reviewController.ts";
import { renderRichTextHtml, truncateRichTextPreview } from "../src/ui/mathText.ts";

function wrong(id: string, nextReview: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    problem: `题目 ${id}`,
    subject: "math",
    nextReview,
    status: "active",
    reviewCount: 0,
    interval: 1,
    createdAt: `2026-09-01T00:00:0${id.length}Z`,
    ...extra,
  };
}

function card(id: string, nextReview: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    front: `卡片 ${id}`,
    back: `答案 ${id}`,
    subject: "物理",
    nextReview,
    status: "active",
    reviewCount: 0,
    interval: 1,
    createdAt: `2026-09-02T00:00:0${id.length}Z`,
    ...extra,
  };
}

test("统一 view model 按 dueAt → wrong → 稳定 id 排序，并保留两种不同动作", () => {
  const model = buildReviewQueue({
    now: new Date("2026-09-13T12:00:00Z"),
    timeZone: "Asia/Taipei",
    subjectLabels: { math: "数学" },
    wrongEntries: [
      wrong("wrong-z", "2026-09-12"),
      wrong("wrong-a", "2026-09-12"),
      wrong("wrong-future", "2026-09-20"),
    ],
    flashcards: [card("card-a", "2026-09-12"), card("card-future", "2026-09-20")],
  });

  assert.deepEqual(model.items.map((item) => reviewItemKey(item)), [
    "wrong:wrong-a",
    "wrong:wrong-z",
    "card:card-a",
    "wrong:wrong-future",
    "card:card-future",
  ]);
  assert.equal(model.items.find((item) => item.kind === "wrong")?.reviewAction, "wrong-practice");
  assert.equal(model.items.find((item) => item.kind === "card")?.reviewAction, "card-recall");
  assert.match(model.items[0].subtitle, /数学/);
});

test("今天按本地时区计算：跨 UTC 日期边界时 due 集合仍按本地日历日", () => {
  const model = buildReviewQueue({
    now: new Date("2026-09-13T01:00:00Z"), // Los Angeles 仍是 9 月 12 日
    timeZone: "America/Los_Angeles",
    wrongEntries: [
      wrong("local-due", "2026-09-13T00:30:00Z"), // 本地 9 月 12 日
      wrong("local-future", "2026-09-13T08:00:00Z"), // 本地 9 月 13 日
    ],
    flashcards: [],
  });
  assert.equal(model.today, "2026-09-12");
  assert.deepEqual(model.dueItems.map((item) => item.id), ["local-due"]);
  assert.deepEqual(model.upcomingItems.map((item) => item.id), ["local-future"]);

  const nextDay = buildReviewQueue({
    now: new Date("2026-09-13T08:00:00Z"),
    timeZone: "Asia/Tokyo",
    wrongEntries: [wrong("tokyo-due", "2026-09-13T00:30:00Z")],
    flashcards: [],
  });
  assert.equal(nextDay.today, "2026-09-13");
  assert.deepEqual(nextDay.dueItems.map((item) => item.id), ["tokyo-due"]);
});

test("复习列表预览不会把只读 LaTeX 公式截成半个公式", () => {
  const source = `$x^2$ ${"说明 ".repeat(55)} $A^1=\\begin{pmatrix}1 & 0 \\\\ 0 & 1\\end{pmatrix}$`;
  const preview = truncateRichTextPreview(source, 180);
  const model = buildReviewQueue({
    now: new Date("2026-09-13T12:00:00Z"),
    timeZone: "Asia/Taipei",
    wrongEntries: [wrong("latex", "2026-09-13", { problem: source })],
    flashcards: [],
  });

  assert.equal(model.dueItems[0]?.title, preview);
  assert.match(renderRichTextHtml(preview), /katex/);
  assert.doesNotMatch(preview, /\\begin\{pmatrix\}/);
  assert.doesNotMatch(renderRichTextHtml(preview), /\\begin\{pmatrix\}/);
});

test("locked 不进入 badge/开始数量；50 项不被硬截断；旧字段和 mastered 不崩溃", () => {
  const dueEntries = Array.from({ length: 10 }, (_, index) => wrong(`wrong-${index}`, "2026-09-13"));
  const fiftyCards = Array.from({ length: 50 }, (_, index) => card(`card-${index}`, "2026-09-13"));
  const model = buildReviewQueue({
    now: new Date("2026-09-13T12:00:00Z"),
    timeZone: "Asia/Taipei",
    wrongEntries: [
      ...dueEntries,
      { id: "old-no-due" },
      wrong("mastered", "2026-09-13", { status: "mastered" }),
    ],
    flashcards: fiftyCards,
    canReviewWrongBook: false,
    canReviewCards: true,
  });
  assert.equal(model.dueItems.length, 60);
  assert.equal(model.lockedDueItems.length, 10);
  assert.equal(model.executableDueItems.length, 50);
  assert.equal(model.executableDueItems.filter((item) => item.kind === "card").length, 50);
  assert.equal(model.dueItems.some((item) => item.id === "mastered"), false);

  const lockedCards = buildReviewQueue({
    now: new Date("2026-09-13T12:00:00Z"),
    timeZone: "Asia/Taipei",
    wrongEntries: dueEntries.slice(0, 6),
    flashcards: [
      ...fiftyCards.slice(0, 4),
    ],
    canReviewWrongBook: true,
    canReviewCards: false,
  });
  assert.equal(lockedCards.dueItems.length, 10);
  assert.equal(lockedCards.executableDueItems.length, 6);
  assert.equal(lockedCards.lockedDueItems.length, 4);
});

test("真实复习控制器：队列在开始时冻结，评分保存失败留在当前项，成功后才推进", async () => {
  const items = [
    {
      kind: "card" as const,
      id: "card-1",
      dueAt: "2026-09-13",
      status: "active" as const,
      title: "卡片 1",
      subtitle: "物理",
      reviewAction: "card-recall" as const,
      locked: false,
      createdAt: "",
    },
    {
      kind: "wrong" as const,
      id: "wrong-1",
      dueAt: "2026-09-13",
      status: "active" as const,
      title: "错题 1",
      subtitle: "数学",
      reviewAction: "wrong-practice" as const,
      locked: false,
      createdAt: "",
    },
  ];
  const controller = createReviewController();
  controller.start(items);
  assert.equal(controller.getSnapshot().currentItem?.id, "card-1");

  let release: ((value: boolean) => void) | undefined;
  const pendingSave = new Promise<boolean>((resolve) => { release = resolve; });
  const first = controller.scoreCurrent(5, () => pendingSave);
  const duplicate = await controller.scoreCurrent(5, async () => true);
  assert.equal(duplicate.busy, true);
  assert.equal(controller.getSnapshot().currentItem?.id, "card-1");
  release?.(false);
  const failed = await first;
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, "persist-failed");
  assert.equal(controller.getSnapshot().currentItem?.id, "card-1");

  const saved = await controller.scoreCurrent(3, async () => true);
  assert.equal(saved.ok, true);
  assert.equal(controller.getSnapshot().currentItem?.id, "wrong-1");

  controller.skipCurrent();
  assert.equal(controller.getSnapshot().phase, "complete");
  assert.equal(controller.getSnapshot().completedCount, 1);
  assert.equal(controller.getSnapshot().skippedCount, 1);
});

test("控制器支持同一运行期暂停/恢复、删除和外部错题评分，不把新项目插入当前队列", () => {
  const item = (kind: "wrong" | "card", id: string): ReviewItemView => ({
    kind,
    id,
    dueAt: "2026-09-13",
    status: "active",
    title: id,
    subtitle: "数学",
    reviewAction: kind === "wrong" ? "wrong-practice" : "card-recall",
    locked: false,
    createdAt: "",
  });
  const controller = createReviewController();
  controller.start([item("wrong", "w1"), item("card", "c1")]);
  controller.pause();
  assert.equal(controller.getSnapshot().phase, "paused");
  assert.equal(controller.skipCurrent().reason, "not-current");
  controller.resume();
  assert.equal(controller.markCurrentScored({ kind: "wrong", id: "w1" }).ok, true);
  assert.equal(controller.getSnapshot().currentItem?.id, "c1");
  controller.setAvailableItems([item("card", "c1"), item("card", "new-due")]);
  assert.deepEqual(controller.getSnapshot().queue.map((value) => value.id), ["w1", "c1"]);
  assert.equal(controller.getSnapshot().currentIndex, 1, "retain the completed prefix for durable round statistics");
  assert.equal(controller.getSnapshot().completedCount, 1);
  assert.equal(controller.removeCurrent().ok, true);
  assert.equal(controller.getSnapshot().phase, "complete");
});
