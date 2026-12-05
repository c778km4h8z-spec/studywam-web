import test from "node:test";
import assert from "node:assert/strict";
import { resolveReviewCardSource, reviewCardSourceFocus } from "../src/review/reviewCardSource.ts";

const question = { id: "msg-100-question", role: "user", displayText: "Original question" };
const prompt = { id: "msg-101-prompt", role: "assistant", displayText: "Which force should you consider?" };
const answer = { id: "msg-102-answer", role: "user", displayText: "The vertical force", revision: "revision-a" };
const feedback = { id: "msg-103-feedback", role: "assistant", displayText: "Consider the slope instead.",
  evaluation: { schemaVersion: 1, source: "ai", verdict: "stuck", targetMessageId: answer.id, targetRevision: "revision-a", stuckPoint: "Force direction" } };
const session = { id: "session-1", historyType: "solve", createdAt: "2026-10-12T00:00:00.000Z", messages: [question, prompt, answer, feedback] };
const entry = { id: "wrong-1", historySessionId: session.id,
  stuckPoint: { text: "Force direction", source: "ai", confirmed: false, evidenceMessageId: answer.id, contentRevision: answer.revision } };

test("old cards with similar text never acquire guessed provenance", () => {
  assert.deepEqual(resolveReviewCardSource({ id: "card-1", front: question.displayText }, [entry], [session]), { status: "unlinked" });
});

test("explicit source material resolves its real stuck message without mutating records", () => {
  const card = Object.freeze({ id: "card-1", sourceEntryId: entry.id });
  const result = resolveReviewCardSource(card, [Object.freeze(entry)], [Object.freeze(session)]);
  assert.equal(result.status, "available");
  assert.equal(result.entry, entry);
  assert.equal(result.session, session);
  assert.equal(result.messageId, answer.id);
  assert.equal(result.targetKind, "stuck");
  assert.deepEqual(reviewCardSourceFocus(result), { id: `turn:${prompt.id}`, role: "user" });
  assert.deepEqual(Object.keys(card), ["id", "sourceEntryId"]);
});

test("deleted explicitly linked conversation stays missing even when another redo exists", () => {
  const other = { ...session, id: "session-2", wrongBookEntryId: entry.id };
  const result = resolveReviewCardSource({ sourceEntryId: entry.id }, [entry], [other]);
  assert.equal(result.status, "missing");
  assert.equal(result.session, undefined);
});

test("deleted source material is missing; an independent explicit conversation can still open", () => {
  assert.equal(resolveReviewCardSource({ sourceEntryId: entry.id }, [], []).status, "missing");
  assert.equal(resolveReviewCardSource({ sourceEntryId: entry.id, historySessionId: session.id }, [], [session]).status, "available");
});

test("summary-only and empty records cannot claim a precise message target", () => {
  for (const candidate of [{ ...session, summaryOnly: true }, { ...session, messages: [] }]) {
    const result = resolveReviewCardSource({ historySessionId: session.id }, [], [candidate]);
    assert.equal(result.status, "summary");
    assert.equal(result.messageId, undefined);
    assert.equal(reviewCardSourceFocus(result), undefined);
  }
});

test("missing, duplicate or revised evidence is disclosed instead of locating another message", () => {
  const variants = [
    { ...session, messages: [question, prompt, feedback] },
    { ...session, messages: [...session.messages, answer] },
    { ...session, messages: [question, prompt, { ...answer, revision: "revision-b" }, feedback] },
  ];
  for (const candidate of variants) {
    const result = resolveReviewCardSource({ sourceEntryId: entry.id }, [entry], [candidate]);
    assert.equal(result.status, "available");
    assert.equal(result.targetMissing, true);
    assert.equal(result.messageId, undefined);
  }
});

test("the saved stopping message is used when no evidence message was saved", () => {
  const candidate = { ...session, lastStoppedMessageId: feedback.id };
  const result = resolveReviewCardSource({ historySessionId: session.id }, [], [candidate]);
  assert.equal(result.messageId, feedback.id);
  assert.equal(result.targetKind, "stopped");
  assert.deepEqual(reviewCardSourceFocus(result), { id: `turn:${feedback.id}`, role: "assistant" });
});

test("a stale stopping message is not silently replaced by another step", () => {
  const result = resolveReviewCardSource({ historySessionId: session.id }, [], [{ ...session, lastStoppedMessageId: "gone" }]);
  assert.equal(result.targetMissing, true);
  assert.equal(result.messageId, undefined);
});

test("fallback stuck selection follows valid message evidence rather than arbitrary labels", () => {
  const result = resolveReviewCardSource({ historySessionId: session.id }, [], [session]);
  assert.equal(result.messageId, answer.id);
  assert.equal(result.targetKind, "stuck");
  const invalid = { ...session, messages: [question, prompt, answer, { ...feedback, evaluation: { ...feedback.evaluation, targetRevision: "stale" } }] };
  assert.equal(resolveReviewCardSource({ historySessionId: session.id }, [], [invalid]).messageId, undefined);
});

