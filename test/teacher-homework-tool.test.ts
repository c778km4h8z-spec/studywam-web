import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { streamWithStudyTools } from "../cloudflare/api/ai/studyTools.ts";
import type { ProviderDelta } from "../cloudflare/api/ai/toolLoop.ts";
import { createChargeBudget } from "../cloudflare/api/studentPlan/insightTools.ts";
import {
  CHECK_HOMEWORK_DEFINITION, HOMEWORK_ANSWER_RESERVE_MS, homeworkSubjectFor, HOMEWORK_MAX_ATTEMPTS, HOMEWORK_TOOL_RULES, HOMEWORK_TOOL_WAIT_MS, createHomeworkToolSession,
  homeworkImagesFrom, homeworkJobId, homeworkResultForModel, type HomeworkJobResponse, type HomeworkJobs, type HomeworkToolInput,
} from "../cloudflare/api/studentPlan/homeworkTool.ts";
import { createHomeworkJobs, withJobId } from "../cloudflare/api/studentPlan/homeworkJobs.ts";
import { buildHomeworkTools } from "../cloudflare/api/studentPlan/teacherTools.ts";
import { createStudentPlanLoader, type StudentPlanLoaderInput } from "../cloudflare/api/studentPlan/turn.ts";
import { STUDY_JOB_BUDGET_MS, createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { storedHomeworkCheckFrom } from "../shared/storedHomeworkCheck.ts";
import { queueFetch, queueRuntimeEnv } from "../cloudflare/api/jobs/legacy-runtime.ts";
import { parseBatchCheckResult } from "../shared/batchCheck.ts";
import { SseParser } from "../shared/sse.ts";
import { PRODUCT_MODES } from "../shared/productMode.ts";
import { collectStudyStream } from "../shared/collectStudyStream.ts";
import { createStudyJobStream } from "../shared/studyJobStream.ts";
import { createStudyStreamingBody, type NormalizedStreamDelta } from "../shared/studyStreaming.ts";
import { STUDY_STREAM_EVENT_NAMES, decodeStudyStreamEvent, encodeStudyStreamEvent } from "../shared/studyStreamEvents.ts";
import {
  CHECK_HOMEWORK_TOOL, HOMEWORK_CHECK_ITEMS_MAX, homeworkCheckFrom, homeworkResultAccepted, homeworkResultFrom, teacherChoicesFrom,
} from "../shared/teacherTools.ts";
import { studyJobDatabase } from "./support-study-job-db.ts";

// The teacher's homework check (docs/HOME_TEACHER_PLAN.md H4). Doubles only: no model, no database, no network, no points. The batch
// check's own submit / status / worker are covered by test/batch-check-async.test.js and test/jev-batch-check.test.ts; here the batch
// check is a fake job store that behaves the way the status handler reports a job.

const USER = "40000000-0000-4000-8000-0000000000a4";
const NOW = new Date("2026-10-29T08:00:00.000Z");
const NEXT_DAY = new Date("2026-10-30T08:00:00.000Z");
const ZONE = "Asia/Shanghai";
const PHOTO_A = "aGVsbG8tYQ==";
const PHOTO_B = "aGVsbG8tYg==";
const photo = (data: string) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
const HOMEWORK_MESSAGES = [{ role: "user", content: [{ type: "text", text: "Please check my homework" }, photo(PHOTO_A), photo(PHOTO_B)] }];

/** A stored batch check result with two flagged questions: one sure, one that the writing made uncertain. */
const WHOLE = {
  rawText: "{}", issues: [
    { imageIndex: 1, number: 3, status: "problem", confidence: "certain", errorType: "calculation", transcript: "3. 2x+3=7, x=3", hasFigure: false },
    { imageIndex: 2, number: 5, status: "problem", confidence: "image_affected", errorType: "concept", transcript: "5. ".concat("long transcript ".repeat(30)), hasFigure: true },
  ],
  unreadable: [], allClear: false, hasRemainder: true, parseFailureCode: null, parseFailed: false, complete: true, imageCount: 2,
};
const ALL_CLEAR = { ...WHOLE, issues: [], allClear: true, hasRemainder: false };

type Job = { status: string; result?: unknown };

/** A job store that answers like the batch check status handler: 404 when there is no such job, else the row's status and result. */
function fakeJobs(options: { onPoll?: (jobId: string, polls: number, jobs: Map<string, Job>) => void; submitResponse?: (body: Record<string, unknown>, jobId: string) => HomeworkJobResponse } = {}) {
  const jobs = new Map<string, Job>();
  const polls = new Map<string, number>();
  const submits: Array<{ body: Record<string, unknown>; jobId: string }> = [];
  const api: HomeworkJobs = {
    async status(jobId) {
      const job = jobs.get(jobId);
      if (!job) return { statusCode: 404, data: { reason: "batch_check_not_found" } };
      const count = (polls.get(jobId) ?? 0) + 1;
      polls.set(jobId, count);
      options.onPoll?.(jobId, count, jobs);
      const now = jobs.get(jobId)!;
      return { statusCode: 200, data: { jobId, status: now.status, result: now.result ?? null } };
    },
    async submit(body, jobId) {
      submits.push({ body, jobId });
      if (options.submitResponse) {
        const response = options.submitResponse(body, jobId);
        if (response.statusCode === 200 || response.statusCode === 202) jobs.set(jobId, { status: "queued" });
        return response;
      }
      jobs.set(jobId, { status: "queued" });
      return { statusCode: 200, data: { jobId, status: "queued" } };
    },
  };
  return { api, jobs, submits, polls };
}

/** A clock the test moves with `wait`, so a 45 second wait takes no real time. */
function fakeTime() {
  let t = 0;
  return { clock: () => t, wait: async (ms: number) => { t += ms; } };
}

function make(over: Partial<HomeworkToolInput> = {}, jobs = fakeJobs()) {
  const time = fakeTime();
  const budget = over.budget ?? createChargeBudget(1);
  const input: HomeworkToolInput = {
    userId: USER, features: { batchCheck: true }, allFree: false, budget, messages: HOMEWORK_MESSAGES, subject: "math", jobs: jobs.api,
    now: () => NOW, timeZone: ZONE, clock: time.clock, wait: time.wait, ...over,
  };
  return { session: createHomeworkToolSession(input), jobs, time, budget, input };
}

const names = (target: { definitions: readonly { function: { name: string } }[] }) => target.definitions.map((definition) => definition.function.name);
const callTool = (tools: { execute: (call: { id: string; name: string; arguments: string }, context?: { signal: AbortSignal; timeoutMs: number }) => Promise<{ forModel: Record<string, unknown>; metadata?: Record<string, unknown>; requiresContinuation?: boolean }> }, args: unknown = {}, name = CHECK_HOMEWORK_TOOL) =>
  tools.execute({ id: "c1", name, arguments: JSON.stringify(args) });

// ---------- registration and gating ----------

test("the tool is strict, takes one optional subject, and is offered only with the batch check feature and photos in the learner's message", () => {
  assert.equal(CHECK_HOMEWORK_DEFINITION.function.name, "check_homework");
  const parameters = CHECK_HOMEWORK_DEFINITION.function.parameters as { additionalProperties: unknown; properties: object };
  assert.equal(parameters.additionalProperties, false);
  assert.deepEqual(Object.keys(parameters.properties), ["subject"]);
  assert.deepEqual((parameters.properties as { subject: { enum: string[] } }).subject.enum, ["math", "chemistry", "physics", "biology", "general"]);
  assert.equal((parameters as { required?: unknown }).required, undefined, "the subject is optional");
  assert.deepEqual(names(make().session), ["check_homework"]);
  assert.deepEqual(names(make({ features: {} }).session), [], "no batchCheck feature: the model never sees it");
  assert.deepEqual(names(make({ features: { cloudBackup: true } }).session), []);
  assert.deepEqual(names(make({ features: {}, allFree: true }).session), ["check_homework"], "all-free mode follows the batch check's own branch");
  assert.deepEqual(names(make({ messages: [{ role: "user", content: "Is 7 prime?" }] }).session), [], "no photos, no tool");
  assert.deepEqual(names(make({ messages: [{ role: "user", content: [{ type: "text", text: "and now this" }] }] }).session), []);
  // Photos of an earlier turn are not this message's photos.
  assert.deepEqual(names(make({ messages: [HOMEWORK_MESSAGES[0], { role: "assistant", content: "Looks fine." }, { role: "user", content: "thanks" }] }).session), []);
  assert.deepEqual(homeworkImagesFrom(HOMEWORK_MESSAGES).map((image) => image.data), [PHOTO_A, PHOTO_B]);
  assert.deepEqual(homeworkImagesFrom([{ role: "user", content: [{ type: "image", source: { type: "study_draft", id: "x" } }] }]), []);
});

test("buildHomeworkTools: no tool without the feature, a failed lookup, the job adapter or photos; the rules go with the tool", () => {
  const jobs = fakeJobs().api;
  const base = { userId: USER, messages: HOMEWORK_MESSAGES, subject: "math", jobs, now: NOW, timeZone: ZONE };
  const on = buildHomeworkTools({ ...base, features: { batchCheck: true }, allFree: false });
  assert.deepEqual(names(on.session!), ["check_homework"]);
  assert.equal(on.rules, HOMEWORK_TOOL_RULES);
  assert.match(on.rules, /check_homework/);
  assert.match(on.rules, /Never mention tool names or error codes/);
  assert.match(on.rules, /does not call it|do not call it/i);
  assert.deepEqual(buildHomeworkTools({ ...base, features: {}, allFree: false }), { rules: "" });
  assert.deepEqual(buildHomeworkTools({ ...base, features: null, allFree: false }), { rules: "" }, "a lookup that failed means no tool");
  assert.deepEqual(names(buildHomeworkTools({ ...base, features: null, allFree: true }).session!), ["check_homework"]);
  assert.deepEqual(buildHomeworkTools({ ...base, features: { batchCheck: true }, allFree: false, jobs: null }), { rules: "" });
  assert.deepEqual(buildHomeworkTools({ ...base, features: { batchCheck: true }, allFree: false, messages: [{ role: "user", content: "hi" }] }), { rules: "" });
});

// ---------- a whole list ----------

test("a finished job gives the model a short list and the browser the whole list; the job id is learner + photos + day", async () => {
  const jobs = fakeJobs({ onPoll: (id, count, store) => { if (count === 2) store.set(id, { status: "succeeded", result: { batchCheck: WHOLE, usage: { remaining: 5 } } }); } });
  const { session, budget } = make({}, jobs);
  const outcome = await callTool(session);
  assert.equal(jobs.submits.length, 1);
  const { body, jobId } = jobs.submits[0];
  assert.equal(body.subject, "math");
  assert.equal(body.mode, "batch_check");
  const sent = body.messages as Array<{ role: string; content: Array<{ type: string; source: { media_type: string; data: string } }> }>;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].role, "user");
  assert.deepEqual(sent[0].content.map((block) => [block.type, block.source.media_type, block.source.data]), [
    ["image", "image/jpeg", PHOTO_A], ["image", "image/jpeg", PHOTO_B],
  ]);
  assert.equal(JSON.stringify(body).includes("Please check my homework"), false, "only the photos go to the batch check");
  const digests = await Promise.all(["a", "b"].map(async (_x, i) => {
    const data = [PHOTO_A, PHOTO_B][i];
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`image/jpeg:${data}`)));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }));
  assert.equal(jobId, await homeworkJobId({ userId: USER, digests, day: "2026-10-29", attempt: 0 }));
  assert.match(jobId, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "a valid id for the status route");

  assert.equal(outcome.forModel.ok, true);
  assert.equal(outcome.forModel.status, "done");
  assert.equal(outcome.forModel.flaggedCount, 2);
  assert.equal(outcome.forModel.unsureCount, 1);
  assert.equal(outcome.forModel.shownToLearner, true);
  const flagged = outcome.forModel.flagged as Array<{ number: number; page?: number; sure: boolean; type: string; note?: string }>;
  assert.deepEqual(flagged.map((item) => [item.page, item.number, item.sure, item.type]), [[1, 3, true, "calculation"], [2, 5, false, "concept"]]);
  assert.ok((flagged[1].note ?? "").length <= 120, "the model gets a short note, not the transcript");
  assert.equal(JSON.stringify(outcome.forModel).includes("usage"), false);

  const event = outcome.metadata!.homeworkCheck as { status: string; jobId: string; result: { issues: Array<{ transcript: string }>; parseFailed: boolean; rawText: string; complete: boolean; imageCount: number } };
  assert.equal(event.status, "done");
  assert.equal(event.jobId, jobId);
  assert.equal(event.result.parseFailed, false);
  assert.equal(event.result.complete, true);
  assert.equal(event.result.imageCount, 2);
  assert.equal(event.result.rawText, "");
  assert.ok(event.result.issues[1].transcript.length > 120, "the browser gets the whole transcript");
  // The event is exactly what the client parser accepts, and a parsed batch check reads it back unchanged.
  assert.deepEqual(homeworkCheckFrom(event), event);
  assert.equal(parseBatchCheckResult(event.result, { imageCount: 2 }).issues.length, 2);
  assert.equal(budget.taken(), 1);
});

