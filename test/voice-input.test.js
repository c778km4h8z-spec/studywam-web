import test from "node:test";
import assert from "node:assert/strict";
import { appendSpeechText, speechErrorMessage } from "../src/voiceInput.ts";

test("语音文字追加到现有输入末尾并保留可读分隔", () => {
  assert.equal(appendSpeechText("", "  先看已知条件  "), "先看已知条件");
  assert.equal(appendSpeechText("题目内容", "我的思路"), "题目内容\n我的思路");
  assert.equal(appendSpeechText("题目内容\n", "我的思路"), "题目内容\n我的思路");
  assert.equal(appendSpeechText("题目内容", ""), "题目内容");
});

test("常见语音识别错误转换成用户提示", () => {
  assert.match(speechErrorMessage("not-allowed"), /麦克风权限/);
  assert.match(speechErrorMessage("no-speech"), /没有听清/);
  assert.match(speechErrorMessage("unknown"), /直接输入文字/);
});
