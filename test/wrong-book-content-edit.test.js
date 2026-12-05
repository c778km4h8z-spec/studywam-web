import test from "node:test";
import assert from "node:assert/strict";
import { prepareWrongBookContentEdit } from "../src/wrongBook/wrongBookContentEdit.ts";

const entry = { problem: "旧题目", imageIds: ["image-a", "image-b"] };

test("所有账号都能修改错题文字", () => {
  const result = prepareWrongBookContentEdit({
    entry,
    problem: "  新题目  ",
    retainedImageIds: [],
    newImageIds: ["image-c"],
    canEditImages: false,
  });
  assert.equal(result.problem, "新题目");
  assert.deepEqual(result.imageIds, ["image-a", "image-b"]);
  assert.equal(result.imageChanged, false);
});

test("有图片权限的账号可以新增和删除错题图片", () => {
  const result = prepareWrongBookContentEdit({
    entry,
    problem: "新题目",
    retainedImageIds: ["image-b"],
    newImageIds: ["image-c"],
    canEditImages: true,
  });
  assert.deepEqual(result.imageIds, ["image-b", "image-c"]);
  assert.deepEqual(result.removedImageIds, ["image-a"]);
  assert.equal(result.imageChanged, true);
});

test("错题文字不能为空，图片也不能绕过四张上限", () => {
  assert.throws(() => prepareWrongBookContentEdit({ entry, problem: " ", canEditImages: false }));
  assert.throws(() => prepareWrongBookContentEdit({
    entry,
    problem: "题目",
    retainedImageIds: ["image-a", "image-b"],
    newImageIds: ["image-c", "image-d", "image-e"],
    canEditImages: true,
  }));
});
