import test from "node:test";
import assert from "node:assert/strict";
import { emptyClassroom, teammateInput, teammateMessagesWithinBudget, TEAMMATE_LIMITS } from "../shared/teammates.ts";
import { parseStudyTurnRequest } from "../shared/studyTurn.ts";

test("escaped long reference text fits the admission budget while preserving question and grounded quote", () => {
  const text = '\u0001"\\'.repeat(10_000);
  const lesson = Array.from({ length: 30 }, (_, n) => ({ id: `lesson-${n}`, role: "assistant", text }));
  const room = emptyClassroom();
  room.messages = Array.from({ length: 24 }, (_, n) => ({ id: `msg-${n}`, role: "assistant" as const, speaker: "mate-0000a001" as const, at: new Date().toISOString(), text }));
  const quote = { messageId: "lesson-29", text: text.slice(0, 120) };
  const question = "What did I miss? ".repeat(100);
  const input = teammateInput(text, lesson, room, question, quote), payload = JSON.parse(input);
  assert.ok(input.length <= TEAMMATE_LIMITS.context);
  assert.equal(payload.question, question); assert.deepEqual(payload.quote, quote);
  assert.ok(payload.omittedLessonMessages > 0 || payload.omittedDiscussionMessages > 0, "The oldest go first once the budget is reached");
  assert.equal(payload.referenceTextTruncated, true);
  assert.ok(payload.lesson.length >= 2); assert.ok(payload.discussion.length >= 2);
  assert.equal(payload.lesson.at(-1).role, "assistant");
});
test("long questions are rejected before any context clipping can silently alter learner intent", () => {
  assert.throws(() => teammateInput("problem", [], emptyClassroom(), "x".repeat(2001)), /context_large/);
});
test("server counts total text across turns and image blocks before admitting a teammate", () => {
  const text = "x".repeat(250_001);
  const messages = [{ role: "user", content: text }, { role: "assistant", content: [{ type: "text", text }] }];
  assert.equal(teammateMessagesWithinBudget(messages), false);
  const request = { subject: "math", mode: "chat", messages, teammate: { version: 1, id: "mate-0000a001" } };
  const entry = { subjects: ["math"], modes: ["chat"], phases: ["default"] };
  assert.deepEqual(parseStudyTurnRequest(request, entry), { ok: false, status: 400, reason: "teammate_context_too_large", copyKey: "badRequest" });
  const { teammate: _teammate, ...ordinary } = request;
  assert.equal(parseStudyTurnRequest(ordinary, entry).ok, true);
  assert.equal(parseStudyTurnRequest({ ...request, messages: [{ role: "user", content: "x".repeat(22000) }] }, entry).ok, true);
});

test("parent deletion redacts teammate receipts and reuses the cancellation outbox without touching other owners", async () => {
  const { indexedDB } = await import("fake-indexeddb");
  Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
  const { saveHistorySession, deleteHistorySession } = await import("../src/localStudyStorage.ts");
  const { beginContribution } = await import("../src/teammates/classroomRuntime.ts");
  const { prepareReplyRecovery, getReplyRecovery, storeReplyResponse } = await import("../src/ai/replyRecoveryStorage.ts");
  const { retryStudyReplyCancellations } = await import("../src/ai/studyApi.ts");
  const fixture = async (ownerId: string) => {
    const identity = { ownerId, sessionId: "session-parent-erasure" };
    await saveHistorySession({ ownerId, id: identity.sessionId, problem: "Problem", messages: [{ id: "msg-u", role: "user", displayText: "Problem" }] }, { prune: false });
    const room = await beginContribution(identity, null, "mate-0000a001", "Private words", "Problem", []), p = room.pending!;
    const receipt = await prepareReplyRecovery({ ...identity, kind: "teammate", studentMessageId: p.userMessageId, replyMessageId: p.replyMessageId, snapshot: { private: "Words" } }, p.generationKey, "chat", { messages: [{ role: "user", content: p.input }] });
    return { identity, p, receipt };
  };
  const own = await fixture("parent-erasure-owner"), other = await fixture("parent-erasure-other");
  await deleteHistorySession(own.identity.ownerId, own.identity.sessionId);
  const originalFetch = globalThis.fetch; const paths: string[] = [];
  globalThis.fetch = async input => { paths.push(String(input)); throw new TypeError("Offline cancellation"); };
  try { await retryStudyReplyCancellations(own.identity.ownerId, "local-test"); }
  finally { globalThis.fetch = originalFetch; }
  const erased = await getReplyRecovery(own.identity.ownerId, own.p.generationKey);
  assert.equal(erased?.redacted, true); assert.equal(erased?.state, "stopped"); assert.notEqual(erased?.cancelAck, true);
  assert.deepEqual(erased?.body, {}); assert.deepEqual(erased?.snapshot, {});
  assert.ok(paths.length); assert.ok(paths.every(path => path.includes("study-reply-cancel")));
  assert.equal((await getReplyRecovery(other.identity.ownerId, other.p.generationKey))?.redacted, undefined);
  await assert.rejects(storeReplyResponse(own.identity.ownerId, own.p.generationKey, { statusCode: 200, body: "Late words" }, own.receipt.jobId), { reason: "study_job_cancelled" });
});
