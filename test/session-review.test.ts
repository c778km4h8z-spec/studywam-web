import test from "node:test";
import assert from "node:assert/strict";
import { sessionReview, activeDurationLabel } from "../src/solve/sessionReview.ts";

const answer = { id: "msg-1700000000000-answer", role: "user", displayText: "令 y=0 后解方程", revision: "r1" };
const evaluation = { schemaVersion: 1, source: "ai", targetMessageId: answer.id, targetRevision: "r1", verdict: "got_it" };
const opener = { id: "msg-1700000000000-opener", role: "user", displayText: "求交点" };
const question = { role: "assistant", displayText: "交点处的 y 是多少？" };

test("S5 只数实际回答，从回答之后的评价取证，提交题目不算一轮", () => {
  assert.equal(sessionReview([opener, question]).answeredTurns, 0);
  const result = sessionReview([opener, question, answer, { role: "assistant", displayText: "对。", evaluation }]);
  assert.equal(result.answeredTurns, 1);
  assert.equal(result.supportedAnswers, 1);
  assert.equal(result.steps[0].state, "got_it");
  assert.equal(sessionReview([opener, { ...question, evaluation }, answer]).supportedAnswers, 0);
});

test("S5 错位、重复身份、旧版本、空回答和损坏的新评价不能制造理解数", () => {
  const feedback = { role: "assistant", displayText: "反馈", evaluation };
  for (const messages of [
    [opener, question, answer, { ...feedback, evaluation: { ...evaluation, targetMessageId: "missing" } }],
    [opener, question, { ...answer, revision: "r2" }, feedback],
    [opener, question, { ...answer, displayText: "不知道" }, feedback],
    [opener, question, answer, question, answer, feedback],
    [opener, question, answer, feedback, { ...feedback, evaluation: { ...evaluation, schemaVersion: 99 } }],
  ]) assert.equal(sessionReview(messages).supportedAnswers, 0);
});

test("S5 卡点使用可靠最新建议；无观测时长不显示假零", () => {
  const result = sessionReview([opener, question, answer, { role: "assistant", displayText: "再想一想", evaluation: { ...evaluation, verdict: "stuck", stuckPoint: "解方程时漏掉负根" } }]);
  assert.equal(result.stuckAnswers, 1);
  assert.equal(result.stuckPoint?.text, "解方程时漏掉负根");
  for (const value of [undefined, null, 0, -1, NaN, Infinity, "60000"]) assert.equal(activeDurationLabel(value), null);
  assert.equal(activeDurationLabel(59_000), "不到 1 分钟");
  assert.equal(activeDurationLabel(424_000), "7 分钟");
});