test("the latest actual unfinished reply is a system interruption rather than a stuck answer", () => {
  const interrupted = { id: "msg-104-incomplete", role: "assistant", displayText: "Unfinished feedback", generationStatus: "incomplete" };
  const result = resolveReviewCardSource({ historySessionId: session.id }, [], [{ ...session, messages: [...session.messages, interrupted] }]);
  assert.equal(result.messageId, interrupted.id);
  assert.equal(result.targetKind, "break");
});

test("selfClaim and cleared AI suggestions never manufacture stuck evidence", () => {
  const plain = { ...session, messages: [question, prompt, { ...answer, selfClaim: { claimed: true } }] };
  const cleared = { ...entry, stuckPoint: { ...entry.stuckPoint, cleared: true } };
  const result = resolveReviewCardSource({ sourceEntryId: entry.id }, [cleared], [plain]);
  assert.equal(result.messageId, undefined);
  assert.equal(result.targetMissing, undefined);
});

test("an explicit message link takes precedence and duplicate conversation identities are rejected", () => {
  const result = resolveReviewCardSource({ sourceEntryId: entry.id, sourceMessageId: prompt.id }, [entry], [session]);
  assert.equal(result.messageId, prompt.id);
  assert.equal(result.targetKind, "source");
  assert.equal(resolveReviewCardSource({ historySessionId: session.id }, [], [session, session]).status, "missing");
});

test("entry-linked fallback only selects conversations explicitly linked to that entry", () => {
  const unlinkedEntry = { id: entry.id };
  const earlier = { ...session, id: "earlier", wrongBookEntryId: entry.id, updatedAt: "2026-10-10T00:00:00.000Z" };
  const later = { ...session, id: "later", contextTarget: { kind: "wrong", id: entry.id }, updatedAt: "2026-10-13T00:00:00.000Z" };
  const unrelated = { ...session, id: "newest", title: question.displayText, updatedAt: "2026-10-14T00:00:00.000Z" };
  const result = resolveReviewCardSource({ sourceEntryId: entry.id }, [unlinkedEntry], [unrelated, earlier, later]);
  assert.equal(result.session, later);
  assert.equal(resolveReviewCardSource({ sourceEntryId: entry.id }, [unlinkedEntry], [unrelated]).status, "unlinked");
});

test("a student-side incomplete flag cannot be called a system reply interruption", () => {
  const candidate = { ...session, messages: [question, prompt, { ...answer, generationStatus: "incomplete" }] };
  const result = resolveReviewCardSource({ historySessionId: session.id }, [], [candidate]);
  assert.equal(result.messageId, undefined);
  assert.equal(result.targetKind, undefined);
});

test("new source metadata never claims a redo created after card generation was the original", () => {
  const after = { ...session, id: "future-redo", createdAt: "2026-10-14T00:00:00.000Z", wrongBookEntryId: entry.id };
  const timestamp = "2026-10-13T00:00:00.000Z";
  assert.equal(resolveReviewCardSource({ sourceEntryId: entry.id, sourceCreatedAt: timestamp }, [{ id: entry.id }], [after]).status, "unlinked");
  assert.equal(resolveReviewCardSource({ sourceEntryId: entry.id, sourceCreatedAt: timestamp }, [{ ...entry, historySessionId: after.id }], [after]).status, "unlinked");
});

test("captured original conversation and revision stay fixed after the entry points to a new redo", () => {
  const card = { sourceEntryId: entry.id, sourceCreatedAt: "2026-10-13T00:00:00.000Z", sourceContextCaptured: true,
    historySessionId: session.id, sourceMessageId: answer.id, sourceMessageRevision: answer.revision };
  const other = { ...session, id: "new-redo", createdAt: "2026-10-14T00:00:00.000Z" };
  const result = resolveReviewCardSource(card, [{ ...entry, historySessionId: other.id }], [other, session]);
  assert.equal(result.session, session);
  assert.equal(result.messageId, answer.id);
  const changed = { ...session, messages: [question, prompt, { ...answer, revision: "changed" }, feedback] };
  assert.equal(resolveReviewCardSource(card, [entry], [changed]).targetMissing, true);
});

test("missing generation-time context never falls forward to a newly saved live stopping point", () => {
  const captured = { sourceEntryId: entry.id, sourceContextCaptured: true };
  assert.equal(resolveReviewCardSource(captured, [entry], [session]).status, "unlinked");
  const noExact = resolveReviewCardSource({ sourceEntryId: entry.id, sourceCreatedAt: "2026-10-13T00:00:00.000Z" }, [entry], [session]);
  assert.equal(noExact.status, "available");
  assert.equal(noExact.messageId, undefined);
});
