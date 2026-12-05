import test from "node:test";
import assert from "node:assert/strict";
import { encodeSseEvent } from "../shared/sse.ts";
import { homeworkCheckFrom, type HomeworkCheckEvent } from "../shared/teacherTools.ts";
import { homeworkIssueId, storedHomeworkCheckFrom } from "../shared/storedHomeworkCheck.ts";
import { canonicalSession, stableJson, validateConversation } from "../shared/conversationCloud.ts";
import { parseBatchCheckResult } from "../shared/batchCheck.ts";
import { readStudyApiStream } from "../src/ai/studyApi.ts";
import { batchIssueId } from "../src/solve/questionQueue.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import {
  homeworkCheckOf,
  homeworkForReply,
  homeworkIssueTurn,
  homeworkListOf,
  homeworkOutcomeFromJob,
  homeworkSourceImages,
  pendingHomeworkJobs,
  settleHomeworkCheck,
  storedHomeworkCheck,
  withCurrentHomeworkChecks,
  withHomeworkCheckOnMessage,
  withHomeworkFeedback,
  withHomeworkIssueSeen,
  withoutHomeworkCheck,
} from "../src/teacherTools/homeworkOnMessage.ts";

// The teacher's homework check on the reply it belongs to (docs/HOME_TEACHER_PLAN.md H5): attach, read back, pending to done / failed,
// questions gone through, the cloud whitelist, history save / restore, and what a tap on a flagged question sends. Pure logic and
// stream reading only: no model, no database, no network.

const JOB = "7d2f6b0e-5d3c-4c7e-9a41-2b8e1d0a9c11";
const OTHER_JOB = "8e3a7c1f-6e4d-4d8f-8b52-3c9f2e1b0d22";
const PHOTO_A = "aGVsbG8tYQ==";
const PHOTO_B = "aGVsbG8tYg==";

/** A whole result: a sure flagged question on photo 1 (words are enough), an uncertain one on photo 2 with a figure. */
const WHOLE = {
  rawText: "", issues: [
    { imageIndex: 1, number: 3, status: "problem", confidence: "certain", errorType: "calculation", transcript: "3. 2x+3=7, x=3", hasFigure: false },
    { imageIndex: 2, number: 5, status: "problem", confidence: "image_affected", errorType: "concept", transcript: "5. triangle ABC, find the angle", hasFigure: true },
  ],
  unreadable: [], allClear: false, hasRemainder: false, parseFailureCode: null, parseFailed: false, complete: true, imageCount: 2,
};
const ISSUE_3 = "batch:1:3";
const ISSUE_5 = "batch:2:5";

const done = (result: unknown = WHOLE, jobId = JOB): HomeworkCheckEvent => homeworkCheckFrom({ status: "done", jobId, result })!;
const caption = (image: number | null, number: string, transcript: string, source: string) => `[${image ?? "-"}|${number}|${transcript}|${source}]`;

const learner = (extra: Record<string, unknown> = {}) => ({
  id: "u1", role: "user", displayText: "Please check my homework", imageDataUrls: ["data:image/jpeg;base64,A", "data:image/jpeg;base64,B"],
  apiContent: [
    { type: "image", source: { type: "base64", media_type: "image/jpeg", data: PHOTO_A } },
    { type: "image", source: { type: "base64", media_type: "image/jpeg", data: PHOTO_B } },
    { type: "text", text: "Please check my homework" },
  ], ...extra,
});
const reply = (extra: Record<string, unknown> = {}): Record<string, any> => ({ id: "a1", role: "assistant", displayText: "Two questions look off.", ...extra });
const conversation = (check?: unknown): Array<Record<string, any>> => [learner(), reply(check === undefined ? {} : { homeworkCheck: check })];

// ---------------------------------------------------------------------------
// attach and read back

