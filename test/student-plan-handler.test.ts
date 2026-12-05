import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createTestD1 } from "./support-d1.ts";
import worker from "../cloudflare/worker.ts";
import { API_ROUTES } from "../cloudflare/api/routes.ts";
import { createStudentPlanHandler } from "../cloudflare/api/handlers/student-plan.ts";
import { StudentPlanStoreError, type StudentPlanStore } from "../cloudflare/api/studentPlan/store.ts";
import { SMALL_REQUEST_MAX_BYTES } from "../cloudflare/api/requestBody.ts";
import { STUDENT_PLAN_LIMITS } from "../shared/studentPlan.ts";
import { studentPlanServerCopy } from "../shared/copy/studentPlan.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";

// POST /api/student-plan (docs/STUDENT_ECOSYSTEM_PLAN.md S2): switch, actions, status codes, body limit, secrets.

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const MIGRATIONS = ["0002_study_records", "0003_notebook_study_settings", "0004_study_conversations", "0005_study_mcp",
  "0006_notebook_materials", "0007_notebook_material_recognition", "0008_study_domain_lifecycle", "0015_student_plan"];

async function setup() {
  const d1 = createTestD1();
  for (const name of MIGRATIONS) d1.sqlite.exec(await readFile(new URL(`../d1/${name}.sql`, import.meta.url), "utf8"));
  let user = A;
  let authCalls = 0;
  const handle = createStudentPlanHandler({
    getClient: () => ({}) as never,
    requireUser: async () => { authCalls += 1; return { id: user }; },
  });
  const env = { STUDENT_PLAN_ENABLED: "true", STUDY_DB: d1 } as unknown as CloudflareEnv;
  const post = async (body: unknown, options: { env?: Partial<CloudflareEnv>; method?: string; raw?: string } = {}) => {
    const response = await handle(new Request("https://app.test/api/student-plan", {
      method: options.method ?? "POST", ...(options.method === "GET" ? {} : { body: options.raw ?? JSON.stringify(body) }) }), { ...env, ...options.env } as CloudflareEnv);
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  return { d1, post, as: (id: string) => { user = id; }, authCalls: () => authCalls };
}

const exam = (extra: Record<string, unknown> = {}) => ({ title: "Unit 3 test", subject: "math", examDate: "2026-11-05", ...extra });
const task = (extra: Record<string, unknown> = {}) => ({ kind: "study", title: "Review chapter 5", dueDate: "2026-10-25", ...extra });

test("with the switch off or no database bound the route answers 404 without authenticating or reading the body", async () => {
  const { d1, post, authCalls } = await setup();
  for (const env of [{ STUDENT_PLAN_ENABLED: undefined }, { STUDENT_PLAN_ENABLED: "1" }, { STUDENT_PLAN_ENABLED: "false" }, { STUDY_DB: undefined }]) {
    const response = await post({ action: "get" }, { env: env as Partial<CloudflareEnv> });
    assert.deepEqual([response.status, response.body.reason, response.body.error], [404, "not_found", studentPlanServerCopy.notFound], JSON.stringify(env));
  }
  assert.equal((await post({ action: "addExam", exam: exam() }, { env: { STUDENT_PLAN_ENABLED: undefined } })).status, 404);
  assert.equal((await post(null, { env: { STUDENT_PLAN_ENABLED: undefined }, method: "GET" })).status, 404);
  assert.equal((await post(null, { env: { STUDENT_PLAN_ENABLED: undefined }, raw: "not json" })).status, 404);
  assert.equal(authCalls(), 0);
  assert.equal(Number((d1.sqlite.prepare("SELECT count(*) AS n FROM study_exams").get() as { n: number }).n), 0);
});

test("the route is registered for both URL prefixes and answers 404 through the Worker while closed", async () => {
  const route = API_ROUTES.find((item) => item.name === "student-plan");
  assert.deepEqual(route?.methods, ["POST"]);
  assert.equal(route?.migration, "migrated");
  assert.deepEqual(route?.migratedActions, ["get", "saveProfile", "addExam", "updateExam", "deleteExam", "addTasks", "updateTask", "deleteTask"]);
  assert.equal(typeof route?.handler, "function");
  for (const path of ["/api/student-plan", "/.netlify/functions/student-plan"]) {
    let assetCalls = 0;
    const response = await worker.fetch(new Request(`https://studywam-candidate.example${path}`, { method: "POST", body: JSON.stringify({ action: "get" }) }),
      { ASSETS: { fetch: async () => { assetCalls += 1; return new Response("asset"); } } } as unknown as CloudflareEnv);
    assert.equal(response.status, 404, path);
    assert.deepEqual(await response.json(), { error: studentPlanServerCopy.notFound, reason: "not_found" }, path);
    assert.equal(assetCalls, 0, `${path} must not fall through to the static assets`);
  }
});

test("request shape: POST only, JSON object, known action, 64 KiB body limit, sign-in errors pass through", async () => {
  const { post } = await setup();
  assert.deepEqual(await post(null, { method: "GET" }).then((r) => [r.status, r.body.reason]), [405, "method_not_allowed"]);
  assert.deepEqual(await post(null, { method: "PUT" }).then((r) => [r.status, r.body.reason]), [405, "method_not_allowed"]);
  assert.deepEqual(await post({ action: "drop" }).then((r) => [r.status, r.body.reason]), [400, "unknown_action"]);
  assert.deepEqual(await post({}).then((r) => [r.status, r.body.reason]), [400, "unknown_action"]);
  assert.deepEqual(await post(null, { raw: "not json" }).then((r) => [r.status, r.body.reason]), [400, "invalid_request"]);
  assert.deepEqual(await post([{ action: "get" }]).then((r) => [r.status, r.body.reason]), [400, "invalid_request"]);

  const tooBig = await post({ action: "saveProfile", patch: { goal: "x" }, padding: "p".repeat(70_000) });
  assert.deepEqual([tooBig.status, tooBig.body.reason], [413, "request_body_too_large"]);
  const nearLimit = await post({ action: "saveProfile", patch: { goal: "x" }, padding: "p".repeat(60_000) });
  assert.equal(nearLimit.status, 200, "a body under the limit is read");

  const rejecting = createStudentPlanHandler({ getClient: () => ({}) as never,
    requireUser: async () => { throw Object.assign(new Error("signed out"), { statusCode: 401, reason: "unauthorized" }); } });
  const response = await rejecting(new Request("https://app.test/api/student-plan", { method: "POST", body: "{}" }),
    { STUDENT_PLAN_ENABLED: "true", STUDY_DB: createTestD1() } as unknown as CloudflareEnv);
  assert.deepEqual([response.status, (await response.json() as { reason: string }).reason], [401, "unauthorized"]);
});

test("body limit: a declared or streamed excess is a 413 after sign-in, and the stream is cancelled", async () => {
  let auth = 0;
  const handle = createStudentPlanHandler({ getClient: () => ({}) as never, requireUser: async () => { auth += 1; return { id: A }; } });
  const env = { STUDENT_PLAN_ENABLED: "true", STUDY_DB: createTestD1() } as unknown as CloudflareEnv;
  const url = "https://app.test/api/student-plan";
  const declared = await handle(new Request(url, { method: "POST", headers: { "content-length": String(SMALL_REQUEST_MAX_BYTES + 1) }, body: "{}" }), env);
  assert.equal(declared.status, 413);
  assert.equal((await declared.json() as { reason: string }).reason, "request_body_too_large");
  let cancelled = false;
  const streamed = await handle(new Request(url, { method: "POST", duplex: "half", body: new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(SMALL_REQUEST_MAX_BYTES + 1)); }, cancel() { cancelled = true; } }) } as RequestInit & { duplex: "half" }), env);
  assert.equal(streamed.status, 413);
  assert.equal(cancelled, true);
  assert.equal(auth, 2);
});

