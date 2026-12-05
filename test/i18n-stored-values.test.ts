import test from "node:test";
import assert from "node:assert/strict";
import { window, mount } from "./support-dom.ts";
import { createElement } from "react";
import { createServer } from "vite";

// 这个文件单独跑在自己的进程里：先把语言设成英文，再加载组件（语言在首次加载时确定）。
window.localStorage.setItem("studywam-locale", "en");
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
test.after(() => vite.close());
const { default: ClassificationEditor } = await vite.ssrLoadModule("/src/wrongBook/ClassificationEditor.tsx");
const { buildReviewQueue } = await import("../src/review/reviewQueue.ts");
const { getLocale } = await import("../src/i18n/locale.ts");
const { deletionConfirmationFor } = await import("../src/community/accountDeletionInput.ts");

test("英文界面：分类编辑器显示英文名，保存回去的仍是原中文存储值", async () => {
  assert.equal(getLocale(), "en");
  let saved: Record<string, unknown> | null = null;
  const view = await mount(() => createElement(ClassificationEditor, {
    entry: { id: "e1", chapter: "二次函数", category: "计算错了" },
    chapters: ["一元二次方程", "二次函数"],
    subjectKey: "math",
    onAddTopic: () => null,
    onSave: (updates: Record<string, unknown>) => { saved = updates; },
    onCancel: () => {},
  }));
  const reason = view.find("#reason-e1") as HTMLSelectElement;
  const topic = view.find("#topic-e1") as HTMLSelectElement;
  assert.equal(reason.value, "计算错了");
  assert.equal(reason.selectedOptions[0].textContent, "Calculation error");
  assert.equal(topic.value, "二次函数");
  assert.equal(topic.selectedOptions[0].textContent, "Quadratic functions");
  assert.ok([...reason.options].every((option) => !/[一-鿿]/.test(option.textContent || "")));
  await view.click(".msc-classification-actions .msc-btn-primary");
  assert.deepEqual(saved, { chapter: "二次函数", chapterDetail: "", category: "计算错了", categoryDetail: "" });
  view.unmount();
});

test("英文界面：复习列表显示英文学科名与日期，不改动记录", () => {
  const entry = { id: "w1", subject: "math", problem: "x^2=1", nextReview: "2026-09-20", status: "active", reviewCount: 0 };
  const card = { id: "c1", subject: "物理", chapter: "力与运动", front: "F=ma", nextReview: "2026-09-20", status: "active", reviewCount: 1, interval: 3 };
  const snapshot = JSON.stringify([entry, card]);
  const model = buildReviewQueue({
    now: new Date("2026-09-25T00:00:00Z"), timeZone: "UTC", subjectLabels: { math: "数学" },
    wrongEntries: [entry], flashcards: [card], canReviewWrongBook: true, canReviewCards: true,
  } as never);
  const items = [...model.items];
  const wrong = items.find((item) => item.id === "w1")!;
  const recall = items.find((item) => item.id === "c1")!;
  assert.match(wrong.subtitle, /^Math · Question: /);
  assert.equal(recall.subtitle, "Physics · Review 2 · every 3 days · Force & motion");
  assert.equal(JSON.stringify([entry, card]), snapshot);
});

test("英文界面：输入英文确认语注销，发给服务端的仍是原中文口令", () => {
  assert.equal(deletionConfirmationFor("DELETE MY ACCOUNT"), "永久删除我的账号");
  assert.equal(deletionConfirmationFor("  DELETE MY ACCOUNT "), "永久删除我的账号");
  assert.equal(deletionConfirmationFor("永久删除我的账号"), "永久删除我的账号");
  assert.equal(deletionConfirmationFor("delete my account"), null);
  assert.equal(deletionConfirmationFor(""), null);
});

test("英文界面：旧数据迁移成书本时仍按中文学科标签归位", async () => {
  const { buildNotebookMigration } = await import("../src/notebooks/notebookMigration.ts");
  const result = buildNotebookMigration({
    entries: [{ id: "w1", subject: "math", chapter: "二次函数" }],
    flashcards: [{ id: "c1", subject: "化学", chapter: "其他" }],
  });
  assert.deepEqual(result.notebooks.map((book) => book.name), ["Math", "Chemistry"]);
  assert.equal(result.flashcards[0].notebookId, result.notebooks[1].id);
  assert.equal(result.entries[0].sectionId ? result.notebooks[0].sections[0].name : "", "二次函数");
});