test("a homeworkCheck event is attached to the reply by id and nothing else changes", () => {
  const messages: Array<Record<string, any>> = [learner(), reply(), { id: "a0", role: "assistant", displayText: "earlier" }];
  const running = withHomeworkCheckOnMessage(messages, "a1", { status: "running" });
  assert.deepEqual(running[1], { ...messages[1], homeworkCheck: { status: "running" } });
  assert.equal(running[0], messages[0]);
  assert.equal(running[2], messages[2]);
  assert.equal(messages[1].homeworkCheck, undefined, "the input list is not changed");

  const finished = withHomeworkCheckOnMessage(running, "a1", done());
  assert.equal(homeworkCheckOf(finished[1])?.status, "done");
  assert.equal(homeworkListOf(finished[1])?.result.issues.length, 2);

  for (const bad of [null, "done", { status: "nope" }, { status: "pending" }, { status: "pending", jobId: "not-a-job" }, { status: "done", jobId: JOB }]) {
    assert.deepEqual(withHomeworkCheckOnMessage(messages, "a1", bad), messages, JSON.stringify(bad));
  }
  assert.deepEqual(withHomeworkCheckOnMessage(messages, "nope", { status: "running" }), messages);
  assert.deepEqual(withHomeworkCheckOnMessage(messages, "u1", { status: "running" }), messages, "only a reply holds a check");
  assert.deepEqual(withHomeworkCheckOnMessage(messages, "", { status: "running" }), messages);
});

test("a finished list is never replaced by a later live event, and running never replaces a result", () => {
  const withList = withHomeworkCheckOnMessage(conversation(), "a1", done());
  assert.deepEqual(withHomeworkCheckOnMessage(withList, "a1", { status: "failed" })[1], withList[1]);
  assert.deepEqual(withHomeworkCheckOnMessage(withList, "a1", { status: "running" })[1], withList[1]);
  const pending = withHomeworkCheckOnMessage(conversation(), "a1", { status: "pending", jobId: JOB });
  assert.deepEqual(withHomeworkCheckOnMessage(pending, "a1", { status: "running" })[1], pending[1]);
  assert.equal(homeworkCheckOf(withHomeworkCheckOnMessage(pending, "a1", { status: "failed" })[1])?.status, "failed");
});

test("what is saved with a finished reply: pending, the whole list and failed; a running line that nothing followed is not saved", () => {
  assert.deepEqual(homeworkForReply({ status: "running" }), {});
  assert.deepEqual(homeworkForReply(null), {});
  assert.deepEqual(homeworkForReply(undefined), {});
  assert.deepEqual(homeworkForReply({ status: "pending", jobId: JOB }), { homeworkCheck: { status: "pending", jobId: JOB } });
  assert.deepEqual(homeworkForReply({ status: "failed" }), { homeworkCheck: { status: "failed" } });
  const saved = homeworkForReply(done());
  assert.equal(saved.homeworkCheck?.status, "done");
  assert.equal(saved.homeworkCheck && "seen" in saved.homeworkCheck, false);
  assert.deepEqual(homeworkForReply({ status: "done", jobId: JOB, result: { ...WHOLE, parseFailed: true } }), {}, "a list that did not parse is never kept");
});

test("a stored value reads back in one canonical form, and a half list or a running line is not one", () => {
  const stored = storedHomeworkCheck({ status: "done", jobId: JOB, result: WHOLE, seen: [ISSUE_5, ISSUE_5, "batch:9:9", 4, ISSUE_3], extra: 1, feedbackGiven: true })!;
  assert.equal(stored.status, "done");
  assert.deepEqual(stored.status === "done" && stored.seen, [ISSUE_5, ISSUE_3], "once each, only ids that are in the list, in the order they were seen");
  assert.equal(stored.status === "done" && stored.feedbackGiven, true);
  assert.equal("extra" in stored, false);
  // Reading a canonical value again changes nothing: this is what the cloud whitelist relies on.
  assert.equal(stableJson(storedHomeworkCheckFrom(stored)), stableJson(stored));
  assert.deepEqual(storedHomeworkCheck({ status: "failed", why: "x" }), { status: "failed" });
  assert.deepEqual(storedHomeworkCheck({ status: "pending", jobId: JOB, seen: [ISSUE_3] }), { status: "pending", jobId: JOB });

  assert.equal(storedHomeworkCheck({ status: "running" }), null);
  assert.equal(storedHomeworkCheck({ status: "pending", jobId: "x" }), null);
  assert.equal(storedHomeworkCheck({ status: "done", jobId: JOB, result: { ...WHOLE, complete: false } }), null, "a list that stops short (partial, nothing unreadable) is a half list");
  assert.equal(storedHomeworkCheck({ status: "done", jobId: JOB, result: { ...WHOLE, parseFailed: true } }), null);
  assert.equal(storedHomeworkCheck({ status: "done", jobId: JOB }), null);
  assert.equal(storedHomeworkCheck("done"), null);
  assert.equal(storedHomeworkCheck([]), null);
  // A list that says which questions could not be read is whole.
  const unreadable = { ...WHOLE, issues: [], complete: false, unreadable: [{ imageIndex: 1, number: 2, status: "unreadable", reason: "blurry", message: "too blurry" }] };
  assert.equal(storedHomeworkCheck({ status: "done", jobId: JOB, result: unreadable })?.status, "done");
});