test("actions: profile, exams and tasks round trip with the revisions the client sends", async () => {
  const { post } = await setup();
  const empty = await post({ action: "get" });
  assert.deepEqual([empty.status, empty.body.ok, empty.body.profile, empty.body.exams, empty.body.tasks], [200, true, null, [], []]);
  assert.deepEqual(empty.body.limits, STUDENT_PLAN_LIMITS);

  const saved = await post({ action: "saveProfile", patch: { gradeYear: 2, subjects: ["math"], goal: "Reach 90" } });
  assert.deepEqual([saved.status, saved.body.profile.revision, saved.body.profile.editedBy.goal], [200, 1, "user"]);
  assert.equal((await post({ action: "saveProfile", patch: { goal: "no revision" } })).status, 409, "a profile exists, so a missing revision is stale");
  const updated = await post({ action: "saveProfile", patch: { goal: "Reach 95" }, revision: 1 });
  assert.deepEqual([updated.status, updated.body.profile.revision, updated.body.profile.goal], [200, 2, "Reach 95"]);
  assert.deepEqual(await post({ action: "saveProfile", patch: { goal: "old" }, revision: 1 }).then((r) => [r.status, r.body.reason]), [409, "stale_revision"]);

  const added = await post({ action: "addExam", exam: exam() });
  assert.deepEqual([added.status, added.body.exam.title, added.body.exam.createdBy, added.body.exam.revision], [200, "Unit 3 test", "user", 1]);
  const examId = added.body.exam.id as string;
  assert.equal((await post({ action: "updateExam", id: examId, patch: { title: "Unit 3 retest" }, revision: 1 })).body.exam.revision, 2);
  assert.deepEqual(await post({ action: "updateExam", id: examId, patch: { title: "old" }, revision: 1 }).then((r) => [r.status, r.body.reason]), [409, "stale_revision"]);

  const tasks = await post({ action: "addTasks", tasks: [task({ examId }), task({ kind: "homework", title: "Worksheet", dueDate: "2026-10-24", dueTime: "18:00" })] });
  assert.deepEqual([tasks.status, tasks.body.tasks.length, tasks.body.tasks[0].examId], [200, 2, examId]);
  const taskId = tasks.body.tasks[0].id as string;
  const done = await post({ action: "updateTask", id: taskId, patch: { status: "done" }, revision: 1 });
  assert.deepEqual([done.status, done.body.task.status, typeof done.body.task.doneAt], [200, "done", "string"]);

  const plan = await post({ action: "get" });
  assert.deepEqual([plan.body.exams.length, plan.body.tasks.length, plan.body.profile.goal], [1, 2, "Reach 95"]);
  assert.deepEqual(await post({ action: "deleteTask", id: taskId }).then((r) => [r.status, r.body.ok]), [200, true]);
  assert.deepEqual(await post({ action: "deleteTask", id: taskId }).then((r) => [r.status, r.body.reason]), [404, "not_found"]);
  assert.deepEqual(await post({ action: "deleteExam", id: examId }).then((r) => [r.status, r.body.ok]), [200, true]);
  assert.deepEqual(await post({ action: "deleteExam", id: examId }).then((r) => [r.status, r.body.reason]), [404, "not_found"]);
  assert.deepEqual((await post({ action: "get" })).body.tasks.map((item: { examId: string | null }) => item.examId), [null], "the surviving task was unlinked");
});

