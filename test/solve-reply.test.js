import test from "node:test";
import assert from "node:assert/strict";
import {
  CORRECT_ANSWER_CLARIFICATION_TEXT,
  parseSolveReply,
} from "../shared/solveReply.ts";

test("正确作答标记转换为固定追问，不把内部标记显示给用户", () => {
  assert.deepEqual(parseSolveReply("<已正确待确认/>"), {
    text: CORRECT_ANSWER_CLARIFICATION_TEXT,
    replyKind: "correct_answer_clarification",
  });
});

test("普通做题回复保持原文", () => {
  assert.deepEqual(parseSolveReply("先找出题目给出的已知量。"), {
    text: "先找出题目给出的已知量。",
    replyKind: "guidance",
  });
});

test("可选节点评价标记被解析并从可见正文移除", () => {
  const parsed = parseSolveReply("继续推导。<node-evaluation>{\"schemaVersion\":1,\"source\":\"ai\",\"targetMessageId\":\"msg-answer\",\"verdict\":\"stuck\"}</node-evaluation>", "msg-answer");
  assert.equal(parsed.text, "继续推导。");
  assert.deepEqual(parsed.evaluation, {
    schemaVersion: 1, source: "ai", targetMessageId: "msg-answer", verdict: "stuck",
  });
});

test("没有请求绑定目标时，模型自带的目标也不能进入证据", () => {
  const parsed = parseSolveReply(
    '<node-evaluation>{"schemaVersion":1,"source":"ai","targetMessageId":"msg-old","verdict":"stuck"}</node-evaluation>',
  );
  assert.equal(parsed.evaluation, undefined);
  assert.equal(parsed.text, "");
});

test("节点标记可以由客户端绑定本次学生消息，并携带可选卡点", () => {
  const parsed = parseSolveReply(
    "先看代入后的等式。<node-evaluation>{\"schemaVersion\":1,\"source\":\"ai\",\"verdict\":\"stuck\",\"stuckPoint\":\"代入 y=0 后不知道下一步\"}</node-evaluation>",
    "msg-123-current",
  );
  assert.equal(parsed.text, "先看代入后的等式。");
  assert.deepEqual(parsed.evaluation, {
    schemaVersion: 1,
    source: "ai",
    targetMessageId: "msg-123-current",
    verdict: "stuck",
    stuckPoint: "代入 y=0 后不知道下一步",
  });
});

test("节点标记的显式目标与本次请求不一致时不进入证据", () => {
  const parsed = parseSolveReply(
    '<node-evaluation>{"schemaVersion":1,"source":"ai","targetMessageId":"msg-old","verdict":"stuck","stuckPoint":"旧卡点"}</node-evaluation>',
    "msg-123-current",
  );
  assert.equal(parsed.evaluation, undefined);
  assert.equal(parsed.text, "");
});

test("got_it 不保存 stuckPoint，坏标记仍保留正常正文", () => {
  const gotIt = parseSolveReply(
    '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"got_it","stuckPoint":"不应保存"}</node-evaluation>',
    "msg-123-current",
  );
  assert.deepEqual(gotIt.evaluation, {
    schemaVersion: 1,
    source: "ai",
    targetMessageId: "msg-123-current",
    verdict: "got_it",
  });

  const malformed = parseSolveReply("继续想想。<node-evaluation>{not-json}</node-evaluation>");
  assert.equal(malformed.text, "继续想想。");
  assert.equal(malformed.evaluation, undefined);
});

test("节点评价不能越权指向另一条历史学生消息", () => {
  const value = '<node-evaluation>{"schemaVersion":1,"source":"ai","targetMessageId":"msg-old","verdict":"got_it"}</node-evaluation>';
  assert.equal(parseSolveReply(value, "msg-current").evaluation, undefined);
  assert.equal(parseSolveReply(value, "msg-old").evaluation?.targetMessageId, "msg-old");
});
