import test from "node:test";
import assert from "node:assert/strict";
import {
  NOTEBOOK_COVERS, addNotebookSection, createNotebook, displayNotebookCover, hasDuplicateNotebookName,
  leastUsedNotebookCover, migratedNotebookId, migratedSectionId, removeNotebookSection,
  renameNotebook, renameNotebookSection, reorderNotebookSections, resolveNotebookPlacement, validateNotebookName,
} from "../src/notebooks/notebookModel.ts";
import { NOW } from "./notebook-test-support.ts";

test("书本名称去首尾空白、保留内部空格，按 Unicode 字符校验 1–30 字", () => {
  assert.deepEqual(validateNotebookName("  期中  复习  "), { ok: true, name: "期中  复习" });
  assert.deepEqual(validateNotebookName(" \n "), { ok: false, code: "empty" });
  assert.equal(validateNotebookName("📚".repeat(30)).ok, true);
  assert.deepEqual(validateNotebookName("字".repeat(31)), { ok: false, code: "too_long" });
  assert.throws(() => createNotebook(" ", []), /notebook_name_empty/);
});

test("新书本允许重名，单独返回重名提示依据；不绑定学科", () => {
  const first = createNotebook("  数学 ", [], { now: NOW, uuid: "first" });
  const second = createNotebook("数学", [first], { now: NOW, uuid: "second" });
  assert.equal(hasDuplicateNotebookName([first], " 数学 "), true);
  assert.equal(hasDuplicateNotebookName([first], "物理"), false);
  assert.deepEqual(first, { id: "nb-first", name: "数学", cover: "ruled", sections: [], sortOrder: 0, createdAt: NOW, updatedAt: NOW });
  assert.equal(second.name, first.name);
  assert.notEqual(second.id, first.id);
  assert.equal(second.sortOrder, 1);
  assert.match(createNotebook("新书本", []).id, /^nb-[0-9a-f-]{36}$/);
});

test("默认封面使用最少优先、并列按规定顺序；未知样式仅显示回退", () => {
  const books = NOTEBOOK_COVERS.map((cover, index) => createNotebook(`书${index}`, [], { cover, uuid: String(index) }));
  assert.equal(leastUsedNotebookCover([]), "ruled");
  assert.equal(leastUsedNotebookCover(books), "ruled");
  assert.equal(leastUsedNotebookCover([books[0]]), "grid");
  assert.equal(leastUsedNotebookCover([...books, books[0]]), "grid");
  const future = { ...books[0], cover: "future-cover" };
  assert.equal(displayNotebookCover(future.cover), "plain");
  assert.equal(future.cover, "future-cover");
  for (const cover of NOTEBOOK_COVERS) assert.equal(displayNotebookCover(cover), cover);
});

test("章节新增、改名、排序、删除是不可变操作，改名保留章节 ID", () => {
  const original = createNotebook("物理", [], { now: NOW, uuid: "physics" });
  const first = addNotebookSection(original, " 力学 ", { now: NOW, uuid: "forces" });
  const second = addNotebookSection(first, "实验", { now: NOW, uuid: "labs" });
  const renamed = renameNotebookSection(second, "ns-forces", "运动", "2026-09-18T00:00:00Z");
  assert.equal(original.sections.length, 0);
  assert.equal(first.sections[0].name, "力学");
  assert.equal(renamed.sections[0].id, "ns-forces");
  assert.equal(renamed.sections[0].name, "运动");
  assert.equal(renamed.updatedAt, "2026-09-18T00:00:00Z");
  const reordered = reorderNotebookSections(renamed, ["ns-labs", "ns-forces"], NOW);
  assert.deepEqual(reordered.sections.map((s) => [s.id, s.sortOrder]), [["ns-labs", 0], ["ns-forces", 1]]);
  assert.throws(() => reorderNotebookSections(second, ["ns-forces", "ns-forces"]), /order_invalid/);
  assert.throws(() => reorderNotebookSections(second, ["missing", "ns-labs"]), /order_invalid/);
  assert.throws(() => reorderNotebookSections(second, ["ns-labs"]), /order_invalid/);
  assert.throws(() => addNotebookSection(original, "  "), /name_empty/);
  const removed = removeNotebookSection(reordered, "ns-forces", NOW);
  assert.deepEqual(removed.sections.map((s) => s.id), ["ns-labs"]);
  assert.equal(resolveNotebookPlacement({ notebookId: removed.id, sectionId: "ns-forces" }, [removed]).section, null);
  assert.equal(renameNotebook(original, "化学", NOW).name, "化学");
  assert.equal(original.name, "物理");
});

test("不存在的书本归待整理，跨书本的章节 ID 不被误认", () => {
  const book = addNotebookSection(createNotebook("综合", []), "函数", { uuid: "section" });
  assert.deepEqual(resolveNotebookPlacement({}, [book]), { notebook: null, section: null });
  assert.deepEqual(resolveNotebookPlacement({ notebookId: "gone", sectionId: "ns-section" }, [book]), { notebook: null, section: null });
  assert.equal(resolveNotebookPlacement({ notebookId: book.id, sectionId: "ns-section" }, [book]).section?.name, "函数");
  assert.equal(resolveNotebookPlacement({ notebookId: book.id, sectionId: "other" }, [book]).section, null);
});

test("迁移 ID 跨运行稳定，章节 ID 包含书本与章节名的哈希", () => {
  assert.equal(migratedNotebookId("physics"), "nb-migrated-physics");
  assert.equal(migratedSectionId("nb-migrated-physics", "力学"), migratedSectionId("nb-migrated-physics", " 力学 "));
  assert.notEqual(migratedSectionId("nb-migrated-physics", "力学"), migratedSectionId("nb-migrated-math", "力学"));
  assert.notEqual(migratedSectionId("nb-migrated-math", "函数"), migratedSectionId("nb-migrated-math", "函数一"));
  assert.match(migratedSectionId("nb-migrated-math", "函数"), /^nb-migrated-math-section-[0-9a-f]{16}$/);
});