test("status codes: 400 for bad input, 404 for a missing row, 409 for stale revisions and full quotas", async () => {
  const { post } = await setup();
  const code = async (body: unknown) => { const r = await post(body); return [r.status, r.body.reason]; };
  assert.deepEqual(await code({ action: "addExam", exam: exam({ examDate: "2026-02-30" }) }), [400, "invalid_date"]);
  assert.deepEqual(await code({ action: "addExam", exam: exam({ subject: "数学" }) }), [400, "invalid_subject"]);
  assert.deepEqual(await code({ action: "addExam", exam: exam({ scope: "ask me at kid@example.com" }) }), [400, "sensitive"]);
  assert.deepEqual(await code({ action: "addExam", exam: exam({ title: "x".repeat(81) }) }), [400, "too_long"]);
  assert.deepEqual(await code({ action: "addExam" }), [400, "invalid"]);
  assert.deepEqual(await code({ action: "saveProfile", patch: { gradeYear: 9 } }), [400, "out_of_range"]);
  assert.deepEqual(await code({ action: "saveProfile", patch: { calendarTokenHash: "x" } }), [400, "unknown_field"]);
  assert.deepEqual(await code({ action: "saveProfile" }), [400, "invalid"]);
  assert.deepEqual(await code({ action: "addTasks", tasks: [] }), [400, "invalid_count"]);
  assert.deepEqual(await code({ action: "addTasks", tasks: Array.from({ length: 15 }, () => task()) }), [400, "invalid_count"]);
  assert.deepEqual(await code({ action: "addTasks", tasks: [task({ dueTime: "25:00" })] }), [400, "invalid_time"]);
  assert.deepEqual(await code({ action: "addTasks", tasks: [task({ repeat: "weekly:9" })] }), [400, "invalid_repeat"]);
  assert.deepEqual(await code({ action: "addTasks", tasks: [task({ examId: "missing" })] }), [404, "exam_not_found"]);
  assert.deepEqual(await code({ action: "updateExam", id: "missing", patch: { title: "x" }, revision: 1 }), [404, "not_found"]);
  assert.deepEqual(await code({ action: "updateTask", id: "missing", patch: { title: "x" }, revision: 1 }), [404, "not_found"]);
  // Writes to an existing row must carry a revision; ids must be strings.
  assert.deepEqual(await code({ action: "updateExam", id: "x", patch: { title: "x" } }), [400, "invalid_revision"]);
  assert.deepEqual(await code({ action: "updateTask", id: "x", patch: { title: "x" }, revision: 0 }), [400, "invalid_revision"]);
  assert.deepEqual(await code({ action: "updateTask", id: "x", patch: { title: "x" }, revision: "1" }), [400, "invalid_revision"]);
  assert.deepEqual(await code({ action: "deleteExam" }), [400, "invalid_id"]);
  assert.deepEqual(await code({ action: "deleteTask", id: 7 }), [400, "invalid_id"]);

  for (let i = 0; i < STUDENT_PLAN_LIMITS.openExams; i += 1) assert.equal((await post({ action: "addExam", exam: exam({ title: `Exam ${i}` }) })).status, 200);
  const full = await post({ action: "addExam", exam: exam() });
  assert.deepEqual([full.status, full.body.reason], [409, "limit_reached"]);
  assert.match(full.body.error, /30/);
  assert.match(full.body.error, /考试/, "the message names exams, not tasks");
});

