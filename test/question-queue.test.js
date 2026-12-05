import test from "node:test";
import assert from "node:assert/strict";
import {
  batchIssueId,
  createTextQuestionQueue,
  modelImagesForQuestion,
  parseQuestionExtraction,
  sourceImagesForQuestion,
} from "../src/solve/questionQueue.ts";

test("图片多题元数据会解析成可复用的逐题队列", () => {
  const result = parseQuestionExtraction(`
<题目列表>{"questions":[{"imageIndexes":[1],"number":1,"transcript":"第一题与作答","hasFigure":false},{"imageIndexes":[1,2],"number":2,"transcript":"第二题与作答","hasFigure":true}]}</题目列表>
`, 2);

  assert.equal(result.parseFailed, false);
  assert.equal(result.questions.length, 2);
  assert.deepEqual(result.questions[1].imageIndexes, [1, 2]);
  assert.equal(result.questions[1].hasFigure, true);
});

test("单题结构清单可直接进入自动选择，且不需要教学提示", () => {
  assert.equal(parseQuestionExtraction("<题目列表>{坏 JSON}</题目列表>", 1).parseFailed, true);
  const oneQuestion = parseQuestionExtraction(
    '<题目列表>{"questions":[{"imageIndexes":[1],"number":1,"transcript":"只有一题","hasFigure":false}]}</题目列表>',
    1
  );
  assert.equal(oneQuestion.parseFailed, false);
  assert.equal(oneQuestion.questions.length, 1);
  assert.equal(oneQuestion.questions[0].firstPrompt, undefined);

  const incompleteList = parseQuestionExtraction(
    '<题目列表>{"questions":[{"imageIndexes":[1],"number":1,"transcript":"第一题","hasFigure":false},{"imageIndexes":[1],"number":2,"transcript":"","hasFigure":false}]}</题目列表>',
    1
  );
  assert.equal(incompleteList.parseFailed, true);
});

test("纯文字拆题得到稳定且互不冲突的队列标识", () => {
  const queue = createTextQuestionQueue([
    { label: "1", stem: "第一道题的完整文字" },
    { label: "2", stem: "第二道题的完整文字" },
  ]);
  assert.deepEqual(queue.map((question) => question.id), ["text:1:0", "text:2:1"]);
});

test("不同图片里的同题号使用不同的完成标识", () => {
  assert.notEqual(
    batchIssueId({ imageIndex: 1, number: 3 }),
    batchIssueId({ imageIndex: 2, number: 3 })
  );
});

test("无图形题只保留界面图片，不把图片继续发给模型", () => {
  const images = [{ dataUrl: "page-1" }, { dataUrl: "page-2" }];
  const textQuestion = { imageIndexes: [1], hasFigure: false };
  const figureQuestion = { imageIndexes: [2], hasFigure: true };

  assert.deepEqual(sourceImagesForQuestion(textQuestion, images), [images[0]]);
  assert.deepEqual(modelImagesForQuestion(textQuestion, images), []);
  assert.deepEqual(modelImagesForQuestion(figureQuestion, images), [images[1]]);
});