test("the issue id is the one the batch panel and the old batch flow use", () => {
  for (const issue of WHOLE.issues) assert.equal(homeworkIssueId(issue), batchIssueId(issue));
  assert.equal(homeworkIssueId({ imageIndex: null, number: 4 }), "batch:0:4");
  assert.deepEqual(WHOLE.issues.map(homeworkIssueId), [ISSUE_3, ISSUE_5]);
});

// ---------------------------------------------------------------------------
// pending, done, failed

test("a pending check is finished by its job: the whole list, or failed, and only for the job it holds", () => {
  const messages = withHomeworkCheckOnMessage(conversation(), "a1", { status: "pending", jobId: JOB });
  assert.deepEqual(pendingHomeworkJobs(messages), [{ messageId: "a1", jobId: JOB }]);

  const outcome = homeworkOutcomeFromJob({ status: "succeeded", result: { batchCheck: WHOLE } }, JOB, 2);
  assert.equal(outcome?.status, "done");
  const settled = settleHomeworkCheck(messages, "a1", JOB, outcome);
  assert.equal(homeworkCheckOf(settled[1])?.status, "done");
  assert.deepEqual(pendingHomeworkJobs(settled), []);
  assert.deepEqual(homeworkListOf(settled[1])?.result.issues.map(homeworkIssueId), [ISSUE_3, ISSUE_5]);

  // Another job's answer, a repeated answer, or a reply that holds no pending check change nothing.
  assert.deepEqual(settleHomeworkCheck(messages, "a1", OTHER_JOB, outcome), messages);
  assert.deepEqual(settleHomeworkCheck(settled, "a1", JOB, { status: "failed" }), settled);
  assert.deepEqual(settleHomeworkCheck(conversation(), "a1", JOB, outcome), conversation());
  assert.deepEqual(settleHomeworkCheck(messages, "a1", JOB, null), messages);
  assert.deepEqual(settleHomeworkCheck(messages, "a1", JOB, { status: "running" }), messages);
  assert.deepEqual(settleHomeworkCheck(messages, "a1", JOB, { status: "pending", jobId: JOB }), messages);

  const failed = settleHomeworkCheck(messages, "a1", JOB, homeworkOutcomeFromJob({ status: "failed" }, JOB, 2));
  assert.equal(homeworkCheckOf(failed[1])?.status, "failed");
  assert.equal(homeworkListOf(failed[1]), null, "a failed check has no list");
});

test("a job that is still going says nothing yet; a job that finished without a whole list is a failure, never a part of the list", () => {
  assert.equal(homeworkOutcomeFromJob({ status: "queued" }, JOB, 2), null);
  assert.equal(homeworkOutcomeFromJob({ status: "running" }, JOB, 2), null);
  assert.equal(homeworkOutcomeFromJob({ status: "needs_reconcile" }, JOB, 2), null, "waiting to be settled: it stays pending");
  assert.equal(homeworkOutcomeFromJob(null, JOB, 2), null);
  assert.deepEqual(homeworkOutcomeFromJob({ status: "failed" }, JOB, 2), { status: "failed" });
  for (const result of [
    null, {}, { batchCheck: null }, { batchCheck: "text" },
    { batchCheck: { ...WHOLE, parseFailed: true } },
    { batchCheck: { ...WHOLE, complete: false } },
  ]) {
    assert.deepEqual(homeworkOutcomeFromJob({ status: "succeeded", result }, JOB, 2), { status: "failed" }, JSON.stringify(result));
  }
  // The photo count of the learner message is used when the stored list does not carry one.
  const noCount: Record<string, unknown> = { ...WHOLE };
  delete noCount.imageCount;
  const counted = homeworkOutcomeFromJob({ status: "succeeded", result: { batchCheck: noCount } }, JOB, 2);
  assert.equal(counted?.status === "done" && counted.result.imageCount, 2);
});

