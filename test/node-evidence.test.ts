import test from "node:test";
import assert from "node:assert/strict";
import { validNodeEvaluation } from "../src/ui/nodeEvidence.ts";
import { nodeStateFor } from "../src/ui/workingLineModel.ts";

const student = { id: "msg-1700000000000-answer", role: "user" as const, text: "先令 y=0", imageUrls: [] };

test("W04 评价必须指向现存学生消息，合法 got_it 才改变节点", () => {
  const evaluation = validNodeEvaluation({
    schemaVersion: 1, source: "ai", targetMessageId: student.id, verdict: "got_it",
  }, student);
  assert.equal(evaluation?.verdict, "got_it");
  assert.equal(nodeStateFor({ hasStudentMessage: true, student, evaluation }), "got_it");
  assert.equal(validNodeEvaluation({ ...evaluation, targetMessageId: "msg-other" }, student), null);
});

test("W04 缺失、错误版本和整句不知道都安全降级为 open", () => {
  for (const value of [null, {}, { schemaVersion: 2, source: "ai", targetMessageId: student.id, verdict: "got_it" },
    { schemaVersion: 1, source: "ai", targetMessageId: student.id, verdict: "got_it" }]) {
    const target = value && Object.keys(value).length === 4 ? { ...student, text: "不知道" } : student;
    const evaluation = validNodeEvaluation(value, target);
    assert.equal(nodeStateFor({ hasStudentMessage: true, student: target, evaluation }), "open");
  }
  const substantive = validNodeEvaluation({
    schemaVersion: 1, source: "ai", targetMessageId: student.id, verdict: "got_it",
  }, { ...student, text: "我之前不知道，但现在能推导出 y=0" });
  assert.equal(substantive?.verdict, "got_it");
});

test("W04 学生修订答案后，旧 revision 评价失效", () => {
  const evaluation = { schemaVersion: 1, source: "ai", targetMessageId: "msg-1700000000000-answer", verdict: "got_it", targetRevision: "r1" } as const;
  const revised = { ...student, revision: "r2" };
  assert.equal(validNodeEvaluation(evaluation, revised), null);
  assert.equal(nodeStateFor({ hasStudentMessage: true, student: revised, evaluation }), "open");
});

test("W04 legacy 位置 id 不能被当成可评价的学生消息", () => {
  const legacyStudent = { ...student, id: "legacy:session-1:2" };
  assert.equal(validNodeEvaluation({
    schemaVersion: 1,
    source: "ai",
    targetMessageId: legacyStudent.id,
    verdict: "got_it",
  }, legacyStudent), null);
});
