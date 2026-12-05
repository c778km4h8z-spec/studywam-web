import { readFile } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { renderRouteAtPath } from "./support-route-render.ts";

const wrongBookPageSource = await readFile(new URL("../src/wrongBook/WrongBookPage.tsx", import.meta.url), "utf8");
const wrongBookCard = await readFile(new URL("../src/wrongBook/WrongBookEntryCard.tsx", import.meta.url), "utf8");
const desktopShellSource = await readFile(new URL("../src/desktop-shell.css", import.meta.url), "utf8");

type Entry = Record<string, unknown> & { id: string };

function entry(id: string, overrides: Partial<Entry> = {}): Entry {
  return {
    id,
    problem: `题目 ${id}`,
    chapter: "函数",
    category: "计算错了",
    subject: "math",
    dateAdded: "2026-09-01",
    nextReview: "2026-09-02",
    reviewCount: 1,
    repetition: 1,
    interval: 3,
    notebookId: "nb-math",
    status: "active",
    ...overrides,
  };
}

const dueEntry = entry("due-1");
const upcomingEntry = entry("upcoming-1", { problem: "题目 upcoming-1", nextReview: "2026-09-03" });
const masteredEntry = entry("mastered-1", { problem: "题目 mastered-1", status: "mastered" });

function wrongBookRouteProps(overrides: Record<string, unknown> = {}) {
  const noop = () => {};
  return {
    SUBJECTS: { math: { label: "数学" } },
    subject: "math",
    subjectViewAll: false,
    activeList: [dueEntry, upcomingEntry],
    masteredList: [masteredEntry],
    dueList: [dueEntry],
    upcomingList: [upcomingEntry],
    showQuickAdd: false,
    setShowQuickAdd: noop,
    quickProblem: "",
    setQuickProblem: noop,
    quickChapter: "未分类",
    setQuickChapter: noop,
    addCustomChapter: () => "",
    allChapters: ["函数", "其他", "未分类"],
    quickCategory: "计算错了",
    setQuickCategory: noop,
    CATEGORIES: ["审题错误", "计算错了"],
    UNFILLED_REASON: "未填写",
    addEntry: async () => {},
    classificationEditorEntryId: null,
    contentEditorEntryId: null,
    chaptersFor: () => ["函数", "其他", "未分类"],
    allFree: false,
    paid: true,
    savedGeneratedQuestionIds: [],
    onUsageChange: noop,
    cardPickMode: false,
    cardPickedIds: [],
    onCardPickedIdsChange: noop,
    setClassificationEditorEntryId: noop,
    setContentEditorEntryId: noop,
    deleteEntry: noop,
    saveClassification: noop,
    saveWrongBookContent: noop,
    renameWrongBookEntry: noop,
    canEditWrongBookImages: true,
    loadWrongBookImage: async () => null,
    formatShort: (value: string) => String(value),
    daysUntil: () => 3,
    // App 里的真实卡片组件不导出，这里只要确认列表确实把条目交给了它。
    WrongBookEntryCard: ({ entry: item }: { entry: Entry }) =>
      React.createElement("div", { "data-testid": `entry-${item.id}` }, String(item.problem)),
    actions: {
      redoEntry: noop,
      startGeneratedQuestion: noop,
      addGeneratedQuestion: async () => ({ entryId: "entry-1" }),
      confirmCardSelection: noop,
      cancelCardSelection: noop,
    },
    ...overrides,
  };
}