test("a check taken off a reply leaves the rest of the message as it was", () => {
  const messages = withHomeworkCheckOnMessage(conversation(), "a1", { status: "pending", jobId: JOB });
  const cleared = withoutHomeworkCheck(messages, "a1");
  assert.equal("homeworkCheck" in cleared[1], false);
  assert.equal(cleared[1].displayText, "Two questions look off.");
  assert.equal(cleared[0], messages[0]);
});

// ---------------------------------------------------------------------------
// questions gone through

test("a flagged question is marked as gone through once, only on a whole list, and only when it is in the list", () => {
  const messages = withHomeworkCheckOnMessage(conversation(), "a1", done());
  const first = withHomeworkIssueSeen(messages, { messageId: "a1", issueId: ISSUE_5 });
  assert.deepEqual(homeworkListOf(first[1])?.seen, [ISSUE_5]);
  const second = withHomeworkIssueSeen(first, { messageId: "a1", issueId: ISSUE_3 });
  assert.deepEqual(homeworkListOf(second[1])?.seen, [ISSUE_5, ISSUE_3]);
  assert.equal(withHomeworkIssueSeen(second, { messageId: "a1", issueId: ISSUE_3 })[1], second[1], "marking it again changes nothing");
  assert.equal(withHomeworkIssueSeen(messages, { messageId: "a1", issueId: "batch:9:9" })[1], messages[1]);
  assert.equal(withHomeworkIssueSeen(messages, { messageId: "nope", issueId: ISSUE_3 })[1], messages[1]);
  assert.deepEqual(withHomeworkIssueSeen(messages, null), messages);
  const pending = withHomeworkCheckOnMessage(conversation(), "a1", { status: "pending", jobId: JOB });
  assert.equal(withHomeworkIssueSeen(pending, { messageId: "a1", issueId: ISSUE_3 })[1], pending[1], "there is no list to mark yet");
  assert.equal(messages[1].homeworkCheck && "seen" in (messages[1].homeworkCheck as object), false, "the input is not changed");
});

test("\"these were all right\" is recorded once, on a whole list", () => {
  const messages = withHomeworkCheckOnMessage(conversation(), "a1", done());
  const given = withHomeworkFeedback(messages, "a1");
  assert.equal(homeworkListOf(given[1])?.feedbackGiven, true);
  assert.equal(withHomeworkFeedback(given, "a1")[1], given[1]);
  const pending = withHomeworkCheckOnMessage(conversation(), "a1", { status: "pending", jobId: JOB });
  assert.equal(withHomeworkFeedback(pending, "a1")[1], pending[1]);
  const unreadable = { ...WHOLE, issues: [], complete: false, unreadable: [{ imageIndex: 1, number: 2, status: "unreadable", reason: "blurry", message: "x" }] };
  const incomplete = withHomeworkCheckOnMessage(conversation(), "a1", done(unreadable));
  assert.equal(withHomeworkFeedback(incomplete, "a1")[1], incomplete[1], "a list that says some questions could not be read is not \"all right\"");
});

test("a snapshot from the start of a turn takes the further-along check from the conversation as it is now", () => {
  const pending = { status: "pending" as const, jobId: JOB };
  const list = storedHomeworkCheckFrom({ status: "done", jobId: JOB, result: WHOLE })!;
  const marked = storedHomeworkCheckFrom({ status: "done", jobId: JOB, result: WHOLE, seen: [ISSUE_3], feedbackGiven: true })!;
  const markedOther = storedHomeworkCheckFrom({ status: "done", jobId: JOB, result: WHOLE, seen: [ISSUE_5] })!;
  const at = (check: unknown) => [learner(), reply(check === undefined ? {} : { homeworkCheck: check })];

  assert.deepEqual(homeworkCheckOf(withCurrentHomeworkChecks(at(pending), at(list))[1]), list, "pending then done: done");
  assert.deepEqual(homeworkCheckOf(withCurrentHomeworkChecks(at(pending), at({ status: "failed" }))[1]), { status: "failed" });
  assert.deepEqual(homeworkCheckOf(withCurrentHomeworkChecks(at(undefined), at(pending))[1]), pending);
  assert.deepEqual(homeworkCheckOf(withCurrentHomeworkChecks(at(list), at(pending))[1]), list, "never backwards");
  assert.deepEqual(homeworkCheckOf(withCurrentHomeworkChecks(at(list), at({ status: "failed" }))[1]), list);
  const merged = homeworkCheckOf(withCurrentHomeworkChecks(at(markedOther), at(marked))[1]);
  assert.deepEqual(merged?.status === "done" && merged.seen, [ISSUE_5, ISSUE_3], "questions marked in either are kept");
  assert.equal(merged?.status === "done" && merged.feedbackGiven, true);
  // A different job in the conversation is a different check: the snapshot keeps its own.
  assert.deepEqual(homeworkCheckOf(withCurrentHomeworkChecks(at(pending), at({ status: "pending", jobId: OTHER_JOB }))[1]), pending);
  assert.deepEqual(homeworkCheckOf(withCurrentHomeworkChecks(at(list), at(storedHomeworkCheckFrom({ status: "done", jobId: OTHER_JOB, result: WHOLE })))[1]), list);
  // Learner messages and replies the conversation no longer has are left alone.
  const snapshot = [learner(), reply()];
  assert.deepEqual(withCurrentHomeworkChecks(snapshot, [learner({ homeworkCheck: list })]), snapshot);
  assert.deepEqual(withCurrentHomeworkChecks(snapshot, []), snapshot);
});

