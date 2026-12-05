import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";

/*
 * U3：复习页顶部不再打开空白题。列表和播放器里的入口叫「我来讲」。
 * 「已掌握」默认收起。复习条只留位置、退出复习、跳过，保存成功是这一行里的小字。
 */

const vite = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "silent",
});

const { default: ReviewQueuePage } = await vite.ssrLoadModule("/src/review/ReviewQueuePage.tsx");
const { default: ReviewSessionBar } = await vite.ssrLoadModule("/src/review/ReviewSessionBar.tsx");
const { buildReviewQueue } = await vite.ssrLoadModule("/src/review/reviewQueue.ts");

test.after(async () => {
  await vite.close();
});

function makeController() {
  const snapshot: {
    phase: string;
    queue: unknown[];
    currentIndex: number;
    currentItem: unknown;
    completedCount: number;
    skippedCount: number;
    scoredKeys: unknown[];
    pendingKey: string | null;
    error: string;
  } = {
    phase: "idle",
    queue: [],
    currentIndex: 0,
    currentItem: null,
    completedCount: 0,
    skippedCount: 0,
    scoredKeys: [],
    pendingKey: null,
    error: "",
  };
  return {
    snapshot,
    start: () => {},
    pause: () => {},
    resume: () => {},
    skipCurrent: () => ({ ok: true }),
    markCurrentScored: () => ({ ok: true }),
    remove: () => ({ ok: true }),
    removeCurrent: () => ({ ok: true }),
    scoreCurrent: async () => ({ ok: true }),
  };
}

function pageProps(extra: Record<string, unknown> = {}) {
  return {
    model: buildReviewQueue({}),
    controller: makeController(),
    onStartWrongReview: () => {},
    onDeleteItem: async () => true,
    onOpenWrongBook: () => {},
    onOpenCards: () => {},
    onOpenSubscription: () => {},
    ...extra,
  };
}

test("复习页头部没有空白讲题入口，书架和报告还在", async () => {
  const harness = await mount(() => React.createElement(ReviewQueuePage, pageProps({ onOpenReport: () => {} })));
  try {
    const buttons = harness.findAll("header.msc-review-heading button") as HTMLButtonElement[];
    const labels = buttons.map((button) => button.textContent?.replace(/\s+/g, "") || "");
    assert.deepEqual(labels, ["书架", "查看报告"]);
    assert.equal(harness.html().includes("讲题检查"), false);
  } finally {
    harness.unmount();
  }
});

test("列表「…」里的讲题叫「我来讲」，点了打开这一条", async () => {
  const opened: string[] = [];
  const model = buildReviewQueue({
    wrongEntries: [{ id: "due", problem: "到期题", nextReview: "2020-01-01", status: "active" }],
  });
  const harness = await mount(() => React.createElement(ReviewQueuePage, pageProps({
    model,
    onOpenExplain: (item: { id: string }) => { opened.push(item.id); },
  })));
  try {
    assert.equal(harness.html().includes("讲题检查"), false);
    await harness.click(".msc-review-list .msc-action-menu-trigger");
    const explain = harness.findAll("[role='menuitem']").find((button) => button.textContent?.includes("我来讲"));
    assert.ok(explain, "菜单里应有「我来讲」");
    await harness.click("[role='menuitem']");
    assert.deepEqual(opened, ["due"]);
  } finally {
    harness.unmount();
  }
});

test("已掌握默认收起，只显示数量，点开才看见题目", async () => {
  const model = buildReviewQueue({
    wrongEntries: [
      { id: "due", problem: "到期题", nextReview: "2020-01-01", status: "active" },
      { id: "m1", problem: "掌握题甲", nextReview: "2020-01-01", status: "mastered" },
      { id: "m2", problem: "掌握题乙", nextReview: "2020-01-01", status: "mastered" },
    ],
  });
  const harness = await mount(() => React.createElement(ReviewQueuePage, pageProps({ model })));
  try {
    const toggle = harness.find(".msc-review-mastered-toggle") as HTMLButtonElement;
    assert.equal(toggle.textContent?.replace(/\s+/g, ""), "已掌握2项");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(harness.html().includes("掌握题甲"), false);
    await harness.click(".msc-review-mastered-toggle");
    assert.equal((harness.find(".msc-review-mastered-toggle") as HTMLButtonElement).getAttribute("aria-expanded"), "true");
    assert.equal(harness.html().includes("掌握题甲"), true);
    assert.equal(harness.html().includes("掌握题乙"), true);
  } finally {
    harness.unmount();
  }
});

test("播放器里的讲题叫「我来讲」，跳过仍写明不评分", async () => {
  const item = {
    kind: "wrong", id: "w1", dueAt: "2026-01-01", status: "active", title: "因式分解",
    subtitle: "数学", reviewAction: "wrong-practice", locked: false, createdAt: "2026-01-01",
  };
  const opened: string[] = [];
  const controller = makeController();
  controller.snapshot = {
    ...controller.snapshot,
    phase: "active",
    queue: [item],
    currentItem: item,
  };
  const harness = await mount(() => React.createElement(ReviewQueuePage, pageProps({
    controller,
    onOpenExplain: (entry: { id: string }) => { opened.push(entry.id); },
  })));
  try {
    const explain = [...harness.findAll(".msc-review-current-actions button")].find((button) => button.textContent?.includes("我来讲"));
    assert.ok(explain);
    explain.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    assert.deepEqual(opened, ["w1"]);
    assert.match(harness.html(), /跳过，不评分/);
    assert.equal(harness.html().includes("讲题检查"), false);
  } finally {
    harness.unmount();
  }
});

test("复习条是一行：位置、退出复习、跳过，保存成功是小字", () => {
  const html = renderToStaticMarkup(React.createElement(ReviewSessionBar, {
    session: { index: 0, total: 5, onPause: () => {}, onSkip: () => {} },
    savedNote: "本轮与草稿已保存到此设备",
  }));
  assert.match(html, /第 1 \/ 5 项/);
  assert.match(html, />退出复习</);
  assert.match(html, />跳过</);
  assert.match(html, /msc-review-session-note">本轮与草稿已保存到此设备/);
  assert.doesNotMatch(html, /暂停并返回复习|跳过，不评分|讲题检查/);
});
