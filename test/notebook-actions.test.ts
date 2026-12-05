import test from "node:test";
import assert from "node:assert/strict";
import { addNotebookSection, createNotebook, removeNotebookSection, renameNotebookSection, reorderNotebookSections } from "../src/notebooks/notebookModel.ts";
import { clearNotebookSection, commonPracticeSubject, moveNotebookContent, notebookDeletionPlan, reorderNotebooks } from "../src/notebooks/useNotebooks.ts";
import { NOW } from "./notebook-test-support.ts";

test("书本章节可增删改和排序，删除章节把错题与卡片明确移到无章节", () => {
  const book = addNotebookSection(addNotebookSection(createNotebook("物理", [], { now: NOW, uuid: "book" }), "力学", { now: NOW, uuid: "forces" }), "电学", { now: NOW, uuid: "electric" });
  const renamed = renameNotebookSection(book, "ns-forces", "运动", NOW);
  const reordered = reorderNotebookSections(renamed, ["ns-electric", "ns-forces"], NOW);
  const removed = removeNotebookSection(reordered, "ns-forces", NOW);
  assert.deepEqual(removed.sections.map((section) => section.name), ["电学"]);
  const contents = clearNotebookSection([
    { id: "e1", notebookId: book.id, sectionId: "ns-forces", updatedAt: "old" },
    { id: "e2", notebookId: book.id, sectionId: null, updatedAt: "old" },
  ], book.id, "ns-forces", NOW);
  assert.equal(contents[0].sectionId, null);
  assert.equal(contents[0].updatedAt, NOW);
  assert.equal(contents[1].updatedAt, "old");
});

test("移动内容同时更新书本、章节和 updatedAt，明确无章节写 null", () => {
  const moved = moveNotebookContent([
    { id: "e1", notebookId: "old", sectionId: "old-section", updatedAt: "old" },
    { id: "e2", notebookId: "old", updatedAt: "old" },
  ], ["e1"], "new", null, NOW);
  assert.deepEqual(moved[0], { id: "e1", notebookId: "new", sectionId: null, updatedAt: NOW });
  assert.deepEqual(moved[1], { id: "e2", notebookId: "old", updatedAt: "old" });
});

test("多选出题只接受共同学科，缺省学科仍按数学处理", () => {
  assert.equal(commonPracticeSubject([{ id: "1", subject: "physics" }, { id: "2", subject: "physics" }]), "physics");
  assert.equal(commonPracticeSubject([{ id: "1" }, { id: "2", subject: "math" }]), "math");
  assert.equal(commonPracticeSubject([{ id: "1", subject: "physics" }, { id: "2", subject: "math" }]), null);
  assert.equal(commonPracticeSubject([]), null);
});

test("删除空书本走直接路径，有内容书本列出需要移动或完整删除的内容", () => {
  assert.deepEqual(notebookDeletionPlan("book", [], []), { kind: "empty" });
  assert.deepEqual(notebookDeletionPlan("book", [
    { id: "e1", notebookId: "book" }, { id: "other", notebookId: "else" },
  ], [{ id: "c1", notebookId: "book" }]), { kind: "content", entryIds: ["e1"], cardIds: ["c1"] });
});

test("书架排序只交换相邻书本并重排 sortOrder", () => {
  const books = ["a", "b", "c"].map((id, index) => ({ ...createNotebook(id, [], { uuid: id, now: NOW }), sortOrder: index }));
  const moved = reorderNotebooks(books, "nb-b", -1, NOW);
  assert.deepEqual(moved.sort((a, b) => a.sortOrder - b.sortOrder).map((book) => book.id), ["nb-b", "nb-a", "nb-c"]);
  assert.deepEqual(reorderNotebooks(books, "nb-a", -1).map((book) => book.id), books.map((book) => book.id));
});