// ---------------------------------------------------------------------------
// history: save, restore

test("history keeps the check on the reply: pending, the whole list with what was gone through, failed; a running line is dropped", async () => {
  const list = withHomeworkIssueSeen(withHomeworkCheckOnMessage(conversation(), "a1", done()), { messageId: "a1", issueId: ISSUE_3 });
  const records = JSON.parse(JSON.stringify(buildHistoryMessageRecords(list)));
  assert.equal(records[0].homeworkCheck, undefined);
  assert.equal(records[1].homeworkCheck.status, "done");
  assert.deepEqual(records[1].homeworkCheck.seen, [ISSUE_3]);
  // A flagged question goes to the old per-question session only through the same list, so the saved list is the canonical one.
  assert.equal(stableJson(records[1].homeworkCheck), stableJson(homeworkListOf(list[1]) && storedHomeworkCheckFrom(list[1].homeworkCheck)));

  const restored = await restoreHistoryMessages({ id: "s1", messages: records }, { getImage: async () => null, readImage: async () => ({ dataUrl: "", mediaType: "", base64: "" }) });
  assert.equal(restored[0].homeworkCheck, undefined);
  assert.deepEqual(restored[1].homeworkCheck, records[1].homeworkCheck);
  assert.deepEqual(homeworkListOf(restored[1])?.seen, [ISSUE_3], "the questions gone through are still marked after a reload");
  assert.deepEqual(homeworkListOf(restored[1])?.result, WHOLE);

  const pending = buildHistoryMessageRecords(withHomeworkCheckOnMessage(conversation(), "a1", { status: "pending", jobId: JOB }));
  assert.deepEqual(pending[1].homeworkCheck, { status: "pending", jobId: JOB });
  const failed = buildHistoryMessageRecords(withHomeworkCheckOnMessage(conversation(), "a1", { status: "failed" }));
  assert.deepEqual(failed[1].homeworkCheck, { status: "failed" });
  const running = buildHistoryMessageRecords(withHomeworkCheckOnMessage(conversation(), "a1", { status: "running" }));
  assert.equal("homeworkCheck" in running[1], false);

  // Only a reply holds a check, and a list that is not whole is dropped on the way in and on the way out.
  assert.equal("homeworkCheck" in buildHistoryMessageRecords([learner({ homeworkCheck: storedHomeworkCheckFrom({ status: "done", jobId: JOB, result: WHOLE }) })])[0], false);
  assert.equal("homeworkCheck" in buildHistoryMessageRecords([reply({ homeworkCheck: { status: "done", jobId: JOB, result: { ...WHOLE, complete: false } } })])[0], false);
  const back = await restoreHistoryMessages({ id: "s1", messages: [
    { id: "u1", role: "user", displayText: "hi", homeworkCheck: { status: "failed" } },
    { id: "a1", role: "assistant", displayText: "hi", homeworkCheck: { status: "done", jobId: JOB, result: { ...WHOLE, parseFailed: true } } },
  ] }, { getImage: async () => null, readImage: async () => ({ dataUrl: "", mediaType: "", base64: "" }) });
  assert.equal("homeworkCheck" in back[0], false);
  assert.equal("homeworkCheck" in back[1], false);
});