test("the 300-task cap answers 409 with a task message", async () => {
  const { d1, post } = await setup();
  const insert = d1.sqlite.prepare(`INSERT INTO study_tasks (user_id, id, kind, title, due_date, created_by, created_at, updated_at) VALUES (?, ?, 'study', 't', '2026-11-01', 'user', ?, ?)`);
  const stamp = new Date().toISOString();
  for (let i = 0; i < STUDENT_PLAN_LIMITS.openTasks; i += 1) insert.run(A, `seed-${i}`, stamp, stamp);
  const full = await post({ action: "addTasks", tasks: [task()] });
  assert.deepEqual([full.status, full.body.reason], [409, "limit_reached"]);
  assert.match(full.body.error, /300/);
  assert.match(full.body.error, /任务/);
});

test("every action runs as the student: a client-sent actor is ignored and the student's edits are marked as theirs", async () => {
  const { d1, post } = await setup();
  const added = await post({ action: "addExam", actor: "ai", exam: exam() });
  assert.equal(added.body.exam.createdBy, "user");
  assert.equal((await post({ action: "addExam", exam: exam({ createdBy: "ai" }) })).body.reason, "unknown_field");
  assert.equal((await post({ action: "addTasks", actor: "ai", tasks: [task()] })).body.tasks[0].createdBy, "user");
  assert.equal((d1.sqlite.prepare("SELECT count(*) AS n FROM study_exams WHERE created_by = 'ai'").get() as { n: number }).n, 0);
  // Only the student can switch the portrait off and on.
  const off = await post({ action: "saveProfile", patch: { portrait: "Careful learner" } });
  assert.equal(off.body.profile.portrait, "Careful learner");
  const cleared = await post({ action: "saveProfile", patch: { portrait: null }, revision: 1 });
  assert.deepEqual([cleared.body.profile.portrait, cleared.body.profile.portraitDisabled], [null, true]);
  const blocked = await post({ action: "saveProfile", patch: { portrait: "again" }, revision: 2 });
  assert.deepEqual([blocked.status, blocked.body.reason], [400, "portrait_disabled"]);
  const on = await post({ action: "saveProfile", patch: { portraitDisabled: false, portrait: "My words" }, revision: 2 });
  assert.deepEqual([on.status, on.body.profile.portrait, on.body.profile.portraitDisabled], [200, "My words", false]);
});