// ---------- F21 K3b: the subject argument ----------

const submittedSubject = async (sessionSubject: string, args: unknown) => {
  const jobs = fakeJobs();
  const { session } = make({ subject: sessionSubject }, jobs);
  await callTool(session, args);
  assert.equal(jobs.submits.length, 1);
  return jobs.submits[0].body.subject;
};

test("the check runs as the session's subject; only a general session takes the teacher's subject", async () => {
  // A general session: a valid argument is used, no argument or an unknown one means general.
  for (const subject of ["math", "chemistry", "physics", "biology", "general"]) assert.equal(await submittedSubject("general", { subject }), subject);
  assert.equal(await submittedSubject("general", {}), "general");
  for (const bad of ["history", "Math", "", null, 3, ["math"], { a: 1 }]) assert.equal(await submittedSubject("general", { subject: bad }), "general", JSON.stringify(bad));
  // A session that already has a subject keeps it, whatever the teacher passes.
  assert.equal(await submittedSubject("physics", { subject: "math" }), "physics");
  assert.equal(await submittedSubject("math", { subject: "general" }), "math");
  assert.equal(await submittedSubject("chemistry", {}), "chemistry");
  assert.equal(await submittedSubject("biology", { subject: "bogus" }), "biology");
  assert.equal(homeworkSubjectFor("general", "physics"), "physics");
  assert.equal(homeworkSubjectFor("math", "physics"), "math");
  assert.equal(homeworkSubjectFor("unknown", "physics"), "physics");
  assert.equal(homeworkSubjectFor("unknown", undefined), "general");
});

test("the job id does not depend on the subject: the same photos the same day are one job, whatever the argument", async () => {
  const jobs = fakeJobs();
  const first = make({ subject: "general" }, jobs);
  await callTool(first.session, { subject: "math" });
  const again = make({ subject: "general" }, jobs);
  await callTool(again.session, { subject: "physics" });
  await callTool(make({ subject: "chemistry" }, jobs).session, {});
  assert.equal(jobs.submits.length, 1, "later calls find the first job instead of submitting a second one");
  assert.equal(jobs.submits[0].body.subject, "math");
});

test("an all-clear page is a whole list too", async () => {
  const jobs = fakeJobs({ onPoll: (id, _count, store) => store.set(id, { status: "succeeded", result: { batchCheck: ALL_CLEAR } }) });
  const outcome = await callTool(make({}, jobs).session);
  assert.equal(outcome.forModel.allClear, true);
  assert.equal(outcome.forModel.flaggedCount, 0);
  assert.equal((outcome.metadata!.homeworkCheck as { status: string }).status, "done");
});

test("a list that says which questions could not be read is whole; the model hears the numbers", async () => {
  const unreadable = { ...WHOLE, complete: false, hasRemainder: false, unreadable: [{ imageIndex: 1, number: 4, status: "unreadable", reason: "handwriting_unclear", message: "unclear" }] };
  const jobs = fakeJobs({ onPoll: (id, _count, store) => store.set(id, { status: "succeeded", result: { batchCheck: unreadable } }) });
  const outcome = await callTool(make({}, jobs).session);
  assert.equal(outcome.forModel.status, "done");
  assert.deepEqual(outcome.forModel.unreadable, [{ page: 1, number: 4 }]);
});

// ---------- a list that is not whole fails as a whole ----------

test("a truncated or malformed list is never handed over: the whole check fails, the answer goes on", async () => {
  const cases: Array<[string, unknown]> = [
    ["parse failed", { ...WHOLE, parseFailed: true, parseFailureCode: "legacy_incomplete" }],
    ["partial list with nothing unreadable (cut short)", { ...WHOLE, complete: false, hasRemainder: false, unreadable: [] }],
    ["not an object", "第 3 题：可能有问题"],
    ["missing", undefined],
    ["an item the parser cannot read", { ...WHOLE, issues: [{ ...WHOLE.issues[0], number: -1 }] }],
    ["too long to send whole", { ...WHOLE, issues: Array.from({ length: HOMEWORK_CHECK_ITEMS_MAX + 1 }, (_x, i) => ({ ...WHOLE.issues[0], number: i + 1 })) }],
  ];
  for (const [label, stored] of cases) {
    const jobs = fakeJobs({ onPoll: (id, _count, store) => store.set(id, { status: "succeeded", result: { batchCheck: stored } }) });
    const outcome = await callTool(make({}, jobs).session);
    assert.deepEqual(outcome.forModel, { ok: false, rejected: "unavailable" }, label);
    assert.deepEqual(outcome.metadata!.homeworkCheck, { status: "failed" }, label);
  }
  assert.equal(homeworkResultAccepted(parseBatchCheckResult(WHOLE, { imageCount: 2 })), true);
  assert.equal(homeworkResultFrom({ ...WHOLE, complete: false, hasRemainder: false }), null);
  assert.equal(homeworkResultFrom(WHOLE, 5), null, "more pages than the batch check takes");
});

test("a failed job fails the check without throwing, and does not start another", async () => {
  const jobs = fakeJobs({ onPoll: (id, _count, store) => store.set(id, { status: "failed" }) });
  const outcome = await callTool(make({}, jobs).session);
  assert.deepEqual(outcome.forModel, { ok: false, rejected: "unavailable" });
  assert.deepEqual(outcome.metadata!.homeworkCheck, { status: "failed" });
  assert.equal(jobs.submits.length, 1);
});

test("a job that needs reconciling is pending with its id (the batch check recovers it by itself), not failed", async () => {
  // Met while following a fresh submit.
  const followed = fakeJobs({ onPoll: (id, _count, store) => store.set(id, { status: "needs_reconcile" }) });
  const during = await callTool(make({}, followed).session);
  assert.equal(during.forModel.status, "pending");
  assert.deepEqual(during.metadata!.homeworkCheck, { status: "pending", jobId: followed.submits[0].jobId });
  // Found at the start of a later answer.
  const found = fakeJobs();
  await callTool(make({}, found).session);
  const jobId = found.submits[0].jobId;
  found.jobs.set(jobId, { status: "needs_reconcile" });
  const later = await callTool(make({}, found).session);
  assert.deepEqual(later.metadata!.homeworkCheck, { status: "pending", jobId });
  assert.equal(found.submits.length, 1, "no second try, no second charge");
});

