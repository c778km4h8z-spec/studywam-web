import test from "node:test";
import assert from "node:assert/strict";
import { mergeCloudStudyRecords, toCloudRecord, buildLocalCloudRecords, createCloudTombstone } from "../src/cloudStudySync.ts";
import { buildNotebookMigration } from "../src/notebooks/notebookMigration.ts";
import { MIGRATED_NOTEBOOK_TIMESTAMP } from "../src/notebooks/notebookModel.ts";
import { mergeNotebookVersions } from "../shared/notebooks.ts";
import { mergeCloudStudyRecords as legacyMerge, toCloudRecord as legacyRecord } from "./fixtures/pre-notebooks-cloud-merge.ts";
import { NOW } from "./notebook-test-support.ts";

const early = "2026-09-01T00:00:00.000Z";
const later = "2026-09-18T00:00:00.000Z";
export const migrate = (chapter: string, now = NOW) => buildNotebookMigration({
  entries: [{ id: chapter, subject: "physics", chapter, updatedAt: early }], flashcards: [], now,
});

test("书本云记录白名单往返，未知封面保留，不上传图片或额外字段", () => {
  const book = { ...migrate("力学").notebooks[0], cover: "future-cover", image: "data:image/png;base64,secret",
    subject: "physics", extra: "not-allowed" };
  const cloud = toCloudRecord("notebook", book)!;
  assert.deepEqual(Object.keys(cloud.payload).sort(), ["cover", "createdAt", "id", "name", "sections", "sortOrder", "updatedAt"]);
  const roundtrip = mergeCloudStudyRecords({}, [cloud]).notebooks[0];
  assert.equal(roundtrip.cover, "future-cover");
  assert.equal(roundtrip.id, book.id);
  assert.deepEqual(buildLocalCloudRecords({ notebooks: [roundtrip] })[0].payload, cloud.payload);
  assert.equal(toCloudRecord("notebook", { ...book, sections: [{}] }), null);
});

test("两台设备不同章节的未修改迁移书本取并集，交换顺序及重复合并均收敛", () => {
  const a = migrate("力学");
  const b = migrate("电学", later);
  const fromA = toCloudRecord("notebook", a.notebooks[0])!;
  const fromB = toCloudRecord("notebook", b.notebooks[0])!;
  const ab = mergeCloudStudyRecords(a, [fromB]).notebooks;
  const ba = mergeCloudStudyRecords(b, [fromA]).notebooks;
  assert.deepEqual(ab, ba);
  assert.deepEqual(ab[0].sections.map((s) => [s.name, s.sortOrder]), [["力学", 0], ["电学", 1]]);
  assert.equal(ab[0].createdAt, MIGRATED_NOTEBOOK_TIMESTAMP);
  assert.equal(ab[0].updatedAt, MIGRATED_NOTEBOOK_TIMESTAMP);
  assert.deepEqual(mergeCloudStudyRecords({ notebooks: ab }, [fromA, fromB]).notebooks, ab);
});

test("任一迁移书本已被用户修改即用整条较新版本，不恢复被删章节；普通书本亦然", () => {
  const a = migrate("力学").notebooks[0];
  const b = { ...a, sections: [], name: "已整理", updatedAt: later };
  assert.deepEqual(mergeNotebookVersions(a, b), b);
  assert.deepEqual(mergeNotebookVersions(b, a), b);
  const normal = { ...a, id: "nb-user" };
  assert.deepEqual(mergeNotebookVersions(normal, { ...normal, sections: [], createdAt: later, updatedAt: later }).sections, []);
});

