import test from "node:test";
import assert from "node:assert/strict";
import { projectAnnotationLearning, annotationLearningMetrics } from "../shared/annotationLearningProjection.ts";
import { annotationAnswerKey, annotationIdentityKey } from "../shared/annotationLearning.ts";
import { sessionReview } from "../src/solve/sessionReview.ts";
import { aiStuckPointFromConversation } from "../src/study/stuckPoint.ts";

const student = { role: "user", id: "msg-2-student", revision: "msg-2-student", displayText: "alpha beta gamma delta" };
const marks = [
  { id: 1, kind: "cross", verdict: "wrong", quote: "alpha" },
  { id: 2, kind: "caret", verdict: "missing", quote: "beta", insert: "and" },
  { id: 3, kind: "tick", verdict: "right", quote: "gamma" },
  { id: 4, kind: "wavy", verdict: "wrong", quote: "delta", chained: true },
];
const fence = (raw: unknown, body = "") => `\`\`\`study-marks\n${JSON.stringify(raw)}\n\`\`\`\n${body}`;
const reply = { role: "assistant", id: "msg-3-reply", displayText: fence({ marks }, marks.map(m => `[[mark:${m.id}]] note-${m.id}`).join("\n\n")) };
const conversation = [student, reply];
function resolution(kind: "fix" | "dispute", id: number, result: string, suffix = "a") {
  return [
    { role: "user", id: `msg-4-action-${suffix}`, displayText: `[[${kind}:${id}]] corrected` },
    { role: "assistant", id: `msg-5-resolution-${suffix}`, displayText: fence({ resolve: [{ of: id, result }] }, "Reviewed.") },
  ];
}
const project = (messages: unknown = conversation) => projectAnnotationLearning(messages, "session-1", "math");

test("wrong / missing / right / chained produce independent facts with stable identity and bounded notes", () => {
  const result = project();
  assert.deepEqual(result.rows.map(r => [r.mark_id, r.effect]), [[1, "stuck"], [2, "stuck"], [3, "progress"]]);
  assert.equal(new Set(result.rows.map(annotationIdentityKey)).size, 3);
  assert.deepEqual(result.rows[0], { session_id: "session-1", student_message_id: student.id, student_revision: student.id,
    reply_message_id: reply.id, mark_id: 1, effect: "stuck", kind: "cross", verdict: "wrong", state: "active", resolution_reply_id: null, subject: "math", quote: "alpha", quote_start: 0, quote_end: 5, note: "note-1" });
  assert.deepEqual(project(), project());
  const long = { ...reply, displayText: fence({ marks: [marks[0]] }, `[[mark:1]] ${"a".repeat(800)}`) };
  assert.equal(project([student, long]).rows[0].note.length, 240);
});

test("fixed resolves only its stuck mark and counts one correction; retraction removes only its contribution", () => {
  const result = project([...conversation, ...resolution("fix", 1, "fixed"), ...resolution("dispute", 3, "retracted", "b")]);
  assert.deepEqual(result.rows.map(r => r.state), ["fixed", "active", "retracted"]);
  assert.deepEqual(annotationLearningMetrics(result.rows), { stuckMarks: 1, progressMarks: 0, fixedMarks: 1, retractedMarks: 1 });
  assert.equal(result.rows[0].effect, "stuck");
  assert.equal(result.rows[0].resolution_reply_id, "msg-5-resolution-a");
});

test("terminal states cannot revive or change, stands and unconfirmed actions have no effect", () => {
  for (const result of ["stands", "retracted"]) assert.equal(project([...conversation, ...resolution("fix", 1, result)]).rows[0].state, "active");
  assert.equal(project([...conversation, resolution("fix", 1, "fixed")[0]]).rows[0].state, "active");
  const completed = [...conversation, ...resolution("fix", 1, "fixed")];
  const changed = project([...completed, ...resolution("dispute", 1, "retracted", "b"), ...resolution("fix", 1, "stands", "c")]);
  assert.equal(changed.rows[0].state, "fixed");
  assert.equal(changed.rows[0].resolution_reply_id, "msg-5-resolution-a");
  assert.equal(project([...conversation, ...resolution("dispute", 1, "fixed")]).rows[0].state, "active");
  assert.equal(project([...conversation, ...resolution("fix", 3, "fixed")]).rows[2].state, "active");
});

