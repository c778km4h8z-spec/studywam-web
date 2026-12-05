import test from "node:test";
import assert from "node:assert/strict";
import { withNodeAnnotation } from "../src/study/nodeAnnotation.ts";
import { validNodeAnnotation } from "../shared/nodeAnnotation.ts";
import { turnsFromMessages } from "../src/ui/workingLineModel.ts";
import { sessionReview } from "../src/solve/sessionReview.ts";
import { aiStuckPointFromConversation } from "../src/study/stuckPoint.ts";
import { requestMessagesWithAnnotations } from "../src/solve/evaluationMarker.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { canonicalSession, validateConversation } from "../shared/conversationCloud.ts";

const answer = { id: "msg-1-answer", role: "user", displayText: "Subtract two from both sides", apiContent: "Subtract two from both sides", revision: "r1" };
const evaluation = { schemaVersion: 1, source: "ai", targetMessageId: answer.id, targetRevision: "r1", verdict: "stuck", stuckPoint: "Wrong sign" };
const feedback = { id: "msg-2-feedback", role: "assistant", displayText: "Check your sign", apiContent: "Check your sign", evaluation };
const base: Record<string, any>[] = [
  { id: "msg-0-problem", role: "user", displayText: "x + 2 = 5" },
  { id: "msg-0-question", role: "assistant", displayText: "How do you isolate x?" },
  answer, feedback,
];
const now = () => new Date("2026-09-30T00:00:00Z");
const edit = (state: "open" | "got_it" | "stuck", comment = "The sign is correct") => withNodeAnnotation(base, answer.id, { state, comment }, now);

test("student can remove a red node or change its comment while retaining the teacher's original", () => {
  const next = edit("open");
  const turn = turnsFromMessages(next, "solve")[1];
  assert.equal(turn.state, "open"); assert.equal(turn.aiState, "stuck");
  assert.equal(next[3], feedback); assert.deepEqual(next[3].evaluation, evaluation);
  assert.equal(sessionReview(next).stuckAnswers, 0);
  assert.equal(aiStuckPointFromConversation(next), null);
  assert.equal(withNodeAnnotation(next, answer.id, null)[2].nodeAnnotation, undefined);
  assert.equal(turnsFromMessages(withNodeAnnotation(next, answer.id, null), "solve")[1].state, "stuck");
  const corrected = edit("stuck", "Check the final arithmetic instead");
  assert.equal(turnsFromMessages(corrected, "solve")[1].nodeAnnotation?.comment, "Check the final arithmetic instead");
  assert.equal(aiStuckPointFromConversation(corrected)?.source, "student");
  assert.equal(aiStuckPointFromConversation(corrected)?.text, "Check the final arithmetic instead");
});

test("a student-marked got-it node does not count as AI-supported mastery or a P6 claim", () => {
  const next = edit("got_it");
  assert.equal(turnsFromMessages(next, "solve")[1].state, "got_it");
  const review = sessionReview(next);
  assert.equal(review.steps[0].corrected, true); assert.equal(review.supportedAnswers, 0); assert.equal(Object.hasOwn(review, "selfClaimedAnswers"), false);
  assert.ok(!("selfClaim" in next[2])); assert.ok(!("status" in next[2]));
});

test("annotation edits reject missing, duplicate, assistant and unevaluated targets; stale revisions are ignored", () => {
  assert.equal(withNodeAnnotation(base, "missing", { state: "open", comment: "" }), base);
  assert.equal(withNodeAnnotation(base, feedback.id, { state: "open", comment: "" }), base);
  const duplicate = [...base, answer];
  assert.equal(withNodeAnnotation(duplicate, answer.id, { state: "open", comment: "" }), duplicate);
  const pending = base.slice(0, -1);
  assert.equal(withNodeAnnotation(pending, answer.id, { state: "open", comment: "" }), pending);
  const changed = edit("open"); changed[2] = { ...changed[2], revision: "r2" };
  assert.equal(validNodeAnnotation(changed[2].nodeAnnotation, changed[2]), null);
  assert.equal(turnsFromMessages(changed, "solve")[1].nodeAnnotation, undefined);
});

test("local history, cloud canonical validation and restoration retain student correction and original evidence", async () => {
  const record = canonicalSession({ id: "annotation-history", ownerId: "owner", subject: "math", messages: buildHistoryMessageRecords(edit("open")) });
  validateConversation({ schemaVersion: 1, imageMode: "text", assets: [], session: record });
  const restored = await restoreHistoryMessages(record, { getImage: async () => null, readImage: async () => assert.fail("no images") });
  assert.deepEqual(restored[2].nodeAnnotation, edit("open")[2].nodeAnnotation);
  assert.deepEqual(restored[3].evaluation, evaluation);
  assert.equal(turnsFromMessages(restored, "solve")[1].state, "open");
  for (const bad of [{ source: "ai" }, { targetMessageId: "msg-9-other" }, { state: "mastered" }, { status: "mastered" }, { targetRevision: "r2" }]) {
    const tampered = structuredClone(record); tampered.messages[2].nodeAnnotation = { ...tampered.messages[2].nodeAnnotation, ...bad };
    assert.throws(() => validateConversation({ schemaVersion: 1, imageMode: "text", assets: [], session: tampered }), /invalid_node_annotation/);
  }
});

test("later prompts carry student correction without repeating the withdrawn node verdict", () => {
  const request = requestMessagesWithAnnotations(edit("open"));
  assert.doesNotMatch(String(request[3].content), /<node-evaluation>/);
  assert.match(String(request[3].content), /student corrected.*removed \/ undecided/);
  assert.match(String(request[3].content), /The sign is correct/);
  assert.match(String(request[3].content), /not verified mastery/);
  assert.match(String(requestMessagesWithAnnotations(base)[3].content), /<node-evaluation>/);
});