// ---------------------------------------------------------------------------
// the cloud whitelist

function cloudDocument(check: unknown, role: "assistant" | "user" = "assistant") {
  return {
    schemaVersion: 1 as const, imageMode: "text" as const, assets: [],
    session: {
      id: "s1", messages: [
        { id: "u1", role: "user", displayText: "Please check my homework", hadImage: true, imageCount: 2 },
        { id: "a1", role, displayText: "Two questions look off.", hadImage: false, ...(check === undefined ? {} : { homeworkCheck: check }) },
      ],
    },
  };
}

test("the cloud whitelist carries the check on a reply and refuses anything that is not its canonical form", () => {
  const stored = storedHomeworkCheckFrom({ status: "done", jobId: JOB, result: WHOLE, seen: [ISSUE_3] })!;
  assert.deepEqual(canonicalSession(cloudDocument(stored).session).messages[1].homeworkCheck, stored);
  for (const ok of [stored, { status: "pending", jobId: JOB }, { status: "failed" }]) {
    assert.doesNotThrow(() => validateConversation(cloudDocument(ok)), JSON.stringify(ok).slice(0, 60));
  }
  assert.doesNotThrow(() => validateConversation(cloudDocument(undefined)));

  const bad: Array<[string, unknown, "assistant" | "user"]> = [
    ["a running line", { status: "running" }, "assistant"],
    ["a reply-only field on a learner message", stored, "user"],
    ["an unknown key", { ...stored, extra: true }, "assistant"],
    ["a half list", { status: "done", jobId: JOB, result: { ...WHOLE, complete: false } }, "assistant"],
    ["a list that did not parse", { status: "done", jobId: JOB, result: { ...WHOLE, parseFailed: true } }, "assistant"],
    ["a seen id that is not in the list", { ...stored, seen: [ISSUE_3, "batch:9:9"] }, "assistant"],
    ["a seen id twice", { ...stored, seen: [ISSUE_3, ISSUE_3] }, "assistant"],
    ["a pending check with a seen list", { status: "pending", jobId: JOB, seen: [ISSUE_3] }, "assistant"],
    ["a job id that is not one", { status: "pending", jobId: "x" }, "assistant"],
    ["a text", "done", "assistant"],
  ];
  for (const [name, value, role] of bad) {
    assert.throws(() => validateConversation(cloudDocument(value, role)), (error: Error) => ["invalid_homework_check", "unexpected_history_fields"].includes(error.message), name);
  }
});

// ---------------------------------------------------------------------------
// the stream

function wire(...events: string[]) {
  return new Response(events.join(""), { headers: { "Content-Type": "text/event-stream" } });
}

test("the stream reader hands the homeworkCheck events to onHomeworkCheck in order, without touching the answer", async () => {
  const seen: HomeworkCheckEvent[] = [];
  const result = await readStudyApiStream("/api/ask-claude", "token", {
    fetchImpl: async () => wire(
      encodeSseEvent("start", { requestId: "r" }),
      encodeSseEvent("teacherTool", { status: "running", kind: "records" }),
      encodeSseEvent("homeworkCheck", { status: "running" }),
      encodeSseEvent("homeworkCheck", { status: "done", jobId: JOB, result: WHOLE }),
      encodeSseEvent("homeworkCheck", { status: "done", jobId: JOB, result: { ...WHOLE, complete: false } }),
      encodeSseEvent("homeworkCheck", { status: "mystery" }),
      encodeSseEvent("delta", { text: "Two questions look off." }),
      encodeSseEvent("done", { finishReason: "stop" }),
    ),
    onDelta: () => {},
    onHomeworkCheck: event => { seen.push(event); },
  }, { method: "POST" });
  assert.equal(result.text, "Two questions look off.");
  assert.deepEqual(seen.map(event => event.status), ["running", "done"], "a half list or an unknown form never reaches the page");
  assert.deepEqual(seen[1], done());
});

test("a homeworkCheck event before start or after done is ignored, not an error", async () => {
  const seen: string[] = [];
  const result = await readStudyApiStream("/api/ask-claude", "token", {
    fetchImpl: async () => wire(
      encodeSseEvent("homeworkCheck", { status: "running" }),
      encodeSseEvent("start", { requestId: "r" }),
      encodeSseEvent("delta", { text: "ok" }),
      encodeSseEvent("done", { finishReason: "stop" }),
      encodeSseEvent("homeworkCheck", { status: "failed" }),
    ),
    onDelta: () => {},
    onHomeworkCheck: event => { seen.push(event.status); },
  }, { method: "POST" });
  assert.equal(result.text, "ok");
  assert.deepEqual(seen, []);
});