test("cross-turn number reuse and an intervening ordinary learner message cannot resolve a previous mark", () => {
  const other = { ...student, id: "msg-6-other", revision: "msg-6-other" }, next = { ...reply, id: "msg-7-other-reply" };
  const result = project([...conversation, other, next, ...resolution("fix", 1, "fixed")]);
  assert.equal(result.rows[0].state, "active");
  assert.equal(result.rows[3].state, "fixed");
  assert.equal(project([...conversation, other, { role: "assistant", id: "msg-7-plain", displayText: "Continue" }, ...resolution("fix", 1, "fixed")]).rows[0].state, "active");
});

test("duplicate/missing/legacy identity, stale revision, malformed protocol and interrupted streams never create evidence", () => {
  const cases = [
    [student, { ...reply, id: undefined }], [student, { ...reply, id: "legacy:1" }], [{ ...student, id: undefined }, reply],
    [student, student, reply], [student, reply, reply],
    [{ ...student, revision: "edited" }, reply],
    [{ ...student, revision: "new" }, { ...reply, evaluation: { targetMessageId: student.id, targetRevision: "old" } }],
    [student, { ...reply, displayText: fence({ marks: [marks[0], marks[0]] }, "[[mark:1]] Wrong") }],
    [student, { ...reply, displayText: "```study-marks\n{broken\n```\n[[mark:1]] Wrong" }],
    [student, { ...reply, displayText: "```study-marks\n{}" }],
    [student, { ...reply, displayText: fence({ marks }, "No references") }],
    [student, { ...reply, displayText: fence({ marks: [{ ...marks[0], quote: "absent" }] }, "[[mark:1]] Wrong") }],
    [student, { ...reply, generationStatus: "incomplete" }], [student, { ...reply, streaming: true }], [student, { ...reply, interrupted: true }],
    [student, { ...reply, displayText: fence({ marks: [{ ...marks[0], id: 5 }] }, "[[mark:5]] Wrong") }],
  ];
  for (const messages of cases) assert.equal(project(messages).rows.length, 0, JSON.stringify(messages));
  assert.equal(project([{ ...student, revision: "new" }, { ...reply, evaluation: { targetMessageId: student.id, targetRevision: "new" } }]).rows.length, 3);
  assert.equal(project([{ ...student, text: student.displayText, displayText: undefined }, { ...reply, text: reply.displayText, displayText: undefined }]).rows.length, 3);
});

test("interrupted or mismatched teacher conclusions do not resolve; malformed protocol suppresses legacy evaluation", () => {
  const actions = resolution("fix", 1, "fixed");
  assert.equal(project([...conversation, actions[0], { ...actions[1], generationStatus: "incomplete" }]).rows[0].state, "active");
  assert.equal(project([...conversation, actions[0], { ...actions[1], displayText: fence({ resolve: [{ of: 2, result: "fixed" }] }) }]).rows[0].state, "active");
  assert.equal(project([student, { ...reply, displayText: "```study-marks\n{bad" }]).attemptedAnswers.has(annotationAnswerKey(student.id, student.id)), true);
});

const opener = { role: "user", id: "msg-0-opener", displayText: "Problem" };
const question = { role: "assistant", id: "msg-1-question", displayText: "How?" };
const evaluation = { schemaVersion: 1, source: "ai", targetMessageId: student.id, targetRevision: student.id, verdict: "got_it", stuckPoint: "legacy" };
test("session receipt keeps actual answer count, separate mark metrics and answer-level legacy dedup only when enabled", () => {
  const source = [opener, question, student, { ...reply, evaluation }];
  assert.equal(sessionReview(source, false).supportedAnswers, 1);
  assert.equal(sessionReview(source, false).annotationLearning, undefined);
  const enabled = sessionReview(source, true);
  assert.equal(enabled.answeredTurns, 1);
  assert.equal(enabled.supportedAnswers, 0);
  assert.equal(enabled.annotationLearning?.stuckMarks, 2);
  const noMarks = [opener, question, student, { ...reply, displayText: "Correct", evaluation }];
  assert.equal(sessionReview(noMarks, true).supportedAnswers, 1);
  const bad = [opener, question, student, { ...reply, displayText: "```study-marks\n{bad", evaluation }];
  assert.equal(sessionReview(bad, true).supportedAnswers, 0);
  const another = { ...student, id: "msg-8-another", revision: "msg-8-another" };
  const old = { ...reply, id: "msg-9-old", displayText: "Correct", evaluation: { ...evaluation, targetMessageId: another.id, targetRevision: another.id } };
  assert.equal(sessionReview([...source, another, old], true).supportedAnswers, 1);
});