function notebookRuntime(wrongOverrides: Record<string, unknown> = {}) {
  const noop = () => {};
  const wrongBookProps = wrongBookRouteProps(wrongOverrides);
  const entries = (wrongBookProps.activeList as Entry[]).concat(wrongBookProps.masteredList as Entry[]);
  return {
    notebooks: [{ id: "nb-math", name: "数学", cover: "ruled", sections: [], sortOrder: 0, createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z" }],
    entries,
    cards: [],
    daysUntil: (value: unknown) => String(value).includes("09-02") ? 0 : 3,
    wrongBookProps,
    cardsProps: { actions: { chooseCardSources: noop, useSelectedCardSources: noop, saveGeneratedCards: noop, openReview: noop } },
    canUseWrongBook: true,
    canUseCards: true,
    actions: { create: noop, rename: noop, changeCover: noop, reorder: noop, addSection: noop, renameSection: noop, reorderSections: noop, removeSection: noop, move: noop, deleteEmpty: noop, deleteAndMove: noop, deleteWithContents: noop },
    onOpenReview: noop,
  };
}

test("/notebooks/:id 由 Router 挂载书本页，列表先显示手动与多选入口", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/notebooks/nb-math", {
      notebooks: notebookRuntime(),
    });

    // 书内按章节聚合；三种复习状态的真实条目都保留。
    assert.match(rendered, /paper-book-chapter/);
    assert.match(rendered, /没有分章节/);
    assert.match(rendered, /3 道/);
    assert.match(rendered, /entry-due-1/);
    assert.match(rendered, /entry-upcoming-1/);
    assert.match(rendered, /entry-mastered-1/);
    // Practice 仍然长在书本页里，但默认隐藏，必须从多选操作条进入。
    assert.match(rendered, /根据错题生成针对性练习/);
    assert.match(rendered, /class="msc-notebook-practice-flow"/);
    assert.match(rendered, /hidden="" class="msc-notebook-practice-flow"/);
    // 搜索和手动添加入口都在。
    assert.match(rendered, /搜索错题/);
    assert.match(rendered, /class="msc-shelf-search"/);
    assert.doesNotMatch(rendered, /支持搜索题目文字、章节/);
    assert.match(rendered, />\+ 手动记一道</);
    assert.match(rendered, />多选</);
    assert.doesNotMatch(rendered, />统一复习</);
  } finally {
    await vite.close();
  }
});

test("手动记一道展开时渲染完整的快速添加表单", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/notebooks/nb-math", {
      notebooks: notebookRuntime({ showQuickAdd: true, quickProblem: "待保存的题目" }),
    });

    assert.match(rendered, /placeholder="题目内容"/);
    assert.match(rendered, /待保存的题目/);
    assert.match(rendered, /章节（可选）/);
    assert.match(rendered, /学科/);
    assert.doesNotMatch(rendered, /批量添加新类型/);
  } finally {
    await vite.close();
  }
});

test("从学习卡片来选来源时，错题本换成选题面板，出题面板让位", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/notebooks/nb-math", {
      notebooks: notebookRuntime({
        cardPickMode: true,
        cardPickedIds: ["due-1"],
      }),
    });

    assert.match(rendered, /选择用于生成卡片的错题/);
    assert.match(rendered, /返回学习卡片（已选 1 道）/);
    assert.doesNotMatch(rendered, /根据错题生成针对性练习/);
    // 勾选框跟着列表一起出现，跨分页按 id 记选中。
    assert.match(rendered, /wrong-book-pick-due-1/);
    assert.match(rendered, /class="msc-visually-hidden" for="wrong-book-pick-due-1"/);
    assert.match(rendered, /选择：题目 due-1/);
    assert.doesNotMatch(rendered, /已选中，用它/);
  } finally {
    await vite.close();
  }
});

test("没有错题时给出空状态，而不是空白页", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/notebooks/nb-math", {
      notebooks: notebookRuntime({
        activeList: [],
        masteredList: [],
        dueList: [],
        upcomingList: [],
      }),
    });

    assert.match(rendered, /还没有错题记录/);
  } finally {
    await vite.close();
  }
});

test("错题本只渲染列表卡片，不重复渲染当前题目的右侧详情", () => {
  assert.doesNotMatch(wrongBookPageSource, /selectedEntry|msc-wrongbook-detail|<aside/);
  assert.doesNotMatch(wrongBookCard, /selected = false|msc-entry-select|aria-pressed/);
  assert.match(wrongBookCard, /className=\{`msc-notebook-entry\$\{due/);
  assert.match(wrongBookCard, /<ActionMenu/);
});

test("宽屏错题本布局保持单列，不为已移除的详情面板预留第二列", () => {
  assert.match(
    desktopShellSource,
    /\.msc-wrongbook-layout\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\)/,
  );
  assert.doesNotMatch(desktopShellSource, /\.msc-wrongbook-detail\s*\{/);
  assert.doesNotMatch(desktopShellSource, /grid-template-columns:\s*(?:minmax\(280px, 380px\)|380px minmax\(520px, 1fr\))/);
});