test("accounts are isolated through the route", async () => {
  const { post, as } = await setup();
  const exam1 = (await post({ action: "addExam", exam: exam() })).body.exam.id as string;
  const task1 = (await post({ action: "addTasks", tasks: [task()] })).body.tasks[0].id as string;
  await post({ action: "saveProfile", patch: { goal: "A's goal" } });
  as(B);
  const seen = (await post({ action: "get" })).body;
  assert.deepEqual([seen.profile, seen.exams, seen.tasks], [null, [], []]);
  assert.equal((await post({ action: "updateExam", id: exam1, patch: { title: "mine now" }, revision: 1 })).status, 404);
  assert.equal((await post({ action: "updateTask", id: task1, patch: { status: "done" }, revision: 1 })).status, 404);
  assert.equal((await post({ action: "deleteExam", id: exam1 })).status, 404);
  assert.equal((await post({ action: "deleteTask", id: task1 })).status, 404);
  assert.equal((await post({ action: "saveProfile", patch: { goal: "B" }, revision: 1 })).status, 409);
  as(A);
  const mine = (await post({ action: "get" })).body;
  assert.deepEqual([mine.profile.goal, mine.exams[0].title, mine.tasks[0].status], ["A's goal", "Unit 3 test", "open"]);
});

test("calendar_token_hash never appears in a response", async () => {
  const { d1, post } = await setup();
  const responses = [await post({ action: "saveProfile", patch: { goal: "g" } })];
  d1.sqlite.prepare("UPDATE student_profile SET calendar_token_hash = 'top-secret-hash' WHERE user_id = ?").run(A);
  responses.push(await post({ action: "get" }), await post({ action: "saveProfile", patch: { goal: "h" }, revision: 1 }));
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.doesNotMatch(JSON.stringify(response.body), /top-secret-hash|calendar/i);
  }
});

test("storage failures and a fenced account answer 503 without leaking details", async () => {
  const { d1, post } = await setup();
  assert.equal((await post({ action: "addExam", exam: exam() })).status, 200);
  d1.sqlite.prepare(`INSERT INTO study_domain_account_fences (user_id, reason, created_at) VALUES (?, 'deleting', ?)`).run(A, new Date().toISOString());
  for (const body of [{ action: "addExam", exam: exam() }, { action: "saveProfile", patch: { goal: "g" } }, { action: "addTasks", tasks: [task()] }]) {
    const response = await post(body);
    assert.deepEqual([response.status, response.body.reason, response.body.error], [503, "student_plan_unavailable", studentPlanServerCopy.unavailable], JSON.stringify(body));
  }
  assert.equal((await post({ action: "get" })).status, 200, "reads still work");

  // d1/0015 not applied on this database.
  const bare = await post({ action: "get" }, { env: { STUDY_DB: createTestD1() } });
  assert.deepEqual([bare.status, bare.body.reason], [503, "student_plan_unavailable"]);

  const failing = createStudentPlanHandler({ getClient: () => ({}) as never, requireUser: async () => ({ id: A }),
    store: () => ({ getPlan: async () => { throw new StudentPlanStoreError("student_plan_read_failed", { cause: new Error("secret detail") }); } }) as unknown as StudentPlanStore });
  const response = await failing(new Request("https://app.test/api/student-plan", { method: "POST", body: JSON.stringify({ action: "get" }) }),
    { STUDENT_PLAN_ENABLED: "true", STUDY_DB: createTestD1() } as unknown as CloudflareEnv);
  const text = await response.text();
  assert.equal(response.status, 503);
  assert.doesNotMatch(text, /secret detail|student_plan_read_failed/);
});