test("stuck candidate prefers remaining mark, preserves student correction, and never falls back to legacy after retraction/chained/bad protocol", () => {
  const original = [opener, question, student, { ...reply, evaluation: { ...evaluation, verdict: "stuck" } }];
  assert.equal(aiStuckPointFromConversation(original, false)?.text, "legacy");
  assert.equal(aiStuckPointFromConversation(original, true)?.text, "note-1");
  assert.equal(aiStuckPointFromConversation([...original, ...resolution("fix", 1, "fixed")], true)?.text, "note-2");
  const resolved = [...original, ...resolution("fix", 1, "fixed"), ...resolution("dispute", 2, "retracted", "b")];
  assert.equal(aiStuckPointFromConversation(resolved, true), null);
  for (const displayText of [fence({ marks: [{ ...marks[0], chained: true }] }, "[[mark:1]] Wrong"), "```study-marks\n{bad"]) {
    assert.equal(aiStuckPointFromConversation([opener, question, student, { ...reply, displayText, evaluation }], true), null);
  }
});

test("teacher-only learning in teammate conversations accepts real UUID message ids and never a peer's or simulated learner's work", () => {
  const user = { ...student, id: "msg-86d4bde1-6674-41de-9000-000000000001", revision: undefined };
  const teacher = { ...reply, id: "msg-86d4bde1-6674-41de-9000-000000000002", speaker: "teacher" };
  assert.equal(project([user, teacher]).rows.length, 3);
  assert.equal(project([user, { ...teacher, speaker: "mate" }]).rows.length, 0);
  assert.equal(project([{ ...user, authored: false }, teacher]).rows.length, 0);
});

test("malformed/duplicate resolution entries and empty fixes cannot supply a persistent conclusion", () => {
  const actions = resolution("fix", 1, "fixed");
  for (const resolve of [[{ of: 1, result: "fixed" }, { of: 1, result: "retracted" }], [{ of: 1, result: "fixed" }, { of: 0, result: "stands" }]]) {
    assert.equal(project([...conversation, actions[0], { ...actions[1], displayText: fence({ resolve }) }]).rows[0].state, "active");
  }
  assert.equal(project([...conversation, { ...actions[0], displayText: "[[fix:1]]" }, actions[1]]).rows[0].state, "active");
});

test("student-owned stuck notes remain authoritative and all-chained marks never reactivate legacy evaluation", () => {
  const nodeAnnotation = { schemaVersion: 1, source: "student", targetMessageId: student.id, targetRevision: student.revision,
    state: "stuck", comment: "My own note", updatedAt: "2026-11-01T00:00:00Z" };
  const own = [{ ...student, nodeAnnotation }, reply];
  assert.equal(aiStuckPointFromConversation(own, true)?.text, "My own note");
  assert.equal(aiStuckPointFromConversation(own, true)?.source, "student");
  const allChained = [opener, question, student, { ...reply, evaluation, displayText: fence({ marks: [{ ...marks[0], chained: true }] }, "[[mark:1]] Consequence") }];
  assert.equal(sessionReview(allChained, true).supportedAnswers, 0);
  assert.equal(sessionReview(allChained, true).annotationLearning?.stuckMarks, 0);
});


test("resolve plus new marks validates the action text and preserves fixed/retracted on the original answer", () => {
  for (const [kind, result] of [["fix", "fixed"], ["dispute", "retracted"]] as const) {
    const action = { role: "user", id: "msg-30-action", displayText: `[[${kind}:1]] changed alpha` };
    const feedback = { role: "assistant", id: "msg-31-feedback", displayText: fence({
      resolve: [{ of: 1, result }], marks: [{ id: 1, kind: "tick", verdict: "right", quote: "changed alpha" }],
    }, "[[mark:1]] This new work is right") };
    const projected = project([...conversation, action, feedback]);
    assert.equal(projected.rows[0].state, result);
    assert.equal(projected.rows[0].resolution_reply_id, feedback.id);
    assert.equal(projected.rows[1].state, "active");
    assert.equal(projected.rows.length, 3);
    assert.deepEqual(projected.actionReplies.get(feedback.id), { studentMessageId: student.id, studentRevision: student.id });
    assert.deepEqual(projected.actionAnswers.get(action.id), { studentMessageId: student.id, studentRevision: student.id });
  }
});