// ---------- the time limit ----------

test("a job that is not done in time becomes pending with its id; the wait is bounded; the job goes on", async () => {
  const jobs = fakeJobs();
  const { session, time } = make({}, jobs);
  const outcome = await callTool(session);
  assert.equal(outcome.forModel.ok, true);
  assert.equal(outcome.forModel.status, "pending");
  assert.match(String(outcome.forModel.note), /list will appear below/);
  const event = outcome.metadata!.homeworkCheck as { status: string; jobId: string };
  assert.equal(event.status, "pending");
  assert.equal(event.jobId, jobs.submits[0].jobId);
  assert.deepEqual(homeworkCheckFrom(event), event);
  assert.ok(time.clock() <= HOMEWORK_TOOL_WAIT_MS && time.clock() >= HOMEWORK_TOOL_WAIT_MS - 1, `waited ${time.clock()}ms`);
  assert.equal(HOMEWORK_TOOL_WAIT_MS, 45_000, "same order as the explanation check");
  assert.equal(jobs.jobs.get(event.jobId)?.status, "queued", "nothing cancels the job");
});

test("the wait is also bounded by the time the answer has left, and by an abort", async () => {
  const short = await callTool({ execute: (call) => make({}, fakeJobs()).session.execute(call, { signal: new AbortController().signal, timeoutMs: 6_000 }) });
  assert.equal(short.forModel.status, "pending");
  const controller = new AbortController();
  controller.abort();
  const aborted = make({}, fakeJobs());
  const outcome = await aborted.session.execute({ id: "c1", name: CHECK_HOMEWORK_TOOL, arguments: "{}" }, { signal: controller.signal, timeoutMs: 45_000 });
  assert.equal(outcome.forModel.status, "pending");
  assert.equal(aborted.time.clock(), 0);
});

test("a status read that fails after the submit leaves the job pending, not failed", async () => {
  const jobs = fakeJobs();
  let reads = 0;
  const api: HomeworkJobs = { submit: jobs.api.submit, status: async (id) => { reads += 1; if (reads > 1) throw new Error("network"); return jobs.api.status(id); } };
  const outcome = await callTool(make({ jobs: api }, jobs).session);
  assert.equal(outcome.forModel.status, "pending");
});

// ---------- the same photos, the same day: the same job ----------

test("asking again for the same photos the same day reuses the job and never submits or charges twice", async () => {
  const jobs = fakeJobs();
  const first = await callTool(make({}, jobs).session);
  assert.equal(first.forModel.status, "pending");
  const jobId = jobs.submits[0].jobId;

  // Next answer, same day, same photos: the job is found, nothing is submitted.
  const second = make({}, jobs);
  const stillPending = await callTool(second.session);
  assert.equal(jobs.submits.length, 1);
  assert.equal((stillPending.metadata!.homeworkCheck as { jobId: string }).jobId, jobId);

  // The job finishes; the third answer gets the list at once.
  jobs.jobs.set(jobId, { status: "succeeded", result: { batchCheck: WHOLE } });
  const third = make({}, jobs);
  const done = await callTool(third.session);
  assert.equal(done.forModel.status, "done");
  assert.equal(jobs.submits.length, 1, "one submit is one charge");
  assert.equal(third.time.clock(), 0, "a finished job needs no waiting");

  // A new day is a new job.
  await callTool(make({ now: () => NEXT_DAY }, jobs).session);
  assert.equal(jobs.submits.length, 2);
  assert.notEqual(jobs.submits[1].jobId, jobId);
  // Other photos are a new job too.
  await callTool(make({ messages: [{ role: "user", content: [photo("b3RoZXI=")] }] }, jobs).session);
  assert.equal(jobs.submits.length, 3);
});

test("one call per answer: the second call is refused and submits nothing", async () => {
  const jobs = fakeJobs();
  const { session } = make({}, jobs);
  await callTool(session);
  const again = await callTool(session);
  assert.deepEqual(again.forModel, { ok: false, rejected: "limit_reached" });
  assert.equal(again.metadata, undefined);
  assert.equal(jobs.submits.length, 1);
});

test("an earlier try that failed (and was refunded) leaves the photos free for a new try with a new id, up to a limit", async () => {
  const jobs = fakeJobs();
  const first = make({}, jobs);
  await callTool(first.session);
  const firstId = jobs.submits[0].jobId;
  jobs.jobs.set(firstId, { status: "failed" });

  const second = make({}, jobs);
  const retry = await callTool(second.session);
  assert.equal(jobs.submits.length, 2);
  assert.notEqual(jobs.submits[1].jobId, firstId);
  assert.equal(retry.forModel.status, "pending");
  jobs.jobs.set(jobs.submits[1].jobId, { status: "failed" });
  await callTool(make({}, jobs).session);
  assert.equal(jobs.submits.length, 3);
  jobs.jobs.set(jobs.submits[2].jobId, { status: "failed" });
  assert.equal(HOMEWORK_MAX_ATTEMPTS, 3);
  const spent = await callTool(make({}, jobs).session);
  assert.deepEqual(spent.forModel, { ok: false, rejected: "unavailable" });
  assert.equal(jobs.submits.length, 3, "after the last try nothing more is submitted that day");
});

test("review fix 2: a job that succeeded with a partial list naming nothing unreadable is a failed try; the same day's next call takes a new try number", async () => {
  const half = { ...WHOLE, complete: false, hasRemainder: false, unreadable: [] };
  const jobs = fakeJobs();
  await callTool(make({}, jobs).session);
  const firstId = jobs.submits[0].jobId;
  // An older worker settled it as succeeded with this half list: the tool refuses it ...
  jobs.jobs.set(firstId, { status: "succeeded", result: { batchCheck: half } });
  // ... and the next call does not meet the same refused job all day: it submits the next try (still capped at three a day).
  const retry = await callTool(make({}, jobs).session);
  assert.equal(jobs.submits.length, 2);
  assert.notEqual(jobs.submits[1].jobId, firstId);
  assert.equal(retry.forModel.status, "pending");
  jobs.jobs.set(jobs.submits[1].jobId, { status: "succeeded", result: { batchCheck: WHOLE } });
  const third = await callTool(make({}, jobs).session);
  assert.equal(third.forModel.status, "done");
  assert.equal(jobs.submits.length, 2, "the good job is found, not submitted again");
  // The cap holds when every try came back half.
  const capped = fakeJobs();
  for (let attempt = 0; attempt < HOMEWORK_MAX_ATTEMPTS; attempt++) {
    await callTool(make({}, capped).session);
    capped.jobs.set(capped.submits[attempt].jobId, { status: "succeeded", result: { batchCheck: half } });
  }
  const spent = await callTool(make({}, capped).session);
  assert.deepEqual(spent.forModel, { ok: false, rejected: "unavailable" });
  assert.equal(capped.submits.length, HOMEWORK_MAX_ATTEMPTS);
});

test("review fix 2: the batch check's own whole-list rule fails a partial list that names nothing unreadable (so the worker releases the charge)", () => {
  const partial = { status: "partial", issues: [{ imageIndex: 1, number: 3, status: "problem", confidence: "certain", errorType: "calculation", transcript: "3. 2x+3=7, x=3", hasFigure: false }], unreadable: [], allClear: false };
  const parsed = parseBatchCheckResult(partial, { imageCount: 1 });
  assert.equal(parsed.parseFailed, true);
  assert.equal(parsed.parseFailureCode, "partial_without_unreadable");
  assert.equal(homeworkResultAccepted(parsed), false);
  // Named unreadable questions keep it a whole list; a complete list is unchanged.
  const named = parseBatchCheckResult({ ...partial, unreadable: [{ imageIndex: 1, number: 4, status: "unreadable", reason: "handwriting_unclear", message: "unclear" }] }, { imageCount: 1 });
  assert.equal(named.parseFailed, false);
  assert.equal(homeworkResultAccepted(named), true);
  assert.equal(homeworkResultAccepted(parseBatchCheckResult({ ...partial, status: "complete" }, { imageCount: 1 })), true);
});

const photoDigests = () => Promise.all([PHOTO_A, PHOTO_B].map(async (data) => {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`image/jpeg:${data}`)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}));

test("review fix 3: a submit that times out or throws is pending with the fixed job id, and an id the submit did not echo is logged", async () => {
  const logged: Array<[string, Record<string, unknown>]> = [];
  const log = (event: string, detail: Record<string, unknown>) => { logged.push([event, detail]); };
  const expected = await homeworkJobId({ userId: USER, digests: await photoDigests(), day: "2026-10-29", attempt: 0 });
  const store = fakeJobs();
  const thrown = await callTool(make({ jobs: { status: store.api.status, submit: async () => { throw new Error("queue down"); } }, log }, store).session);
  assert.equal(thrown.forModel.status, "pending");
  assert.deepEqual(thrown.metadata!.homeworkCheck, { status: "pending", jobId: expected });
  assert.ok(logged.some(([event]) => event === "teacher_homework_submit_failed"));

  // A submit that never answers: the deadline fires and the answer is pending, not failed.
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void) => realSetTimeout(fn, 1)) as typeof setTimeout;
  try {
    const hanging = make({ jobs: { status: store.api.status, submit: () => new Promise<HomeworkJobResponse>(() => {}) } }, store);
    const timedOut = await callTool(hanging.session);
    assert.deepEqual(timedOut.metadata!.homeworkCheck, { status: "pending", jobId: expected });
  } finally { globalThis.setTimeout = realSetTimeout; }

  // 200 / 202 with another id is an adapter fault: one log line, no user content, and the answer carries on.
  logged.length = 0;
  const wrongId = fakeJobs({ submitResponse: () => ({ statusCode: 202, data: { jobId: "not-the-expected-id" } }) });
  const mismatch = await callTool(make({ log }, wrongId).session);
  assert.ok(mismatch.forModel, "the answer carries on whatever the submit echoed");
  assert.deepEqual(logged.find(([event]) => event === "teacher_homework_submit_id_mismatch"), ["teacher_homework_submit_id_mismatch", { status: 202 }]);
  assert.equal(JSON.stringify(logged).includes(PHOTO_A), false);
});

