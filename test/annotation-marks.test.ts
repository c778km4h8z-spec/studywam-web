import test from "node:test";
import assert from "node:assert/strict";
import { caretOffset, markEffect, parseMarkedReply, splitMarkedReply, validateMarks, MAX_MARKS } from "../shared/annotationMarks.ts";

const STUDENT = "因为 Cu 的电子比较多。Zn²⁺ 是 3d¹⁰，全满了，所以没有颜色。Cu²⁺ 是 3d⁹，d 轨道有空位，电子可以在 d 轨道之间跃迁，吸收红光，所以看到蓝色。";
const FENCE = JSON.stringify({ marks: [
  { id: 1, kind: "cross", verdict: "wrong", main: true, quote: "Cu 的电子比较多" },
  { id: 2, kind: "circle", verdict: "right", quote: "有空位" },
  { id: 3, kind: "caret", verdict: "missing", quote: "电子可以在", at: "end", insert: "被水分子分开的" },
  { id: 4, kind: "underline", verdict: "right", quote: "吸收红光，所以看到蓝色" },
] });
const REPLY = "```study-marks\n" + FENCE + "\n```\n[[mark:1]] 开头这句是这次最要紧的。\n\n[[mark:2]] “有空位”就是关键。\n\n[[mark:3]] 这里漏了一步。\n\n[[mark:4]] 说得对。\n\n把开头那句改一改？";

test("批改协议：完整回复解析出四处批改与五段正文，颜色由对错推出", () => {
  const parsed = parseMarkedReply(REPLY, STUDENT);
  assert.equal(parsed.malformed, false);
  assert.deepEqual(parsed.rejected, []);
  assert.deepEqual(parsed.marks.map(m => [m.id, m.kind, m.tone, m.main]), [[1, "cross", "zhu", true], [2, "circle", "pen", false], [3, "caret", "zhu", false], [4, "underline", "pen", false]]);
  assert.deepEqual(parsed.paragraphs.map(p => p.ref), [1, 2, 3, 4, null]);
  assert.equal(parsed.paragraphs[0].text, "开头这句是这次最要紧的。");
  const caret = parsed.marks[2];
  assert.equal(STUDENT.slice(caret.start, caret.end), "电子可以在");
  assert.equal(caretOffset(caret), caret.end);
  assert.equal(caret.insert, "被水分子分开的");
});

test("批改协议：流式中代码块没闭合时不显示任何正文，也不显示半截 JSON", () => {
  const partial = REPLY.slice(0, REPLY.indexOf("\n```\n") - 10);
  const split = splitMarkedReply(partial);
  assert.equal(split.fenceClosed, false);
  assert.deepEqual(split.paragraphs, []);
  const parsed = parseMarkedReply(partial, STUDENT);
  assert.deepEqual(parsed.marks, []);
  assert.equal(parsed.malformed, false);
});

test("批改协议：没有代码块的普通回复原样分段", () => {
  const split = splitMarkedReply("第一段。\n\n第二段。");
  assert.equal(split.fence, null);
  assert.deepEqual(split.paragraphs, [{ ref: null, text: "第一段。" }, { ref: null, text: "第二段。" }]);
});

test("批改协议：JSON 坏了这一轮不批改，正文照常", () => {
  const parsed = parseMarkedReply("```study-marks\n{oops\n```\n[[mark:1]] 你好。", STUDENT);
  assert.equal(parsed.malformed, true);
  assert.deepEqual(parsed.marks, []);
  assert.deepEqual(parsed.paragraphs, [{ ref: 1, text: "你好。" }]);
});

