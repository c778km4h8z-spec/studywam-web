import test from "node:test";
import assert from "node:assert/strict";
import { evaluationMarkerFor, requestContentFor } from "../src/solve/evaluationMarker.ts";
import { parseSolveReply } from "../shared/solveReply.ts";
import { visibleStudyAnswer } from "../shared/studyAnswerText.ts";

const stuck = { schemaVersion: 1, source: "ai", targetMessageId: "msg-1", verdict: "stuck", stuckPoint: "负号没有一起平方", slipKind: "careless" };

test("发给模型的历史回复开头放回当时的节点标记，不带页面绑定的 targetMessageId", () => {
  const content = requestContentFor({ role: "assistant", apiContent: "再算一次 $(-3)^2$？", evaluation: stuck }) as string;
  assert.ok(content.startsWith("<node-evaluation>"));
  assert.ok(content.endsWith("\n再算一次 $(-3)^2$？"));
  assert.doesNotMatch(content, /targetMessageId|msg-1/);
  // 放回的标记仍能被同一套解析与显示过滤识别，不会漏到界面上。
  assert.equal(parseSolveReply(content, "msg-2").evaluation?.slipKind, "careless");
  assert.equal(visibleStudyAnswer(content), "再算一次 $(-3)^2$？");
});

test("没有有效判定、学生消息和图片内容都原样发送", () => {
  assert.equal(requestContentFor({ role: "assistant", apiContent: "先看条件。" }), "先看条件。");
  assert.equal(requestContentFor({ role: "assistant", apiContent: "先看条件。", evaluation: { verdict: "open" } }), "先看条件。");
  assert.equal(requestContentFor({ role: "user", apiContent: "不会", evaluation: stuck }), "不会");
  const blocks = [{ type: "text", text: "图" }];
  assert.equal(requestContentFor({ role: "assistant", apiContent: blocks, evaluation: stuck }), blocks);
  assert.equal(evaluationMarkerFor({ verdict: "got_it", stuckPoint: "不该带" }), '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"got_it"}</node-evaluation>');
});