test("review fix 4: a budget of zero or less means no waiting at all; only a missing budget means the full wait", async () => {
  const run = async (context?: { signal: AbortSignal; timeoutMs: number }) => {
    const fixture = make({}, fakeJobs());
    const outcome = await fixture.session.execute({ id: "c1", name: CHECK_HOMEWORK_TOOL, arguments: "{}" }, context);
    return { outcome, waited: fixture.time.clock(), jobs: fixture.jobs };
  };
  for (const timeoutMs of [0, -5_000]) {
    const { outcome, waited, jobs } = await run({ signal: new AbortController().signal, timeoutMs });
    assert.equal(waited, 0, `timeoutMs ${timeoutMs}`);
    assert.equal(jobs.submits.length, 1, "the job is still submitted: its id is what pending needs");
    assert.deepEqual(outcome.metadata!.homeworkCheck, { status: "pending", jobId: jobs.submits[0].jobId });
  }
  const none = await run();
  assert.ok(none.waited >= HOMEWORK_TOOL_WAIT_MS - 1, "no budget information: the usual wait");
});

// ---------- failures become rejected, never a throw ----------

test("every way the batch check can refuse becomes a rejected result, and nothing throws", async () => {
  const cases: Array<[string, HomeworkJobResponse, string]> = [
    ["feature locked", { statusCode: 403, data: { reason: "feature_locked" } }, "feature_locked"],
    ["images not in plan", { statusCode: 403, data: { reason: "images_locked" } }, "feature_locked"],
    ["quota", { statusCode: 429, data: { reason: "quota_exhausted" } }, "quota_exhausted"],
    ["pending advance used up", { statusCode: 429, data: { reason: "advance_pending_exhausted" } }, "quota_exhausted"],
    ["too many images for the plan", { statusCode: 400, data: { reason: "image_limit_exceeded" } }, "too_many_images"],
    ["server error", { statusCode: 500, data: { reason: "internal_error" } }, "unavailable"],
    ["service unavailable", { statusCode: 503, data: { reason: "batch_check_provider_unavailable" } }, "unavailable"],
  ];
  for (const [label, response, rejected] of cases) {
    const jobs = fakeJobs({ submitResponse: () => response });
    const { session, budget } = make({}, jobs);
    const outcome = await callTool(session);
    assert.deepEqual(outcome.forModel, { ok: false, rejected }, label);
    assert.deepEqual(outcome.metadata!.homeworkCheck, { status: "failed" }, label);
    assert.equal(outcome.requiresContinuation, true);
    assert.equal(budget.taken(), 1);
  }
  const throwing = make({ jobs: { status: async () => { throw new Error("db down"); }, submit: async () => { throw new Error("never"); } } });
  assert.deepEqual((await callTool(throwing.session)).forModel, { ok: false, rejected: "unavailable" });
  const notFoundNever = make({ jobs: { status: async () => ({ statusCode: 500, data: {} }), submit: async () => { throw new Error("never"); } } });
  assert.deepEqual((await callTool(notFoundNever.session)).forModel, { ok: false, rejected: "unavailable" });
});

test("when another request wins the insert of the same job, that job is followed and nothing is charged for the loser", async () => {
  const jobs = fakeJobs();
  let first = true;
  const api: HomeworkJobs = {
    status: async (id) => {
      const found = await jobs.api.status(id);
      return found;
    },
    submit: async (body, id) => {
      if (first) {
        first = false;
        jobs.jobs.set(id, { status: "succeeded", result: { batchCheck: WHOLE } });
        return { statusCode: 500, data: { reason: "internal_error" } };
      }
      return jobs.api.submit(body, id);
    },
  };
  const outcome = await callTool(make({ jobs: api }, jobs).session);
  assert.equal(outcome.forModel.status, "done");
});