test("批改协议：逐条校验，坏的丢弃并记原因", () => {
  const raw = { marks: [
    { id: 1, kind: "tick", verdict: "wrong", quote: "全满了" },
    { id: 2, kind: "cross", verdict: "wrong", quote: "不在原文里" },
    { id: 3, kind: "caret", verdict: "missing", quote: "全满了" },
    { id: 4, kind: "cross", verdict: "wrong", main: true, quote: "全满了" },
    { id: 5, kind: "underline", verdict: "right", main: true, quote: "所以没有颜色" },
    { id: 4, kind: "tick", verdict: "right", quote: "3d⁹" },
    { id: 6, kind: "spiral", verdict: "right", quote: "3d⁹" },
    { id: 7, kind: "cross", verdict: "wrong", quote: "d 轨道" },
  ] };
  const result = validateMarks(raw, STUDENT);
  assert.deepEqual(result.marks.map(m => m.id), [4]);
  assert.deepEqual(result.rejected.map(r => r.reason), ["kind_verdict_mismatch", "quote_not_found", "bad_insert", "extra_main", "duplicate_id", "bad_kind", "quote_not_found"]);
});

test("批改协议：一轮最多四处", () => {
  const quotes = ["因为", "全满了", "所以没有颜色", "3d⁹", "电子可以在"];
  const result = validateMarks({ marks: quotes.map((quote, i) => ({ id: i + 1, kind: "underline", verdict: "right", quote })) }, STUDENT);
  assert.equal(result.marks.length, MAX_MARKS);
  assert.deepEqual(result.rejected, [{ index: 4, reason: "too_many" }]);
});

test("批改协议：正文没讲到的批改不画，引用不存在的编号去掉编号保留文字", () => {
  const reply = "```study-marks\n" + FENCE + "\n```\n[[mark:1]] 一。\n\n[[mark:8]] 八。";
  const parsed = parseMarkedReply(reply, STUDENT);
  assert.deepEqual(parsed.marks.map(m => m.id), [1]);
  assert.deepEqual(parsed.paragraphs, [{ ref: 1, text: "一。" }, { ref: null, text: "八。" }]);
});

test("批改协议：学习记录——错 / 漏进卡点，对算进步，连带错不重复记", () => {
  assert.equal(markEffect({ verdict: "wrong" }), "stuck");
  assert.equal(markEffect({ verdict: "missing" }), "stuck");
  assert.equal(markEffect({ verdict: "right" }), "progress");
  assert.equal(markEffect({ verdict: "wrong", chained: true }), "none");
});

import { learnerActionText, parseLearnerAction, resolutionFits } from "../shared/annotationMarks.ts";

test("D1-4 学生回应：[[fix:N]] / [[dispute:N]] 只认开头；结论与回应要对得上", () => {
  assert.deepEqual(parseLearnerAction("[[fix:1]] d 轨道没填满才有颜色"), { kind: "fix", id: 1, body: "d 轨道没填满才有颜色" });
  assert.deepEqual(parseLearnerAction("  [[dispute:2]]"), { kind: "dispute", id: 2, body: "" });
  assert.equal(parseLearnerAction("我想说 [[fix:1]] 这个"), null);
  assert.equal(parseLearnerAction("[[fix:a]] x"), null);
  assert.equal(learnerActionText("fix", 3, "  改好了 "), "[[fix:3]] 改好了");
  assert.equal(resolutionFits("fix", "fixed"), true);
  assert.equal(resolutionFits("fix", "retracted"), false);
  assert.equal(resolutionFits("dispute", "retracted"), true);
  assert.equal(resolutionFits("dispute", "fixed"), false);
  assert.equal(resolutionFits("dispute", "stands"), true);
});

test("D1-4 老师结论：resolve 校验（去重、坏条目丢掉），可以没有 marks", () => {
  const reply = "```study-marks\n" + JSON.stringify({ resolve: [{ of: 1, result: "fixed" }, { of: 1, result: "stands" }, { of: 2, result: "maybe" }, { of: 0, result: "fixed" }] }) + "\n```\n改对了。";
  const parsed = parseMarkedReply(reply, STUDENT);
  assert.deepEqual(parsed.resolve, [{ of: 1, result: "fixed" }]);
  assert.deepEqual(parsed.marks, []);
  assert.equal(parsed.malformed, false);
  assert.equal(parseMarkedReply(REPLY, STUDENT).resolve, undefined);
});