// ---------------------------------------------------------------------------
// a tap on a flagged question

test("the photos a check read are the ones on the learner message before the reply, from the message or from a restored one", async () => {
  const messages = withHomeworkCheckOnMessage(conversation(), "a1", done());
  const photos = homeworkSourceImages(messages, "a1");
  assert.deepEqual(photos.map(photo => photo.base64), [PHOTO_A, PHOTO_B]);
  assert.deepEqual(photos.map(photo => photo.dataUrl), ["data:image/jpeg;base64,A", "data:image/jpeg;base64,B"]);
  assert.deepEqual(homeworkSourceImages([learner({ imageDataUrls: [] }), reply()], "a1").map(photo => photo.dataUrl), [`data:image/jpeg;base64,${PHOTO_A}`, `data:image/jpeg;base64,${PHOTO_B}`]);
  const imageObjects = [{ dataUrl: "data:image/png;base64,Z", mediaType: "image/png", base64: "Wg==" }];
  assert.deepEqual(homeworkSourceImages([{ id: "u1", role: "user", displayText: "x", apiContent: "x", imageObjects }, reply()], "a1"), imageObjects);
  assert.deepEqual(homeworkSourceImages([{ id: "u1", role: "user", displayText: "x" }, reply()], "a1"), [], "a message with no photos on this device");
  assert.deepEqual(homeworkSourceImages(messages, "nope"), []);
  // The nearest learner message before the reply is the one that was read, not an earlier one.
  const later = [learner({ id: "u0", apiContent: "hello", imageDataUrls: [] }), reply({ id: "a0" }), learner({ id: "u2" }), reply({ id: "a2" })];
  assert.equal(homeworkSourceImages(later, "a2").length, 2);
  assert.equal(homeworkSourceImages(later, "a0").length, 0);
});

test("a tap on a flagged question sends its words and its photo in the same conversation", () => {
  const messages = withHomeworkCheckOnMessage(conversation(), "a1", done());
  // Question 3: the words are enough (no figure, transcript there), so no photo goes with it. The photo number is named because the check read two.
  const first = homeworkIssueTurn(messages, { messageId: "a1", issueId: ISSUE_3 }, caption);
  assert.deepEqual(first, { ok: true, issueId: ISSUE_3, text: "[1|3|3. 2x+3=7, x=3|Please check my homework]", images: [] });
  // Question 5 has a figure: the photo it is on goes with the message.
  const second = homeworkIssueTurn(messages, { messageId: "a1", issueId: ISSUE_5 }, caption);
  assert.equal(second.ok, true);
  assert.equal(second.ok && second.text, "[2|5|5. triangle ABC, find the angle|Please check my homework]");
  assert.deepEqual(second.ok && second.images.map(image => image.base64), [PHOTO_B]);
});

test("a question that needs its photo while this device no longer has it is refused, and nothing is sent", () => {
  const withoutPhotos = withHomeworkCheckOnMessage([learner({ apiContent: "Please check my homework", imageDataUrls: [], imageCount: 2 }), reply()], "a1", done());
  assert.deepEqual(homeworkIssueTurn(withoutPhotos, { messageId: "a1", issueId: ISSUE_5 }, caption), { ok: false, reason: "need_original" });
  // A question the words are enough for does not need the photo.
  assert.equal(homeworkIssueTurn(withoutPhotos, { messageId: "a1", issueId: ISSUE_3 }, caption).ok, true);
  // Only the photo of a question that has one on this device counts: photo 2 is missing, photo 1 is there.
  const partly = withHomeworkCheckOnMessage([learner({ apiContent: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: PHOTO_A } }], imageDataUrls: ["data:image/jpeg;base64,A"], imageCount: 2 }), reply()], "a1", done());
  assert.deepEqual(homeworkIssueTurn(partly, { messageId: "a1", issueId: ISSUE_5 }, caption), { ok: false, reason: "need_original" });
  // A transcript that is empty makes the photo necessary too.
  const noWords = parseBatchCheckResult({ ...WHOLE, issues: [{ ...WHOLE.issues[0], transcript: "", hasFigure: false }] }, { imageCount: 2 });
  const emptyTranscript = withHomeworkCheckOnMessage([learner({ apiContent: "x", imageDataUrls: [] }), reply()], "a1", done(noWords));
  assert.deepEqual(homeworkIssueTurn(emptyTranscript, { messageId: "a1", issueId: ISSUE_3 }, caption), { ok: false, reason: "need_original" });
});