test("more than four pages is refused before anything is submitted; bad arguments and other tool names do not use the call", async () => {
  const five = { role: "user", content: ["a", "b", "c", "d", "e"].map((x) => photo(`${x}Zm9v`)) };
  const jobs = fakeJobs();
  const { session, budget } = make({ messages: [five] }, jobs);
  const outcome = await callTool(session);
  assert.deepEqual(outcome.forModel, { ok: false, rejected: "too_many_images" });
  assert.equal(jobs.submits.length, 0);
  assert.deepEqual(outcome.metadata!.homeworkCheck, { status: "failed" });

  const fresh = make({}, fakeJobs());
  assert.deepEqual((await callTool(fresh.session, { chapter: "math" })).forModel, { ok: false, rejected: "invalid_arguments" }, "any argument other than subject is refused");
  assert.deepEqual((await callTool(fresh.session, { subject: "math", extra: 1 })).forModel, { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual((await fresh.session.execute({ id: "c", name: CHECK_HOMEWORK_TOOL, arguments: "{nope" })).forModel, { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual((await callTool(fresh.session, {}, "insight_weak_knowledge")).forModel, { ok: false, rejected: "unknown_tool" });
  assert.equal(fresh.budget.taken(), 0);
  const locked = make({ features: {} }, fakeJobs());
  assert.deepEqual((await callTool(locked.session)).forModel, { ok: false, rejected: "unknown_tool" });
  assert.equal(JSON.stringify(outcome.forModel).includes("check_homework"), false);
  void budget;
});

test("the short list for the model is bounded and never carries the transcript text beyond a note", () => {
  const many = { ...WHOLE, issues: Array.from({ length: 40 }, (_x, i) => ({ ...WHOLE.issues[0], number: i + 1, transcript: "x".repeat(500) })) };
  const short = homeworkResultForModel(parseBatchCheckResult(many, { imageCount: 2 }));
  assert.equal((short.flagged as unknown[]).length, 20);
  assert.equal(short.flaggedCount, 40);
  assert.ok(JSON.stringify(short).length < 4_000);
});

// ---------- the event ----------

test("homeworkCheck is a registered stream event; bad bodies read as unknown, never as an error", () => {
  assert.ok((STUDY_STREAM_EVENT_NAMES as readonly string[]).includes("homeworkCheck"));
  const id = "11111111-1111-5111-8111-111111111111";
  for (const body of [{ status: "running" }, { status: "failed" }, { status: "pending", jobId: id }, { status: "done", jobId: id, result: homeworkResultFrom(WHOLE) }]) {
    const wire = encodeStudyStreamEvent("homeworkCheck", body as never);
    const [parsed] = new SseParser().push(wire);
    assert.deepEqual(decodeStudyStreamEvent(parsed), { event: "homeworkCheck", data: body });
  }
  for (const bad of [{ status: "pending" }, { status: "pending", jobId: "not-an-id" }, { status: "done", jobId: id }, { status: "done", jobId: id, result: { ...WHOLE, complete: false, hasRemainder: false } }, { status: "weird" }]) {
    assert.deepEqual(decodeStudyStreamEvent({ event: "homeworkCheck", data: JSON.stringify(bad) } as never), { event: "unknown", name: "homeworkCheck" });
  }
  assert.deepEqual(decodeStudyStreamEvent({ event: "somethingNew", data: "{}" } as never), { event: "unknown", name: "somethingNew" });
  assert.equal(teacherChoicesFrom({ options: [{ label: "check_homework" }, { label: "Go on" }] }), null, "the tool name never reaches a button");
});

test("the event rides both streams: the text stream's body and the image job's stream", async () => {
  const check = { status: "pending" as const, jobId: "11111111-1111-5111-8111-111111111111" };
  const done = { status: "done" as const, jobId: check.jobId, result: homeworkResultFrom(WHOLE)! };
  const decode = (wire: string) => new SseParser().push(wire).map(decodeStudyStreamEvent);
  const text = createStudyStreamingBody({
    providerStream: async function* () { yield { homeworkCheck: { status: "running" } }; yield { homeworkCheck: done }; yield { text: "ok" }; yield { finishReason: "stop" }; },
    onComplete: async () => {},
  });
  const textEvents = decode(await new Response(text).text()).filter((event) => event?.event === "homeworkCheck");
  assert.deepEqual(textEvents.map((event) => event?.data), [{ status: "running" }, done]);

  const decorations: NormalizedStreamDelta[] = [{ homeworkCheck: check }];
  let received: unknown;
  const body = createStudyJobStream({ jobId: check.jobId, run: async (emit, signal, thinking, search, teacher) => {
    received = await collectStudyStream((async function* () { yield { text: "A visible answer." }; yield* decorations; yield { finishReason: "stop" }; })(), emit, signal, thinking, search, teacher);
    return received as Record<string, unknown>;
  } });
  const events = decode(await new Response(body).text());
  assert.deepEqual(events.find((event) => event?.event === "homeworkCheck"), { event: "homeworkCheck", data: check });
  // H4b: the one teacher event that is kept is the homework check's last state that is not "running", in its stored form. Nothing else of
  // the decoration (status lines, offers, buttons) reaches the result.
  assert.deepEqual(received, { content: [{ type: "text", text: "A visible answer." }], providerUsage: null, finishReason: "stop", providerRequestId: null, homeworkCheck: check });
});

test("collectStudyStream keeps the last homework check that is not running, whole, and nothing when there is none", async () => {
  const done = { status: "done" as const, jobId: "11111111-1111-5111-8111-111111111111", result: homeworkResultFrom(WHOLE)! };
  const collect = (...events: NormalizedStreamDelta[]) => collectStudyStream((async function* () { yield { text: "Answer." }; yield* events; yield { finishReason: "stop" }; })(), () => {});
  assert.equal("homeworkCheck" in await collect(), false, "a turn that did not call the tool has no such field");
  assert.equal("homeworkCheck" in await collect({ homeworkCheck: { status: "running" } }), false, "running is a status line, never kept");
  assert.deepEqual((await collect({ homeworkCheck: { status: "running" } }, { homeworkCheck: done })).homeworkCheck, done);
  assert.deepEqual((await collect({ homeworkCheck: { status: "running" } }, { homeworkCheck: { status: "failed" } })).homeworkCheck, { status: "failed" });
  // A later event that is not a whole check does not replace an earlier whole one.
  const half = { status: "done" as const, jobId: done.jobId, result: { ...done.result, complete: false, unreadable: [] } };
  assert.deepEqual((await collect({ homeworkCheck: done }, { homeworkCheck: half as never })).homeworkCheck, done);
  assert.equal("homeworkCheck" in await collect({ homeworkCheck: half as never }), false);
  // The collected value is the canonical stored form, and the live listener still gets every event as before.
  const seen: unknown[] = [];
  const live = await collectStudyStream((async function* () { yield { homeworkCheck: { status: "running" as const } }; yield { homeworkCheck: done }; yield { text: "x" }; yield { finishReason: "stop" }; })(), () => {}, undefined, null, null, (delta) => { seen.push(delta.homeworkCheck?.status); });
  assert.deepEqual(seen, ["running", "done"]);
  assert.deepEqual(live.homeworkCheck, storedHomeworkCheckFrom(done));
});

// ---------- inside the study stream ----------

async function drive(session: ReturnType<typeof make>["session"], toolArgs: unknown = {}, calls: unknown[] = [toolArgs]) {
  const events: NormalizedStreamDelta[] = [];
  let pass = 0;
  const systems: string[] = [];
  const toolsSeen: string[][] = [];
  const stream = async function* (_messages: unknown[], system: string, options: Record<string, unknown>): AsyncGenerator<ProviderDelta> {
    pass += 1;
    systems.push(system);
    toolsSeen.push(((options.tools as Array<{ function: { name: string } }> | undefined) ?? []).map((tool) => tool.function.name));
    if (pass === 1) {
      yield { toolCalls: calls.map((args, index) => ({ index, id: `c${index + 1}`, function: { name: CHECK_HOMEWORK_TOOL, arguments: JSON.stringify(args) } })), finishReason: "tool_calls" };
      return;
    }
    yield { text: "I checked it.", finishReason: "stop" };
  };
  for await (const event of streamWithStudyTools({
    // A real answer always has a time budget (the tool loop hands a call 0 ms only when there is none); a budget of 0 is "pending at once".
    stream, messages: HOMEWORK_MESSAGES, system: "Teach.", options: { timeoutMs: STUDY_JOB_BUDGET_MS }, search: session, log: () => {},
  })) events.push(event);
  return { events, toolsSeen };
}

test("inside the study stream: running, then the whole list, with no status kind and no tool name for the learner", async () => {
  const jobs = fakeJobs({ onPoll: (id, _count, store) => store.set(id, { status: "succeeded", result: { batchCheck: WHOLE } }) });
  const { events } = await drive(make({}, jobs).session);
  const sent = events.filter((event) => event.homeworkCheck).map((event) => event.homeworkCheck!);
  assert.deepEqual(sent.map((event) => event.status), ["running", "done"]);
  assert.equal(events.some((event) => event.teacherTool), false, "the status line is the homeworkCheck event itself");
  assert.equal(events.some((event) => event.offer || event.followUp), false);
  assert.equal(JSON.stringify(events.filter((event) => !event.homeworkCheck)).includes("check_homework"), false);
});

test("inside the study stream: pending, and a refusal that clears the running line with failed", async () => {
  const pending = await drive(make({}, fakeJobs()).session);
  assert.deepEqual(pending.events.filter((event) => event.homeworkCheck).map((event) => event.homeworkCheck!.status), ["running", "pending"]);

  const refused = await drive(make({}, fakeJobs({ submitResponse: () => ({ statusCode: 429, data: { reason: "quota_exhausted" } }) })).session);
  assert.deepEqual(refused.events.filter((event) => event.homeworkCheck).map((event) => event.homeworkCheck), [{ status: "running" }, { status: "failed" }]);
  assert.equal(refused.events.at(-1)?.finishReason ?? "stop", "stop", "the answer still finishes");

  const noArgs = await drive(make({}, fakeJobs()).session, { chapter: "x" });
  assert.deepEqual(noArgs.events.filter((event) => event.homeworkCheck).map((event) => event.homeworkCheck), [{ status: "running" }, { status: "failed" }]);
});

const collected = (events: NormalizedStreamDelta[]) => collectStudyStream((async function* () { yield* events; })(), () => {});
const homeworkEvents = (events: NormalizedStreamDelta[]) => events.filter((event) => event.homeworkCheck).map((event) => event.homeworkCheck!);

test("review fix 1: a second call that is refused leaves the first call's list or job id in place (stream and stored result)", async () => {
  // First call finishes with a list, second is refused (limit_reached): the page never sees done then failed.
  const doneJobs = fakeJobs({ onPoll: (id, _count, store) => store.set(id, { status: "succeeded", result: { batchCheck: WHOLE } }) });
  const done = await drive(make({}, doneJobs).session, {}, [{}, {}]);
  assert.deepEqual(homeworkEvents(done.events).map((event) => event.status), ["running", "done"], "no second running, no failed after done");
  assert.equal((await collected(done.events)).homeworkCheck?.status, "done");
  assert.equal(doneJobs.submits.length, 1);

  // Same with a job that is still running: pending with its id survives.
  const pendingJobs = fakeJobs();
  const pending = await drive(make({}, pendingJobs).session, {}, [{}, {}]);
  assert.deepEqual(homeworkEvents(pending.events), [{ status: "running" }, { status: "pending", jobId: pendingJobs.submits[0].jobId }]);
  assert.deepEqual((await collected(pending.events)).homeworkCheck, { status: "pending", jobId: pendingJobs.submits[0].jobId });

  // A refusal that comes first (bad arguments) does not use the call; the valid call after it still runs and is what is kept.
  const lateJobs = fakeJobs({ onPoll: (id, _count, store) => store.set(id, { status: "succeeded", result: { batchCheck: WHOLE } }) });
  const late = await drive(make({}, lateJobs).session, {}, [{ chapter: "x" }, {}]);
  assert.deepEqual(homeworkEvents(late.events).map((event) => event.status), ["running", "failed", "running", "done"]);
  assert.equal((await collected(late.events)).homeworkCheck?.status, "done", "an earlier failed never beats a later list");
});

test("review fix 1: the only call refused closes the status line with failed", async () => {
  for (const bad of [{ chapter: "x" }, { subject: "math", extra: 1 }]) {
    const jobs = fakeJobs();
    const { events } = await drive(make({}, jobs).session, bad);
    assert.deepEqual(homeworkEvents(events), [{ status: "running" }, { status: "failed" }]);
    assert.equal(jobs.submits.length, 0);
    assert.deepEqual((await collected(events)).homeworkCheck, { status: "failed" });
  }
  // Two refused calls: each closes the line it opened, and the stored state is failed.
  const twice = await drive(make({}, fakeJobs()).session, {}, [{ chapter: "x" }, { chapter: "y" }]);
  assert.deepEqual(homeworkEvents(twice.events), [{ status: "running" }, { status: "failed" }, { status: "running" }, { status: "failed" }]);
  assert.deepEqual((await collected(twice.events)).homeworkCheck, { status: "failed" });
});

test("review fix 1: collectStudyStream keeps the better state: done over pending over failed, a later failed never replaces", async () => {
  const id = "11111111-1111-5111-8111-111111111111";
  const other = "22222222-2222-5222-8222-222222222222";
  const done = { status: "done" as const, jobId: id, result: homeworkResultFrom(WHOLE)! };
  const pending = { status: "pending" as const, jobId: id };
  const failed = { status: "failed" as const };
  const keep = async (...checks: Array<NonNullable<NormalizedStreamDelta["homeworkCheck"]>>) =>
    (await collectStudyStream((async function* () { yield { text: "A." }; for (const homeworkCheck of checks) yield { homeworkCheck }; yield { finishReason: "stop" }; })(), () => {})).homeworkCheck;
  assert.deepEqual(await keep(done, failed), storedHomeworkCheckFrom(done));
  assert.deepEqual(await keep(pending, failed), pending);
  assert.deepEqual(await keep(failed, pending), pending);
  assert.deepEqual(await keep(failed, done), storedHomeworkCheckFrom(done));
  assert.deepEqual(await keep(pending, done), storedHomeworkCheckFrom(done), "done over pending");
  assert.deepEqual(await keep(done, pending), storedHomeworkCheckFrom(done), "done is not replaced by a job id");
  assert.deepEqual(await keep(pending, { status: "pending", jobId: other }), { status: "pending", jobId: other }, "equal rank: the later one");
  assert.deepEqual(await keep(failed, failed), failed);
});

// ---------- the loader: the tool belongs to the photos' turn alone ----------

const secret = "offline-test-secret-not-a-real-key";
function loaderFor(features: Record<string, boolean> | "fail", over: { env?: Record<string, unknown>; mode?: string; jobs?: HomeworkJobs | null; wait?: number } = {}) {
  const jobsApi = over.jobs === undefined ? fakeJobs().api : over.jobs;
  return createStudentPlanLoader({
    env: { STUDENT_PLAN_ENABLED: "true", STUDY_DB: {} as never, SUPABASE_SECRET_KEY: secret, STUDY_JOBS: { send: async () => {} }, ...over.env } as never,
    store: { getPlan: async () => ({ profile: null, exams: [], tasks: [] }) } as never,
    loadFeatures: async () => { if (features === "fail") throw new Error("down"); return features; },
    getMode: (async () => over.mode ?? "subscriptions") as never,
    learningStore: () => ({ readPage: async () => [] }),
    learningService: () => ({ call: async () => ({}) }),
    homeworkJobs: () => jobsApi,
    homeworkPollMs: 1,
    ...(over.wait ? { homeworkWaitMs: over.wait } : {}),
    log: () => {},
  });
}
const loaderInput = (extra: Partial<StudentPlanLoaderInput> = {}): StudentPlanLoaderInput => ({
  client: {} as never, user: { id: USER }, teacherTurn: true, classmateTurn: false, memoryToolsAllowed: true, generate: true, reference: true,
  mode: "solve", phase: "default", timeZone: ZONE, now: NOW, locale: "en", subject: "math", messages: HOMEWORK_MESSAGES, homeworkTurn: true, ...extra,
});

test("the loader gives the photos' turn the homework check and nothing else from the teacher's tools", async () => {
  const turn = (await loaderFor({ batchCheck: true, aiCardGeneration: true, longTermReport: true })(loaderInput()))!;
  assert.deepEqual(names(turn.homeworkTools!), ["check_homework"]);
  assert.equal(turn.homeworkRules, HOMEWORK_TOOL_RULES);
  assert.equal(turn.teacherTools, undefined, "no other teacher tool on a turn with photos");
  assert.equal(turn.teacherConsent, undefined);
  assert.equal(turn.teacherExplain, undefined);
  assert.equal(turn.teacherToolRules, undefined);
  // The teacher's other tools keep their text-only turns and never carry the homework tool.
  const textTurn = (await loaderFor({ batchCheck: true, aiCardGeneration: true })(loaderInput({ homeworkTurn: false, soloTeacher: true, messages: [{ role: "user", content: "hi" }] })))!;
  assert.equal(textTurn.homeworkTools, undefined);
  assert.equal(names(textTurn.teacherTools!).includes("check_homework"), false);
});

test("the loader gates the homework check: feature, product mode, lookup, queue, teammates and modes", async () => {
  const yes = { batchCheck: true };
  assert.equal((await loaderFor({})(loaderInput()))?.homeworkTools, undefined, "no batchCheck feature: not offered, the teacher just teaches");
  assert.equal((await loaderFor("fail")(loaderInput()))?.homeworkTools, undefined, "a failed lookup means no tool");
  assert.deepEqual(names((await loaderFor({}, { mode: PRODUCT_MODES.allFree })(loaderInput()))!.homeworkTools!), ["check_homework"], "all-free mode follows the batch check's branch");
  assert.equal((await loaderFor(yes, { jobs: null })(loaderInput()))?.homeworkTools, undefined, "no queue binding: no tool");
  assert.equal((await loaderFor(yes)(loaderInput({ homeworkTurn: false })))?.homeworkTools, undefined);
  assert.equal((await loaderFor(yes)(loaderInput({ homeworkTurn: undefined })))?.homeworkTools, undefined);
  assert.equal((await loaderFor(yes)(loaderInput({ memoryToolsAllowed: false })))?.homeworkTools, undefined);
  assert.equal((await loaderFor(yes)(loaderInput({ mode: "explain" })))?.homeworkTools, undefined);
  assert.equal((await loaderFor(yes)(loaderInput({ mode: "batch_check" })))?.homeworkTools, undefined);
  // A teammate or classmate turn never gets it, even if a caller set the flag.
  assert.equal((await loaderFor(yes)(loaderInput({ teacherTurn: false, classmateTurn: true })))?.homeworkTools, undefined);
  assert.equal((await loaderFor(yes)(loaderInput({ messages: [{ role: "user", content: "hi" }] })))?.homeworkTools, undefined, "no photos in the message");
  assert.equal((await loaderFor(yes)(loaderInput({ reference: false }))), null);
  // With the real job adapter the tool needs the queue binding, like card and practice generation.
  const noQueue = createStudentPlanLoader({
    env: { STUDENT_PLAN_ENABLED: "true", STUDY_DB: {} as never, SUPABASE_SECRET_KEY: secret } as never,
    store: { getPlan: async () => ({ profile: null, exams: [], tasks: [] }) } as never,
    loadFeatures: async () => yes, getMode: (async () => "subscriptions") as never, log: () => {},
  });
  assert.equal((await noQueue(loaderInput()))?.homeworkTools, undefined);
});

// ---------- the real answer handler ----------

function handlerFixture(over: { onTeacherEvent?: boolean; replyJobWorker?: boolean; teammate?: boolean; jobs?: ReturnType<typeof fakeJobs> } = {}) {
  const inputs: StudentPlanLoaderInput[] = [];
  const requests: any[] = [];
  const events: NormalizedStreamDelta[] = [];
  const jobs = over.jobs ?? fakeJobs({ onPoll: (id, _count, store) => store.set(id, { status: "succeeded", result: { batchCheck: WHOLE } }) });
  const env = { DEEPSEEK_API_KEY: "offline", STUDENT_PLAN_ENABLED: "true", STUDY_DB: {} as never, SUPABASE_SECRET_KEY: secret };
  const loader = loaderFor({ batchCheck: true }, { jobs: jobs.api });
  const handler = createAskClaudeHandler({
    env, getClient: () => ({}) as never, requireUser: async () => ({ id: USER }), unlimitedMode: true,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    loadPromptMemories: async () => null, loadSearchTools: async () => null, loadHistoryTools: () => null,
    loadStudentPlan: async (input: StudentPlanLoaderInput) => { inputs.push(input); return loader(input); },
    // The reply task's worker is the default; a live stream (events and visible text) is optional, a queue has neither.
    ...(over.replyJobWorker === false ? {} : { replyJobWorker: true }),
    // The reply task's worker runs with STUDY_JOB_BUDGET_MS (the handler's own default is the 26 s synchronous budget).
    timeBudgetMs: STUDY_JOB_BUDGET_MS,
    ...(over.onTeacherEvent === false ? {} : { onTeacherEvent: async (delta: NormalizedStreamDelta) => { events.push(delta); }, onVisibleDelta: async () => {} }),
    fetchImpl: async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      requests.push(request);
      const sse = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: "offline", choices: [{ delta, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 100, completion_tokens: 20 } } : {}) })}\n\n`;
      const wire = requests.length === 1
        ? sse({ tool_calls: [{ index: 0, id: "hw", type: "function", function: { name: CHECK_HOMEWORK_TOOL, arguments: "{}" } }] }, "tool_calls") + "data: [DONE]\n\n"
        : sse({ content: "Two questions look off." }) + sse({}, "stop") + "data: [DONE]\n\n";
      return new Response(wire, { headers: { "Content-Type": "text/event-stream" } });
    },
  } as never);
  const send = (messages: unknown[], extra: Record<string, unknown> = {}) => handler({
    httpMethod: "POST", headers: {},
    body: JSON.stringify({ subject: "math", mode: "solve", stream: true, messages, ...extra }),
  } as never);
  return { inputs, requests, events, jobs, send };
}

test("the real answer handler offers the homework check on a photos' turn with live events, calls it, and the answer finishes", async () => {
  const f = handlerFixture();
  const response = await f.send(HOMEWORK_MESSAGES) as { statusCode: number; body: string };
  assert.equal(response.statusCode, 200);
  assert.equal(f.inputs[0].homeworkTurn, true);
  assert.equal(f.inputs[0].soloTeacher, false);
  const offered = f.requests[0].tools.map((tool: any) => tool.function.name);
  assert.ok(offered.includes("check_homework"));
  assert.deepEqual(offered.filter((name: string) => /^(insight_|generate_|shelf_|notebook_|check_explanation|present_choices)/.test(name)), [], "no other teacher tool on a photos' turn");
  assert.match(f.requests[0].messages[0].content, /## Checking homework photos/);
  assert.equal(f.jobs.submits.length, 1);
  assert.deepEqual(f.events.filter((event) => event.homeworkCheck).map((event) => event.homeworkCheck!.status), ["running", "done"]);
  assert.match(JSON.stringify(f.requests[1].messages), /status\\":\\"done/, "the continuation carries the short list");
  // H4b: the live events are not the only copy; the answer's result carries the last state, whole and in stored form.
  const body = JSON.parse(response.body);
  assert.deepEqual(body.homeworkCheck, { status: "done", jobId: f.jobs.submits[0].jobId, result: homeworkResultFrom(WHOLE) });
  assert.deepEqual(body.homeworkCheck, storedHomeworkCheckFrom(body.homeworkCheck));
});

test("H4b: a queued turn has no live events at all and is still offered the tool; its result carries the check (done, and pending on a timeout)", async () => {
  const queued = handlerFixture({ onTeacherEvent: false });
  const response = await queued.send(HOMEWORK_MESSAGES) as { statusCode: number; body: string };
  assert.equal(response.statusCode, 200);
  assert.equal(queued.inputs[0].homeworkTurn, true, "the signal is the reply task's worker, not a live channel");
  assert.ok(queued.requests[0].tools.map((tool: any) => tool.function.name).includes("check_homework"));
  assert.equal(queued.jobs.submits.length, 1);
  assert.deepEqual(JSON.parse(response.body).homeworkCheck, { status: "done", jobId: queued.jobs.submits[0].jobId, result: homeworkResultFrom(WHOLE) });

  // The job is not done in time (the loader waits 5 ms here): the result carries pending with the job id, never running.
  const slow = handlerFixture({ onTeacherEvent: false, jobs: fakeJobs() });
  const late = JSON.parse((await slow.send(HOMEWORK_MESSAGES) as { body: string }).body);
  assert.deepEqual(late.homeworkCheck, { status: "pending", jobId: slow.jobs.submits[0].jobId });
  assert.doesNotMatch(JSON.stringify(late), /running/);

  // A refusal is a failed check, which is kept too: the learner then sees no list and the teacher has already said why.
  const refused = handlerFixture({ onTeacherEvent: false, jobs: fakeJobs({ submitResponse: () => ({ statusCode: 429, data: { reason: "quota_exhausted" } }) }) });
  assert.deepEqual(JSON.parse((await refused.send(HOMEWORK_MESSAGES) as { body: string }).body).homeworkCheck, { status: "failed" });
});

test("the real answer handler does not offer it outside a reply task's worker, without photos, or to a teammate; a turn that did not call it has no check", async () => {
  // A plain request (the synchronous direct path) has no task to keep a pending job id in: live events do not change that.
  for (const live of [true, false]) {
    const plain = handlerFixture({ replyJobWorker: false, onTeacherEvent: live });
    await plain.send(HOMEWORK_MESSAGES);
    assert.equal(plain.inputs[0].homeworkTurn, false, `live=${live}: not in a reply task's worker`);
    assert.equal(JSON.stringify(plain.requests[0].tools ?? []).includes("check_homework"), false);
    assert.equal(plain.jobs.submits.length, 0);
  }

  const textOnly = handlerFixture();
  await textOnly.send([{ role: "user", content: "Is 7 prime?" }]);
  assert.equal(textOnly.inputs[0].homeworkTurn, false);
  assert.equal(textOnly.inputs[0].soloTeacher, true);
  assert.equal(JSON.stringify(textOnly.requests[0].tools ?? []).includes("check_homework"), false);

  // The teacher on the teammates page and a classmate are teammate turns: no homework check, even with photos and the worker's signal.
  for (const id of ["teacher", "mate-0000a001"]) {
    const teammate = handlerFixture();
    const response = await teammate.send(HOMEWORK_MESSAGES, { mode: "chat", subject: "general", teammate: { version: 1, id } }) as { statusCode: number; body: string };
    if (id === "teacher") assert.equal(response.statusCode, 200, id);
    assert.equal(teammate.inputs[0].homeworkTurn, false, `${id}: a teammate turn never gets the tool`);
    assert.equal(JSON.stringify(teammate.requests[0].tools ?? []).includes("check_homework"), false, id);
    assert.equal(teammate.jobs.submits.length, 0, id);
  }

  // The tool is offered but the model answers without calling it: the result has no such field.
  const requests: any[] = [];
  const quiet = createAskClaudeHandler({
    env: { DEEPSEEK_API_KEY: "offline", STUDENT_PLAN_ENABLED: "true", STUDY_DB: {} as never, SUPABASE_SECRET_KEY: secret },
    getClient: () => ({}) as never, requireUser: async () => ({ id: USER }), unlimitedMode: true,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    loadPromptMemories: async () => null, loadSearchTools: async () => null, loadHistoryTools: () => null,
    loadStudentPlan: loaderFor({ batchCheck: true }, { jobs: fakeJobs().api }), replyJobWorker: true,
    fetchImpl: async (_url: unknown, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)));
      const wire = `data: ${JSON.stringify({ id: "offline", choices: [{ delta: { content: "This one step is fine." }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\ndata: [DONE]\n\n`;
      return new Response(wire, { headers: { "Content-Type": "text/event-stream" } });
    },
  } as never);
  const answered = await quiet({ httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "math", mode: "solve", stream: true, messages: HOMEWORK_MESSAGES }) } as never) as { statusCode: number; body: string };
  assert.equal(answered.statusCode, 200);
  assert.ok(requests[0].tools.map((tool: any) => tool.function.name).includes("check_homework"), "offered");
  assert.equal("homeworkCheck" in JSON.parse(answered.body), false, "never called: no field");
});