for (const [recordType, collection] of [["mistake", "entries"], ["flashcard", "flashcards"]] as const) {
  test(`${recordType} 较新远端无 notebookId 时保留本机归属和明确无章节，内容与 SM-2 仍取新值`, () => {
    for (const sectionId of [null, "section-a"]) {
      const local = { id: "same", notebookId: "nb-local", sectionId, updatedAt: early, interval: 2 };
      const record = toCloudRecord(recordType, { id: "same", updatedAt: later, interval: 8 })!;
      const result = mergeCloudStudyRecords({ [collection]: [local] }, [record])[collection][0];
      assert.equal(result.notebookId, "nb-local");
      assert.equal(result.sectionId, sectionId);
      assert.equal(result.interval, 8);
      assert.equal(result.updatedAt, later);
      const absent = mergeCloudStudyRecords({ [collection]: [{ ...local, sectionId: undefined }] }, [record])[collection][0];
      assert.equal(absent.sectionId, undefined);
    }
  });

  test(`${recordType} 旧设备新内容按已有迁移书本推算，不改时间，章节 null 不推算，无书本待整理`, () => {
    const book = migrate("力学").notebooks[0];
    const records = [
      { id: "unknown", subject: "物理", chapter: "力学", updatedAt: early },
      { id: "no-section", subject: "physics", chapter: "力学", sectionId: null, updatedAt: early },
      { id: "no-book", subject: "chemistry", chapter: "实验", updatedAt: early },
    ].map((item) => toCloudRecord(recordType, item)!);
    // Book record deliberately follows contents, as with pull pagination.
    const result = mergeCloudStudyRecords({}, [...records, toCloudRecord("notebook", book)!])[collection];
    assert.equal(result[0].notebookId, book.id);
    assert.equal(result[0].sectionId, book.sections[0].id);
    assert.equal(result[1].sectionId, null);
    assert.equal(Object.hasOwn(result[2], "notebookId"), false);
    for (const item of result) assert.equal(item.updatedAt, early);
  });

  test(`${recordType} 远端明确归属按整条时间戳生效，字段不存在与 null 原样往返`, () => {
    const local = { id: "same", notebookId: "nb-old", sectionId: "old-section", updatedAt: early };
    for (const placement of [{ notebookId: "nb-new" }, { notebookId: "nb-new", sectionId: null }, { notebookId: "" }]) {
      const cloud = toCloudRecord(recordType, { id: "same", updatedAt: later, ...placement })!;
      const result = mergeCloudStudyRecords({ [collection]: [local] }, [cloud])[collection][0];
      assert.equal(result.notebookId, placement.notebookId);
      assert.equal(Object.hasOwn(result, "sectionId"), Object.hasOwn(placement, "sectionId"));
      assert.equal(result.sectionId, placement.sectionId);
      assert.equal(mergeCloudStudyRecords({ [collection]: [result] }, [toCloudRecord(recordType, local)!])[collection][0], result);
    }
  });

  test(`真实旧客户端合并忽略书本记录，${recordType} 的未知归属字段经过读写不丢失`, () => {
    const book = migrate("力学").notebooks[0];
    const cloud = toCloudRecord(recordType, { id: "same", notebookId: book.id, sectionId: null, updatedAt: later })!;
    const old = legacyMerge({}, [toCloudRecord("notebook", book)!, cloud]);
    assert.equal(Object.hasOwn(old, "notebooks"), false);
    assert.equal(old[collection].length, 1);
    const pushed = legacyRecord(recordType, { ...old[collection][0], interval: 8 })!;
    assert.equal(pushed.payload.notebookId, book.id);
    assert.equal(pushed.payload.sectionId, null);
  });
}

test("书本删除墓碑只删除书本实体，不删除内容；旧墓碑不覆盖较新书本", () => {
  const initial = migrate("力学");
  const tombstone = createCloudTombstone({ recordType: "notebook", localId: initial.notebooks[0].id, updatedAt: later })!;
  const merged = mergeCloudStudyRecords(initial, [tombstone]);
  assert.deepEqual(merged.notebooks, []);
  assert.deepEqual(merged.entries, initial.entries);
  assert.equal(merged.changes.notebooksDeleted.length, 1);
  const edited = { ...initial.notebooks[0], name: "力学总复习", updatedAt: later };
  assert.equal(mergeCloudStudyRecords({ ...initial, notebooks: [edited] }, [{ ...tombstone, updatedAt: early }]).notebooks.length, 1);
});

test("迁移只新增未知归属字段，保留显式无章节和已知书本", () => {
  const result = buildNotebookMigration({ entries: [
    { id: "none", chapter: "力学", sectionId: null },
    { id: "known", notebookId: "existing", chapter: "力学" },
  ], flashcards: [], now: NOW });
  assert.equal(result.entries[0].sectionId, null);
  assert.equal(result.entries[1].notebookId, "existing");
  assert.equal(Object.hasOwn(result.entries[1], "sectionId"), false);
});