test("review fix: with fewer photos than the check read, a question with a figure is never sent with whichever photo now sits at its number", () => {
  // The restored message dropped photo 1 and kept photo 2, so the list is [B] and the check's "photo 1" would index it.
  const figureOnOne = parseBatchCheckResult({ ...WHOLE, issues: [{ ...WHOLE.issues[0], hasFigure: true }, WHOLE.issues[1]] }, { imageCount: 2 });
  const onlySecond = [learner({ apiContent: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: PHOTO_B } }], imageDataUrls: ["data:image/jpeg;base64,B"], imageCount: 2 }), reply()];
  const messages = withHomeworkCheckOnMessage(onlySecond, "a1", done(figureOnOne));
  assert.deepEqual(homeworkIssueTurn(messages, { messageId: "a1", issueId: ISSUE_3 }, caption), { ok: false, reason: "need_original" }, "photo 1 is gone: no photo 2 in its place");
  assert.deepEqual(homeworkIssueTurn(messages, { messageId: "a1", issueId: ISSUE_5 }, caption), { ok: false, reason: "need_original" }, "the count is short, so no number can be trusted");
  // The count can also come from the check alone (a reload keeps no imageCount on the message).
  const noCount = [learner({ apiContent: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: PHOTO_B } }], imageDataUrls: ["data:image/jpeg;base64,B"] }), reply()];
  assert.deepEqual(homeworkIssueTurn(withHomeworkCheckOnMessage(noCount, "a1", done(figureOnOne)), { messageId: "a1", issueId: ISSUE_3 }, caption), { ok: false, reason: "need_original" });
  // A question the words are enough for still goes, without any photo.
  const wordsEnough = withHomeworkCheckOnMessage(onlySecond, "a1", done());
  const turn = homeworkIssueTurn(wordsEnough, { messageId: "a1", issueId: ISSUE_3 }, caption);
  assert.equal(turn.ok, true);
  assert.deepEqual(turn.ok && turn.images, []);
  // With every photo there, nothing changes.
  const whole = homeworkIssueTurn(withHomeworkCheckOnMessage(conversation(), "a1", done(figureOnOne)), { messageId: "a1", issueId: ISSUE_3 }, caption);
  assert.deepEqual(whole.ok && whole.images.map(image => image.base64), [PHOTO_A]);
});

test("a tap is looked up in the saved list; an unknown question, a reply without a whole list, or a missing reply sends nothing", () => {
  const messages = withHomeworkCheckOnMessage(conversation(), "a1", done());
  assert.deepEqual(homeworkIssueTurn(messages, { messageId: "a1", issueId: "batch:9:9" }, caption), { ok: false, reason: "unknown_issue" });
  assert.deepEqual(homeworkIssueTurn(conversation(), { messageId: "a1", issueId: ISSUE_3 }, caption), { ok: false, reason: "no_list" });
  const pending = withHomeworkCheckOnMessage(conversation(), "a1", { status: "pending", jobId: JOB });
  assert.deepEqual(homeworkIssueTurn(pending, { messageId: "a1", issueId: ISSUE_3 }, caption), { ok: false, reason: "no_list" });
  assert.deepEqual(homeworkIssueTurn(messages, { messageId: "nope", issueId: ISSUE_3 }, caption), { ok: false, reason: "no_list" });
});

test("one photo is not numbered in the words", () => {
  const single = { ...WHOLE, imageCount: 1, issues: [{ ...WHOLE.issues[0], imageIndex: 1 }] };
  const oneLearner = learner({ apiContent: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: PHOTO_A } }], imageDataUrls: ["data:image/jpeg;base64,A"] });
  const messages = withHomeworkCheckOnMessage([oneLearner, reply()], "a1", done(single));
  const turn = homeworkIssueTurn(messages, { messageId: "a1", issueId: ISSUE_3 }, caption);
  assert.equal(turn.ok && turn.text, "[-|3|3. 2x+3=7, x=3|Please check my homework]");
});