// ---------- the reply task: the tool runs inside the real worker, queued or live ----------

const JOB = "11111111-1111-4111-8111-111111111111";

/** The real study reply task handlers over the job database double. `live` turns the durable stream switch on (the default is off, as in production). */
function taskFixture(options: { live?: boolean; callTool?: boolean; jobs?: ReturnType<typeof fakeJobs>; wait?: number } = {}) {
  const db = studyJobDatabase();
  const jobs = options.jobs ?? fakeJobs({ onPoll: (id, _count, store) => store.set(id, { status: "succeeded", result: { batchCheck: WHOLE } }) });
  const inputs: StudentPlanLoaderInput[] = [];
  const requests: any[] = [];
  const tracked: Promise<void>[] = [];
  const env = { DEEPSEEK_API_KEY: "offline", STUDENT_PLAN_ENABLED: "true", STUDY_DB: {} as never, SUPABASE_SECRET_KEY: secret };
  const loader = loaderFor({ batchCheck: true }, { jobs: jobs.api, ...(options.wait ? { wait: options.wait } : {}) });
  const runtime = queueRuntimeEnv({ ASSETS: { fetch: async () => new Response() }, ...(options.live ? { STUDY_DURABLE_STREAM_ENABLED: "1" } : {}) } as never);
  const handlers = createStudyJobHandlers({
    getClient: () => db.client, requireUser: async () => ({ id: USER }), env: runtime,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {}, assertActive: async () => {},
    fetchImpl: queueFetch({ ASSETS: { fetch: async () => new Response() }, STUDY_JOBS: { send: async () => {} } } as never),
    makeAnswer: (answerOptions: any) => createAskClaudeHandler({ ...answerOptions, env, now: () => NOW.getTime(),
      getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
      loadPromptMemories: async () => null, loadSearchTools: async () => null, loadHistoryTools: () => null,
      loadStudentPlan: async (input: StudentPlanLoaderInput) => { inputs.push(input); return loader(input); },
      tokenPricingForModel: () => ({ provider: "deepseek", model: "deepseek-flash",
        rates: { inputPerToken: 1 / 24000, cachedInputPerToken: 1 / 24000, outputPerToken: 1 / 24000, reasoningPerToken: 1 / 24000, imagePerToken: 1 / 24000 },
        imageTokenReservePerImage: 4096, maxCompletionTokens: 384000 }),
      fetchImpl: async (_url: unknown, init: RequestInit) => {
        const request = JSON.parse(String(init.body)); requests.push(request);
        const sse = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: "offline", choices: [{ delta, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 400, completion_tokens: 80 } } : {}) })}\n\n`;
        const wire = requests.length === 1 && options.callTool !== false
          ? sse({ tool_calls: [{ index: 0, id: "hw", type: "function", function: { name: CHECK_HOMEWORK_TOOL, arguments: "{}" } }] }, "tool_calls") + "data: [DONE]\n\n"
          : sse({ content: "Two questions look off." }) + sse({}, "stop") + "data: [DONE]\n\n";
        return new Response(wire, { headers: { "Content-Type": "text/event-stream" } });
      },
    } as any),
  } as any);
  const submit = () => handlers.submit({ httpMethod: "POST", body: JSON.stringify({ jobId: JOB, subject: "math", mode: "solve", durable: true, stream: true, messages: HOMEWORK_MESSAGES }) });
  const runWorker = () => handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": runtime.STUDY_WORKER_SECRET }, body: JSON.stringify({ jobId: JOB }) });
  const status = async () => JSON.parse((await handlers.status({ httpMethod: "GET", queryStringParameters: { jobId: JOB } })).body);
  const stream = async () => {
    const response = await handlers.stream({ httpMethod: "GET", queryStringParameters: { jobId: JOB }, trackExecution: (p: Promise<void>) => { tracked.push(p); } });
    const events = new SseParser().push(await new Response(response.body).text()).map(decodeStudyStreamEvent);
    await Promise.all(tracked);
    return { response, events };
  };
  return { db, jobs, inputs, requests, submit, runWorker, status, stream };
}

test("a durable image job streams the homework check events to the learner, and also keeps the last state in the stored result (H4b)", async () => {
  const f = taskFixture({ live: true });
  const submitted = await f.submit();
  assert.equal(submitted.statusCode, 202);
  const { response, events } = await f.stream();
  assert.equal(response.statusCode, 200);
  assert.equal(f.inputs[0].homeworkTurn, true);
  assert.deepEqual(events.filter((event) => event?.event === "homeworkCheck").map((event) => (event as { data: { status: string } }).data.status), ["running", "done"], "the live events are unchanged");
  assert.equal(events.at(-1)?.event, "done");
  const row = f.db.rows.get(JOB);
  assert.equal(row.status, "succeeded");
  assert.equal(row.progress_text, "Two questions look off.", "never in the visible progress");
  const expected = { status: "done", jobId: f.jobs.submits[0].jobId, result: homeworkResultFrom(WHOLE) };
  assert.deepEqual(row.parsed_result.homeworkCheck, expected, "the receipt keeps the last state, whole");
  assert.deepEqual(JSON.parse(row.response.body).homeworkCheck, expected);
  assert.deepEqual((events.at(-1) as { data: { result: { homeworkCheck: unknown } } }).data.result.homeworkCheck, expected, "the stream's final result has it too");
  assert.doesNotMatch(JSON.stringify({ progress: row.progress_text, parsed: row.parsed_result, response: row.response }), /running|check_homework/);
  assert.equal(f.jobs.submits.length, 1);
  const persisted = f.db.calls.filter((call) => call.name === "persist_study_reply_provider_result");
  assert.equal(persisted.length, 1);
  assert.deepEqual(persisted[0].args.p_parsed_result.homeworkCheck, expected);
});

test("H4b: with the live stream switch off the task is queued, there is no event channel, and the check still reaches the status endpoint", async () => {
  const f = taskFixture({ live: false });
  const submitted = await f.submit();
  assert.equal(submitted.statusCode, 202);
  assert.notEqual(JSON.parse(submitted.body).transport, "stream");
  assert.equal(f.db.rows.get(JOB).request_payload.deliveryMode, undefined, "queued delivery, not durable_stream");
  const ran = await f.runWorker();
  assert.equal(ran.statusCode, 202);
  assert.equal(f.inputs[0].homeworkTurn, true, "the worker is the signal, not a live channel");
  assert.equal(f.jobs.submits.length, 1);
  const expected = { status: "done", jobId: f.jobs.submits[0].jobId, result: homeworkResultFrom(WHOLE) };
  const row = f.db.rows.get(JOB);
  assert.deepEqual(row.parsed_result.homeworkCheck, expected);
  assert.deepEqual(row.parsed_result.homeworkCheck, storedHomeworkCheckFrom(row.parsed_result.homeworkCheck));
  assert.doesNotMatch(JSON.stringify(row.parsed_result), /running/);

  // The status endpoint (what a polling or reconnecting client reads) hands it back as it is.
  const polled = await f.status();
  assert.equal(polled.status, "succeeded");
  assert.deepEqual(JSON.parse(polled.response.body).homeworkCheck, expected);
  assert.equal(JSON.parse(polled.response.body).content[0].text, "Two questions look off.");

  // A receipt whose response was not written yet is rebuilt from the stored result, and reads the check back in its canonical form.
  row.response = null;
  assert.deepEqual(JSON.parse((await f.status()).response.body).homeworkCheck, expected);
  row.parsed_result.homeworkCheck = { ...expected, result: { ...expected.result, complete: false, unreadable: [] } };
  assert.equal("homeworkCheck" in JSON.parse((await f.status()).response.body), false, "a half list is never handed back");
  row.parsed_result.homeworkCheck = { status: "running" };
  assert.equal("homeworkCheck" in JSON.parse((await f.status()).response.body), false, "running is never handed back");
});

test("H4b: a job that is not ready in time is stored as pending with its id; a turn that never called the tool stores nothing", async () => {
  const slow = taskFixture({ live: false, jobs: fakeJobs(), wait: 20 });
  await slow.submit();
  await slow.runWorker();
  const pending = { status: "pending", jobId: slow.jobs.submits[0].jobId };
  assert.deepEqual(slow.db.rows.get(JOB).parsed_result.homeworkCheck, pending);
  assert.deepEqual(JSON.parse((await slow.status()).response.body).homeworkCheck, pending);
  assert.doesNotMatch(JSON.stringify(slow.db.rows.get(JOB).parsed_result), /running/);

  const quiet = taskFixture({ live: false, callTool: false });
  await quiet.submit();
  await quiet.runWorker();
  assert.equal(quiet.jobs.submits.length, 0);
  assert.equal(quiet.db.rows.get(JOB).status, "succeeded");
  assert.equal("homeworkCheck" in quiet.db.rows.get(JOB).parsed_result, false);
  assert.equal("homeworkCheck" in JSON.parse((await quiet.status()).response.body), false);
});

test("H4b: the wait fits the reply task's budget; it shrinks, down to pending at once, when the answer has little time left", async () => {
  assert.equal(STUDY_JOB_BUDGET_MS, 12 * 60_000);
  assert.ok(HOMEWORK_TOOL_WAIT_MS + HOMEWORK_ANSWER_RESERVE_MS < STUDY_JOB_BUDGET_MS / 4, "the wait and the reserve are a small part of the budget");
  const run = async (timeoutMs: number) => {
    const { session, time, jobs } = make({}, fakeJobs());
    const outcome = await session.execute({ id: "c1", name: CHECK_HOMEWORK_TOOL, arguments: "{}" }, { signal: new AbortController().signal, timeoutMs });
    return { outcome, waited: time.clock(), jobs };
  };
  // Plenty of time left: the full 45 seconds.
  const full = await run(STUDY_JOB_BUDGET_MS);
  assert.equal(full.outcome.forModel.status, "pending");
  assert.ok(full.waited >= HOMEWORK_TOOL_WAIT_MS - 1 && full.waited <= HOMEWORK_TOOL_WAIT_MS);
  // Less than wait + reserve left: only what is beyond the reserve.
  const shrunk = await run(HOMEWORK_ANSWER_RESERVE_MS + 10_000);
  assert.equal(shrunk.outcome.forModel.status, "pending");
  assert.ok(shrunk.waited <= 10_000 && shrunk.waited >= 9_999, `waited ${shrunk.waited}ms`);
  // Not even the reserve left: the job is still submitted (its id is what pending needs), and the answer is not made to wait.
  const none = await run(HOMEWORK_ANSWER_RESERVE_MS - 1);
  assert.equal(none.waited, 0);
  assert.equal(none.jobs.submits.length, 1);
  assert.deepEqual(none.outcome.metadata!.homeworkCheck, { status: "pending", jobId: none.jobs.submits[0].jobId });
});

// ---------- the job adapter: the real batch check handlers ----------

test("withJobId puts the id on the batch check insert and nowhere else", async () => {
  const seen: Array<{ table: string; row: unknown }> = [];
  const client = {
    marker: "kept",
    rpc: async (name: string) => ({ name }),
    from(table: string) {
      return { insert(row: unknown) { seen.push({ table, row }); return { select: () => ({ maybeSingle: async () => ({ data: { id: "x" }, error: null }) }) }; }, select: () => ({ table }) };
    },
  };
  const wrapped = withJobId(client as unknown as SupabaseClient, "id-1") as unknown as typeof client;
  assert.equal(wrapped.marker, "kept");
  assert.deepEqual(await wrapped.rpc("finalize"), { name: "finalize" });
  wrapped.from("batch_check_jobs").insert({ user_id: "u" });
  wrapped.from("practice_jobs").insert({ user_id: "u" });
  assert.deepEqual(seen, [{ table: "batch_check_jobs", row: { user_id: "u", id: "id-1" } }, { table: "practice_jobs", row: { user_id: "u" } }]);
  assert.deepEqual(wrapped.from("batch_check_jobs").select(), { table: "batch_check_jobs" });
});

function batchClient() {
  const rows = new Map<string, Record<string, unknown>>();
  const inserts: Array<Record<string, unknown>> = [];
  const client = {
    rpc: async () => ({ data: null, error: null }),
    from(table: string) {
      assert.equal(table, "batch_check_jobs");
      let filterId: string | undefined;
      const q: any = {
        select: () => q,
        eq: (key: string, value: string) => { if (key === "id") filterId = value; return q; },
        maybeSingle: async () => ({ data: filterId ? rows.get(filterId) ?? null : null, error: null }),
        insert: (row: Record<string, unknown>) => {
          inserts.push(row);
          const id = String(row.id);
          if (rows.has(id)) return { select: () => ({ maybeSingle: async () => ({ data: null, error: { code: "23505", message: "duplicate" } }) }) };
          rows.set(id, { ...row, attempt_count: 0 });
          return { select: () => ({ maybeSingle: async () => ({ data: { id }, error: null }) }) };
        },
        update: () => ({ eq: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }) }),
      };
      return q;
    },
  };
  return { client, rows, inserts };
}

test("the real batch check handlers: submit stores the job under the given id, status reads it back, and a taken id is not charged", async () => {
  const { client, rows, inserts } = batchClient();
  const triggers: unknown[] = [];
  const env = { DEEPSEEK_API_KEY: "offline", UNLIMITED_MODE: "true", CONTEXT: "dev", STUDY_JOBS: { send: async () => {} } };
  const jobs = createHomeworkJobs({
    env: env as never, client: client as unknown as SupabaseClient, user: { id: USER }, locale: "en",
    fetchImpl: (async (...args: unknown[]) => { triggers.push(args); return new Response("{}", { status: 202 }); }) as typeof fetch,
  });
  const id = "22222222-2222-5222-8222-222222222222";
  assert.equal((await jobs.status(id)).statusCode, 404);
  const body = { subject: "math", mode: "batch_check", messages: [{ role: "user", content: [photo(PHOTO_A)] }] };
  const first = await jobs.submit(body, id);
  assert.equal(first.statusCode, 200);
  assert.equal(first.data.jobId, id);
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].id, id);
  assert.equal(inserts[0].user_id, USER);
  assert.equal((inserts[0].request_payload as { replyLocale: string }).replyLocale, "en");
  assert.equal(inserts[0].reservation_key, null, "unlimited mode reserves nothing; the paid path is the batch check's own");
  assert.equal(triggers.length, 1);
  assert.equal(rows.has(id), true);

  rows.set(id, { ...rows.get(id)!, status: "succeeded", result: { batchCheck: WHOLE }, billing_operation_id: null, parsed_result: null });
  const status = await jobs.status(id);
  assert.equal(status.statusCode, 200);
  assert.equal(status.data.status, "succeeded");
  assert.deepEqual((status.data.result as { batchCheck: unknown }).batchCheck, WHOLE);

  // The same id again: the database refuses the insert, the handler fails the submit (and, when it holds one, releases its reservation).
  const again = await jobs.submit(body, id);
  assert.notEqual(again.statusCode, 200);
  assert.equal(inserts.length, 2);
  assert.equal(triggers.length, 1, "no second worker for a taken id");
});
