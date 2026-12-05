import assert from "node:assert/strict";
import test from "node:test";
import {
  formatExplainFeedbackForHistory,
  parseExplainFeedback,
} from "../src/explain/feedback.ts";

test("parseExplainFeedback reads the four structured feedback sections", () => {
  const result = parseExplainFeedback(JSON.stringify({
    verdict: "前两步正确，受力方向漏了一项。",
    correct: ["列出了重力", "写出了平衡条件"],
    missed: ["没有分析支持力方向"],
    next: "重新画受力图。",
    score: { earned: 2, total: 4 },
  }));

  assert.equal(result.structured, true);
  assert.equal(result.verdict, "前两步正确，受力方向漏了一项。");
  assert.deepEqual(result.correct, ["列出了重力", "写出了平衡条件"]);
  assert.deepEqual(result.missed, ["没有分析支持力方向"]);
  assert.equal(result.next, "重新画受力图。");
  assert.deepEqual(result.score, { earned: 2, total: 4 });
});

test("parseExplainFeedback accepts fenced JSON and falls back safely for plain text", () => {
  const fenced = parseExplainFeedback('```json\n{"verdict":"方向正确","correct":[],"missed":[],"next":"继续","score":[3,4]}\n```');
  assert.equal(fenced.structured, true);
  assert.deepEqual(fenced.score, { earned: 3, total: 4 });

  const fallback = parseExplainFeedback("这次反馈没有按 JSON 返回，但仍应完整显示。");
  assert.equal(fallback.structured, false);
  assert.equal(fallback.verdict, "这次反馈没有按 JSON 返回，但仍应完整显示。");
  assert.deepEqual(fallback.correct, []);
  assert.deepEqual(fallback.missed, []);
});

test("formatExplainFeedbackForHistory turns JSON into readable history text", () => {
  const text = formatExplainFeedbackForHistory(JSON.stringify({
    verdict: "整体正确。",
    correct: ["定义准确"],
    missed: ["单位未说明"],
    next: "补上单位。",
    score: { earned: 3, total: 4 },
  }));

  assert.match(text, /结论：整体正确。/);
  assert.match(text, /得分：3\/4/);
  assert.match(text, /讲对的地方：\n· 定义准确/);
  assert.match(text, /漏掉的关键点：\n· 单位未说明/);
  assert.match(text, /下一步：补上单位。/);
});
