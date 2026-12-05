import test from "node:test";
import assert from "node:assert/strict";
import { isImageQuestionLabel, storedProblemText } from "../src/study/questionLabel.ts";
import { wrongBookTitleFor } from "../src/wrongBook/wrongBookTitle.ts";

test("选题说明「第 N 题（以原图为准）」不当作题目文字", () => {
  for (const label of ["第 1 题（以原图为准）", "第1题(以原图为准)", "第 12(a) 题（以原图为准）", "Question 3 (see the original image)"]) {
    assert.equal(isImageQuestionLabel(label), true, label);
    assert.equal(storedProblemText(label), "");
  }
  for (const text of ["第 1 题：求 x 的值", "求二次函数顶点（以原图为准）的坐标", "Question 3: find x"]) {
    assert.equal(storedProblemText(text), text);
  }
  assert.notEqual(wrongBookTitleFor({ problem: "第 1 题（以原图为准）" }), "第 1 题（以原图为准）");
});
