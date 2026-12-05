import assert from "node:assert/strict";
import test from "node:test";
import {
  annotationNoticeFor,
  normalizeExplainRevisions,
  validateAnnotationCandidates,
} from "../src/explain/annotationModel.ts";
import { parseExplainFeedback } from "../src/explain/feedback.ts";

const messageId = "msg-1700000000000-answer";

test("supplement retry cause survives only an incomplete nonempty supplement and unknown legacy metadata is ignored", () => {
  const revision = { schemaVersion: 1, id: "retry-revision", explanationMessageId: messageId, text: "I wrote x+1.", feedback: "Earlier feedback",
    annotations: [], createdAt: "2026-10-09T00:00:00Z", supplement: "Compare at zero", status: "incomplete", retryCause: "invalid_supplement" };
  assert.equal(normalizeExplainRevisions(JSON.parse(JSON.stringify([revision])))[0].retryCause, "invalid_supplement");
  for (const changed of [{ ...revision, retryCause: "unknown" }, { ...revision, retryCause: true }, { ...revision, status: undefined },
    { ...revision, supplement: "" }, { ...revision, retryCause: undefined }]) {
    const normalized = normalizeExplainRevisions([changed]);
    assert.equal(normalized.length, 1);
    assert.equal(normalized[0].retryCause, undefined);
  }
});

test("重复原句按 UTF-16 range 消歧，严格 quote 不会误划", () => {
  const source = "先写 x，再写 x。最后检查 $x^2$。";
  const first = source.indexOf("x");
  const second = source.indexOf("x", first + 1);
  const result = validateAnnotationCandidates([
    { quote: "x", start: first, end: first + 1, comment: "第一次出现需要定义。", kind: "question" },
    { quote: "x", start: second, end: second + 1, comment: "第二次代入正确。", kind: "strength" },
    { quote: "x", start: second, end: second + 1, comment: "第二次代入正确。", kind: "strength" },
    { quote: "x", start: second + 1, end: second + 2, comment: "范围不对。" },
  ], {
    sourceText: source,
    sessionId: "explain-session-1",
    explanationMessageId: messageId,
    revisionId: "revision-1",
  });

  assert.equal(result.candidateCount, 4);
  assert.equal(result.annotations.length, 2);
  assert.equal(result.rejectedCount, 2);
  assert.equal(result.annotations[0].quote, source.slice(result.annotations[0].start, result.annotations[0].end));
  assert.notEqual(result.annotations[0].annotationId, result.annotations[1].annotationId);
  assert.match(annotationNoticeFor(result), /2 条批注无法定位/);
});

test("emoji、中文标点、换行和 LaTeX 的偏移按 JS UTF-16 原文检查", () => {
  const source = "我先看😀：\n令 $x_1=2$，所以 x₁=2。";
  const quote = "$x_1=2$";
  const start = source.indexOf(quote);
  const result = validateAnnotationCandidates([{ quote, start, end: start + quote.length, comment: "公式本身写得清楚。", kind: "strength" }], {
    sourceText: source,
    sessionId: "explain-session-2",
    explanationMessageId: messageId,
    revisionId: "revision-2",
  });
  assert.equal(result.annotations.length, 1);
  assert.equal(result.annotations[0].start, start);
  assert.equal(result.annotations[0].end, start + quote.length);
  assert.equal(result.rejectedCount, 0);
});

test("反馈 JSON 的 annotations 先作为不可信候选读取，普通反馈字段不受影响", () => {
  const parsed = parseExplainFeedback(JSON.stringify({
    verdict: "先检查定义。",
    correct: ["变量说明清楚"],
    missed: ["没有核对单位"],
    next: "补上单位。",
    score: { earned: 3, total: 4 },
    annotations: [{ quote: "变量", start: 0, end: 2, comment: "不错。" }],
  }));
  assert.equal(parsed.verdict, "先检查定义。");
  assert.deepEqual(parsed.annotationCandidates, [{ quote: "变量", start: 0, end: 2, comment: "不错。" }]);
});

test("修订历史只接受完整本地版本，旧批注不漂移到新原文", () => {
  const revisions = normalizeExplainRevisions([{
    schemaVersion: 1,
    id: "revision-1",
    explanationMessageId: messageId,
    text: "先列式。",
    feedback: "补单位。",
    createdAt: "2026-09-14T00:00:00.000Z",
    annotations: [{
      schemaVersion: 1,
      annotationId: "annotation-1",
      sessionId: "session-1",
      explanationMessageId: messageId,
      revisionId: "revision-1",
      quote: "列式",
      start: 1,
      end: 3,
      comment: "这里需要解释。",
      source: "ai",
    }],
  }, {
    schemaVersion: 1,
    id: "revision-2",
    explanationMessageId: "legacy:not-stable",
    text: "改成先定义。",
    feedback: "方向更清楚。",
    createdAt: "2026-09-14T00:01:00.000Z",
    annotations: [],
  }]);
  assert.equal(revisions.length, 1);
  assert.equal(revisions[0].text, "先列式。");
  assert.equal(revisions[0].annotations[0].quote, "列式");
});


test("模型范围数错但引文唯一时按引文重新定位；引文重复时仍只认严格范围", () => {
  const source = "这是开口向上的二次函数，对称轴是 x=a。要在 [1,3] 上单调递增，所以对称轴要在 3 的右边，所以 a≥3。";
  const quote = "所以对称轴要在 3 的右边";
  const actual = source.indexOf(quote);
  const result = validateAnnotationCandidates([
    // 2026-09-24 付费测评里模型实际给出的范围：差了 6 位。
    { quote, start: 30, end: 41, comment: "条件放反了。", kind: "correction" },
    { quote: "所以", start: 0, end: 2, comment: "重复出现的词不能猜位置。" },
    { quote: "原文里没有这句", start: 0, end: 7, comment: "找不到。" },
  ], { sourceText: source, sessionId: "explain-session-3", explanationMessageId: messageId, revisionId: "revision-3" });
  assert.equal(result.annotations.length, 1);
  assert.equal(result.annotations[0].start, actual);
  assert.equal(result.annotations[0].end, actual + quote.length);
  assert.equal(source.slice(result.annotations[0].start, result.annotations[0].end), quote);
  assert.equal(result.rejectedCount, 2);
});
