import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createTestD1 } from "./support-d1.ts";
import {
  STUDENT_PLAN_SQL, StudentPlanStoreError, createStudentPlanStore, deleteStudentPlan, studentPlanEnabled,
  type PlanFailure,
} from "../cloudflare/api/studentPlan/store.ts";
import {
  STUDENT_PLAN_LIMITS, applyProfilePatch, isClockTime, isRealDate, normalizeRepeat,
  validateExamInput, validateExamPatch, validateProfilePatch, validateTaskInput, validateTaskPatch,
} from "../shared/studentPlan.ts";

// 学习档案、考试、任务的 D1 存储（docs/STUDENT_ECOSYSTEM_PLAN.md S2，d1/0015_student_plan.sql）。

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const DAY = 86_400_000;
const NOW = new Date("2026-10-23T08:00:00.000Z");
const STAMP = "2026-10-23T08:00:00.000Z";

const MIGRATIONS = ["0002_study_records", "0003_notebook_study_settings", "0004_study_conversations", "0005_study_mcp",
  "0006_notebook_materials", "0007_notebook_material_recognition", "0008_study_domain_lifecycle", "0014_d1_glob_pattern_limit"];
const sqlFile = (name: string) => readFile(new URL(`../d1/${name}.sql`, import.meta.url), "utf8");

async function setup(options: { now?: () => Date } = {}) {
  const d1 = createTestD1();
  for (const name of MIGRATIONS) d1.sqlite.exec(await sqlFile(name));
  const migration = await sqlFile("0015_student_plan");
  d1.sqlite.exec(migration);
  d1.sqlite.exec(migration); // repeatable
  let n = 0;
  const store = createStudentPlanStore(d1, { now: options.now ?? (() => NOW), newId: () => `id-${++n}` });
  return { d1, store };
}

/** Narrows a successful result; the message shows what went wrong otherwise. */
function good<T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result as Extract<T, { ok: true }>;
}
function refused(result: { ok: boolean }, reason: string): PlanFailure {
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal((result as PlanFailure).reason, reason, JSON.stringify(result));
  return result as PlanFailure;
}

const exam = (extra: Record<string, unknown> = {}) => ({ title: "Unit 3 test", subject: "math", examDate: "2026-11-05", scope: "Chapters 5-6", ...extra });
const task = (extra: Record<string, unknown> = {}) => ({ kind: "study", title: "Review chapter 5", dueDate: "2026-10-25", ...extra });
const count = (d1: Awaited<ReturnType<typeof setup>>["d1"], table: string, user?: string) =>
  Number((d1.sqlite.prepare(`SELECT count(*) AS n FROM ${table}${user ? " WHERE user_id = ?" : ""}`).get(...(user ? [user] : [])) as { n: number }).n);
function seedOpenTasks(d1: Awaited<ReturnType<typeof setup>>["d1"], user: string, total: number) {
  const insert = d1.sqlite.prepare(`INSERT INTO study_tasks (user_id, id, kind, title, due_date, created_by, created_at, updated_at) VALUES (?, ?, 'study', ?, '2026-11-01', 'user', ?, ?)`);
  for (let i = 0; i < total; i += 1) insert.run(user, `seed-${user.slice(0, 2)}-${i}`, `task ${i}`, STAMP, STAMP);
}

// ---------- migration ----------

test("0015 applies twice and its CHECK constraints reject bad rows", async () => {
  const { d1 } = await setup();
  const run = (sql: string, ...values: unknown[]) => d1.sqlite.prepare(sql).run(...(values as never[]));
  const insertExam = (id: string, date: string) => run(`INSERT INTO study_exams (user_id, id, title, exam_date, created_by, created_at, updated_at) VALUES ('u', ?, 't', ?, 'user', ?, ?)`, id, date, STAMP, STAMP);
  insertExam("e1", "2026-02-28");
  for (const date of ["2026-02-30", "2026-13-01", "2026-2-8", "2026-10-23T10:00", "20261023"]) assert.throws(() => insertExam(`bad-${date}`, date), /CHECK constraint failed/, date);
  const insertTask = (id: string, columns: string, ...values: unknown[]) =>
    run(`INSERT INTO study_tasks (user_id, id, kind, title, due_date, ${columns}, created_by, created_at, updated_at) VALUES ('u', ?, 'study', 't', '2026-10-25', ${values.map(() => "?").join(", ")}, 'user', ?, ?)`, id, ...values, STAMP, STAMP);
  insertTask("t-ok", "due_time, repeat", "09:30", "weekly:1,3,5");
  assert.throws(() => insertTask("t1", "due_time", "24:00"), /CHECK constraint failed/);
  assert.throws(() => insertTask("t2", "due_time", "9:30"), /CHECK constraint failed/);
  assert.throws(() => insertTask("t3", "repeat", "weekly:8"), /CHECK constraint failed/);
  assert.throws(() => insertTask("t4", "repeat", "monthly"), /CHECK constraint failed/);
  assert.throws(() => insertTask("t5", "status, done_at", "done", null), /CHECK constraint failed/, "done needs done_at");
  assert.throws(() => insertTask("t6", "status, done_at", "open", STAMP), /CHECK constraint failed/, "open has no done_at");
  assert.throws(() => run(`INSERT INTO study_tasks (user_id, id, kind, title, due_date, created_by, created_at, updated_at) VALUES ('u', 't7', 'quiz', 't', '2026-10-25', 'user', ?, ?)`, STAMP, STAMP), /CHECK constraint failed/);
  assert.throws(() => run(`INSERT INTO student_profile (user_id, grade_year, created_at, updated_at) VALUES ('u', 7, ?, ?)`, STAMP, STAMP), /CHECK constraint failed/);
  assert.throws(() => run(`INSERT INTO student_profile (user_id, portrait, portrait_disabled, created_at, updated_at) VALUES ('u', 'text', 1, ?, ?)`, STAMP, STAMP), /CHECK constraint failed/);
  assert.throws(() => run(`INSERT INTO student_profile (user_id, created_at, updated_at) VALUES ('', ?, ?)`, STAMP, STAMP), /CHECK constraint failed/);
  const indexes = (d1.sqlite.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'study_%_user_status_%'`).all() as Array<{ name: string }>).map((row) => row.name).sort();
  assert.deepEqual(indexes, ["study_exams_user_status_date", "study_tasks_user_status_due"]);
});

test("studentPlanEnabled needs the exact flag and a bound database", async () => {
  const { d1 } = await setup();
  assert.equal(studentPlanEnabled({ STUDENT_PLAN_ENABLED: "true", STUDY_DB: d1 }), true);
  for (const flag of [undefined, "", "1", "TRUE", "false"]) assert.equal(studentPlanEnabled({ STUDENT_PLAN_ENABLED: flag, STUDY_DB: d1 }), false, String(flag));
  assert.equal(studentPlanEnabled({ STUDENT_PLAN_ENABLED: "true" }), false);
});

// ---------- profile ----------

test("profile: first save, compare-and-set on revision, and calendar_token_hash never leaves the store", async () => {
  const { d1, store } = await setup();
  assert.deepEqual(await store.getPlan(A), { profile: null, exams: [], tasks: [] });

  const first = good(await store.saveProfile(A, { gradeYear: 2, subjects: ["math", "physics"], textbooks: { math: "Edition A" }, region: "Zhejiang",
    weeklyMinutes: 300, goal: "Reach 90 in math", worrySubject: "physics", worryNote: "Mechanics", onboarded: true }, "user", null)).profile;
  assert.equal(first.revision, 1);
  assert.deepEqual(first.subjects, ["math", "physics"]);
  assert.deepEqual(first.textbooks, { math: "Edition A" });
  assert.equal(first.onboardedAt, STAMP);
  assert.equal(first.portraitDisabled, false);
  assert.deepEqual(first.editedBy, { gradeYear: "user", subjects: "user", textbooks: "user", region: "user", weeklyMinutes: "user", goal: "user", worrySubject: "user", worryNote: "user" });

  refused(await store.saveProfile(A, { goal: "again" }, "user", null), "stale_revision");
  const second = good(await store.saveProfile(A, { goal: "Reach 95 in math" }, "user", 1)).profile;
  assert.equal(second.revision, 2);
  assert.equal(second.goal, "Reach 95 in math");
  assert.equal(second.region, "Zhejiang", "unlisted fields are kept");
  refused(await store.saveProfile(A, { goal: "old view" }, "user", 1), "stale_revision");
  refused(await store.saveProfile(A, { goal: "no profile expected" }, "user", null), "stale_revision");
  refused(await store.saveProfile(B, { goal: "B has no profile" }, "user", 5), "stale_revision");
  assert.equal((await store.getPlan(A)).profile?.goal, "Reach 95 in math");

  d1.sqlite.prepare("UPDATE student_profile SET calendar_token_hash = 'secret-hash-value' WHERE user_id = ?").run(A);
  const plan = await store.getPlan(A);
  const saved = good(await store.saveProfile(A, { weeklyMinutes: 120 }, "user", 2)).profile;
  for (const value of [JSON.stringify(plan), JSON.stringify(saved)]) assert.doesNotMatch(value, /secret-hash|calendar/i);
  assert.equal((d1.sqlite.prepare("SELECT calendar_token_hash AS h FROM student_profile WHERE user_id = ?").get(A) as { h: string }).h, "secret-hash-value", "the reserved column is untouched");
});

test("profile: values are validated before anything is written", async () => {
  const { d1, store } = await setup();
  refused(await store.saveProfile(A, { gradeYear: 7 }, "user", null), "out_of_range");
  refused(await store.saveProfile(A, { gradeYear: 1.5 }, "user", null), "out_of_range");
  refused(await store.saveProfile(A, { weeklyMinutes: 10081 }, "user", null), "out_of_range");
  refused(await store.saveProfile(A, { subjects: ["数学"] }, "user", null), "invalid_subject");
  refused(await store.saveProfile(A, { worrySubject: "maths" }, "user", null), "invalid_subject");
  refused(await store.saveProfile(A, { textbooks: { math: "x".repeat(41) } }, "user", null), "too_long");
  refused(await store.saveProfile(A, { textbooks: { art: "Edition A" } }, "user", null), "invalid_subject");
  refused(await store.saveProfile(A, { goal: "x".repeat(201) }, "user", null), "too_long");
  refused(await store.saveProfile(A, { portrait: "x".repeat(401) }, "user", null), "too_long");
  refused(await store.saveProfile(A, { region: "   " }, "user", null), "empty");
  refused(await store.saveProfile(A, { goal: "call me on 13800138000" }, "user", null), "sensitive");
  refused(await store.saveProfile(A, { worryNote: "mail me at kid@example.com" }, "user", null), "sensitive");
  refused(await store.saveProfile(A, { calendarTokenHash: "x" }, "user", null), "unknown_field");
  refused(await store.saveProfile(A, { onboarded: false }, "user", null), "invalid");
  refused(await store.saveProfile(A, {}, "user", null), "empty");
  refused(await store.saveProfile(A, "goal", "user", null), "invalid");
  assert.equal(count(d1, "student_profile"), 0);
  assert.equal((good(await store.saveProfile(A, { goal: "x".repeat(200), weeklyMinutes: 0, gradeYear: 6, subjects: [] }, "user", null)).profile).weeklyMinutes, 0);
  assert.deepEqual(good(await store.saveProfile(A, { subjects: ["physics", "math", "math"] }, "user", 1)).profile.subjects, ["math", "physics"], "deduplicated, in the canonical order");
  assert.equal(good(await store.saveProfile(A, { goal: null, gradeYear: null }, "user", 2)).profile.goal, null, "null clears");
});

test("profile edited_by: the AI cannot overwrite what the student wrote, and the whole patch is refused", async () => {
  const { store } = await setup();
  good(await store.saveProfile(A, { goal: "My goal", region: "Beijing" }, "user", null));
  const refusal = refused(await store.saveProfile(A, { goal: "AI goal", worryNote: "AI note" }, "ai", 1), "edited_by_user");
  assert.deepEqual(refusal.fields, ["goal"]);
  const unchanged = (await store.getPlan(A)).profile!;
  assert.equal(unchanged.goal, "My goal");
  assert.equal(unchanged.worryNote, null, "nothing from the refused patch was written");
  assert.equal(unchanged.revision, 1);

  const written = good(await store.saveProfile(A, { worryNote: "AI note", worrySubject: "math" }, "ai", 1)).profile;
  assert.equal(written.worryNote, "AI note");
  assert.equal(written.editedBy.worryNote, "ai");
  assert.equal(written.editedBy.goal, "user");

  // The student edits an AI-written field: it becomes theirs.
  const taken = good(await store.saveProfile(A, { worryNote: "Mine now" }, "user", 2)).profile;
  assert.equal(taken.editedBy.worryNote, "user");
  assert.deepEqual(refused(await store.saveProfile(A, { worryNote: "AI again" }, "ai", 3), "edited_by_user").fields, ["worryNote"]);
  // Clearing counts as an edit too.
  good(await store.saveProfile(A, { region: null }, "user", 3));
  refused(await store.saveProfile(A, { region: "Shanghai" }, "ai", 4), "edited_by_user");
});

test("portrait: the AI writes it only while it is on; the student can clear, turn off and turn it back on", async () => {
  const { d1, store } = await setup();
  refused(await store.saveProfile(A, { portraitDisabled: true }, "ai", null), "forbidden");
  const written = good(await store.saveProfile(A, { portrait: "Careful, needs worked examples." }, "ai", null)).profile;
  assert.equal(written.portrait, "Careful, needs worked examples.");
  assert.equal(written.editedBy.portrait, "ai");
  good(await store.saveProfile(A, { portrait: "Updated by the AI" }, "ai", 1));

  const edited = good(await store.saveProfile(A, { portrait: "My own words" }, "user", 2)).profile;
  assert.equal(edited.editedBy.portrait, "user");
  refused(await store.saveProfile(A, { portrait: "AI overwrite" }, "ai", 3), "edited_by_user");

  // Clearing turns it off.
  const cleared = good(await store.saveProfile(A, { portrait: null }, "user", 3)).profile;
  assert.equal(cleared.portrait, null);
  assert.equal(cleared.portraitDisabled, true);
  refused(await store.saveProfile(A, { portrait: "AI text" }, "ai", 4), "portrait_disabled");
  refused(await store.saveProfile(A, { portrait: "Student text" }, "user", 4), "portrait_disabled");
  refused(await store.saveProfile(A, { portraitDisabled: true, portrait: "contradiction" }, "user", 4), "portrait_disabled");
  assert.equal(good(await store.saveProfile(A, { goal: "Other fields still save" }, "ai", 4)).profile.portraitDisabled, true);

  // Turning it back on lets the teacher write a fresh one.
  const on = good(await store.saveProfile(A, { portraitDisabled: false }, "user", 5)).profile;
  assert.equal(on.portraitDisabled, false);
  assert.equal(on.editedBy.portrait, undefined);
  assert.equal(good(await store.saveProfile(A, { portrait: "Fresh portrait" }, "ai", 6)).profile.portrait, "Fresh portrait");
  // Turning it off drops the text; the database invariant holds as well.
  const off = good(await store.saveProfile(A, { portraitDisabled: true }, "user", 7)).profile;
  assert.deepEqual([off.portrait, off.portraitDisabled], [null, true]);
  assert.throws(() => d1.sqlite.prepare("UPDATE student_profile SET portrait = 'x' WHERE user_id = ?").run(A), /CHECK constraint failed/);
  // Turning it on and writing in one patch is allowed.
  const both = good(await store.saveProfile(A, { portraitDisabled: false, portrait: "Written by the student" }, "user", 8)).profile;
  assert.deepEqual([both.portrait, both.portraitDisabled, both.editedBy.portrait], ["Written by the student", false, "user"]);
});

test("applyProfilePatch is pure: it does not touch the profile it was given", () => {
  const current = { ...applyProfilePatch(null, { subjects: ["math"] }, "user", STAMP) } as { ok: true; values: Parameters<typeof applyProfilePatch>[0] };
  const before = JSON.stringify(current.values);
  applyProfilePatch(current.values, { subjects: ["physics"], goal: "x" }, "user", STAMP);
  assert.equal(JSON.stringify(current.values), before);
  const empty = applyProfilePatch(null, { onboarded: true }, "ai", STAMP);
  assert.ok(empty.ok && empty.values.onboardedAt === STAMP && empty.values.subjects.length === 0);
});

// ---------- exams ----------

test("exams: add, update, status changes, delete, and the lists getPlan returns", async () => {
  const { store } = await setup();
  const added = good(await store.addExam(A, exam(), "user")).exam;
  assert.deepEqual({ ...added }, { id: "id-1", title: "Unit 3 test", subject: "math", examDate: "2026-11-05", scope: "Chapters 5-6", status: "upcoming", createdBy: "user", createdAt: STAMP, updatedAt: STAMP, revision: 1 });
  assert.equal(good(await store.addExam(A, { title: "Mock", examDate: "2026-12-01" }, "ai")).exam.createdBy, "ai");

  const renamed = good(await store.updateExam(A, "id-1", { title: "Unit 3 retest", scope: null }, "user", 1)).exam;
  assert.deepEqual([renamed.title, renamed.scope, renamed.subject, renamed.revision], ["Unit 3 retest", null, "math", 2]);
  refused(await store.updateExam(A, "id-1", { title: "old view" }, "user", 1), "stale_revision");
  assert.equal(good(await store.updateExam(A, "id-1", { examDate: "2026-11-06" }, "ai", null)).exam.revision, 3, "null revision updates the stored row");
  refused(await store.updateExam(A, "missing", { title: "x" }, "user", 1), "not_found");
  refused(await store.updateExam(A, "id-1", { status: "finished" }, "user", 3), "invalid");

  assert.deepEqual((await store.getPlan(A)).exams.map((item) => item.id), ["id-1", "id-2"], "ordered by date");
  good(await store.updateExam(A, "id-2", { status: "cancelled" }, "user", 1));
  assert.deepEqual((await store.getPlan(A)).exams.map((item) => item.id), ["id-1"], "cancelled exams are not listed");
  good(await store.deleteExam(A, "id-1"));
  refused(await store.deleteExam(A, "id-1"), "not_found");
  assert.deepEqual((await store.getPlan(A)).exams, []);
});

test("exams: input validation (real dates, subject ids, lengths, personal information)", async () => {
  const { d1, store } = await setup();
  refused(await store.addExam(A, exam({ title: "   " }), "user"), "empty");
  refused(await store.addExam(A, exam({ title: "x".repeat(81) }), "user"), "too_long");
  refused(await store.addExam(A, exam({ scope: "x".repeat(301) }), "user"), "too_long");
  refused(await store.addExam(A, exam({ examDate: "2026-02-30" }), "user"), "invalid_date");
  refused(await store.addExam(A, exam({ examDate: "2026-11-5" }), "user"), "invalid_date");
  refused(await store.addExam(A, exam({ examDate: "1999-01-01" }), "user"), "invalid_date");
  refused(await store.addExam(A, exam({ subject: "数学" }), "user"), "invalid_subject");
  refused(await store.addExam(A, exam({ title: "Test, call 13800138000" }), "user"), "sensitive");
  refused(await store.addExam(A, exam({ scope: "notes at kid@example.com" }), "user"), "sensitive");
  refused(await store.addExam(A, exam({ room: "B2" }), "user"), "unknown_field");
  refused(await store.addExam(A, { title: "No date" }, "user"), "invalid_date");
  refused(await store.addExam(A, null, "user"), "invalid");
  refused(await store.updateExam(A, "x", {}, "user", 1), "empty");
  assert.equal(count(d1, "study_exams"), 0);
  assert.equal(good(await store.addExam(A, exam({ title: "考".repeat(80), examDate: "2028-02-29" }), "user")).exam.examDate, "2028-02-29");
});

test("exams: at most 30 upcoming; finishing one frees a slot and reopening needs one", async () => {
  const { d1, store } = await setup();
  for (let i = 0; i < STUDENT_PLAN_LIMITS.openExams; i += 1) good(await store.addExam(A, exam({ title: `Exam ${i}` }), "user"));
  refused(await store.addExam(A, exam({ title: "Exam 31" }), "user"), "limit_reached");
  assert.equal(count(d1, "study_exams", A), 30);
  good(await store.addExam(B, exam(), "user")); // the cap is per account

  good(await store.updateExam(A, "id-1", { status: "done" }, "user", 1));
  const extra = good(await store.addExam(A, exam({ title: "Exam 31" }), "user")).exam;
  refused(await store.updateExam(A, "id-1", { status: "upcoming" }, "user", 2), "limit_reached");
  assert.equal((await store.getPlan(A)).exams.find((item) => item.id === "id-1")?.status, "done", "the refused reopen changed nothing");
  good(await store.updateExam(A, extra.id, { status: "cancelled" }, "user", 1));
  assert.equal(good(await store.updateExam(A, "id-1", { status: "upcoming" }, "user", 2)).exam.status, "upcoming");
  // Editing an upcoming exam at the cap is not a new slot.
  assert.equal(good(await store.updateExam(A, "id-2", { title: "Renamed" }, "user", 1)).exam.title, "Renamed");
});

test("exams: an exam still marked upcoming more than 14 days after its date no longer takes one of the 30 places", async () => {
  const { d1, store } = await setup(); // today is 2026-10-23, so the window starts on 2026-10-09
  for (let i = 0; i < STUDENT_PLAN_LIMITS.openExams; i += 1) good(await store.addExam(A, exam({ title: `Edge ${i}`, examDate: "2026-10-09" }), "user"));
  refused(await store.addExam(A, exam({ title: "One too many" }), "user"), "limit_reached");

  // Dated one day earlier, the same 30 exams do not count: the account can still add 30 current ones, and then it is full.
  for (let i = 0; i < STUDENT_PLAN_LIMITS.openExams; i += 1) good(await store.addExam(B, exam({ title: `Old ${i}`, examDate: "2026-10-08" }), "user"));
  for (let i = 0; i < STUDENT_PLAN_LIMITS.openExams; i += 1) good(await store.addExam(B, exam({ title: `Current ${i}` }), "user"));
  refused(await store.addExam(B, exam({ title: "Current 31" }), "user"), "limit_reached");
  assert.equal(count(d1, "study_exams", B), 60, "the old rows are still there, still upcoming, just not counted");
});

test("exams: done exams are listed for 30 days after their date", async () => {
  let now = NOW;
  const { store } = await setup({ now: () => now });
  good(await store.addExam(A, exam({ title: "Recent", examDate: "2026-10-01" }), "user"));
  good(await store.addExam(A, exam({ title: "Old", examDate: "2026-09-20" }), "user"));
  good(await store.addExam(A, exam({ title: "Upcoming old date", examDate: "2026-08-01" }), "user"));
  good(await store.updateExam(A, "id-1", { status: "done" }, "user", 1));
  good(await store.updateExam(A, "id-2", { status: "done" }, "user", 1));
  assert.deepEqual((await store.getPlan(A)).exams.map((item) => item.title), ["Upcoming old date", "Recent"]);
  now = new Date(NOW.getTime() + 10 * DAY);
  assert.deepEqual((await store.getPlan(A, now)).exams.map((item) => item.title), ["Upcoming old date"], "30 days after 2026-10-01 has passed");
});

// ---------- tasks ----------

test("tasks: add a batch, update, complete and reopen, delete", async () => {
  const { store } = await setup();
  const added = good(await store.addTasks(A, [task({ dueTime: "18:30", subject: "math", repeat: "weekly:3,1" }), task({ kind: "homework", title: "Worksheet 4", dueDate: "2026-10-24" })], "ai")).tasks;
  assert.deepEqual(added.map((item) => item.id), ["id-1", "id-2"]);
  assert.deepEqual({ ...added[0] }, { id: "id-1", kind: "study", title: "Review chapter 5", subject: "math", dueDate: "2026-10-25", dueTime: "18:30", examId: null, notebookId: null,
    sectionId: null, repeat: "weekly:1,3", status: "open", doneAt: null, createdBy: "ai", createdAt: STAMP, updatedAt: STAMP, revision: 1 });
  assert.deepEqual((await store.getPlan(A)).tasks.map((item) => item.id), ["id-2", "id-1"], "ordered by due date");

  const done = good(await store.updateTask(A, "id-1", { status: "done" }, "user", 1)).task;
  assert.deepEqual([done.status, done.doneAt, done.revision], ["done", STAMP, 2]);
  const renamed = good(await store.updateTask(A, "id-1", { title: "Review chapters 5 and 6" }, "user", 2)).task;
  assert.equal(renamed.doneAt, STAMP, "editing a done task keeps its completion time");
  const reopened = good(await store.updateTask(A, "id-1", { status: "open" }, "user", 3)).task;
  assert.deepEqual([reopened.status, reopened.doneAt], ["open", null]);
  const skipped = good(await store.updateTask(A, "id-1", { status: "skipped" }, "user", 4)).task;
  assert.deepEqual([skipped.status, skipped.doneAt], ["skipped", null]);
  refused(await store.updateTask(A, "id-1", { title: "old view" }, "user", 1), "stale_revision");
  refused(await store.updateTask(A, "nope", { title: "x" }, "user", 1), "not_found");
  assert.equal(good(await store.updateTask(A, "id-2", { dueTime: null, repeat: "daily", notebookId: "book-1", sectionId: "sec-9" }, "user", null)).task.repeat, "daily");

  good(await store.deleteTask(A, "id-2"));
  refused(await store.deleteTask(A, "id-2"), "not_found");
});

test("tasks: input validation, including a real date, HH:MM, repeat rules and the 14-per-call cap", async () => {
  const { d1, store } = await setup();
  refused(await store.addTasks(A, [], "user"), "invalid_count");
  refused(await store.addTasks(A, Array.from({ length: STUDENT_PLAN_LIMITS.tasksPerAdd + 1 }, () => task()), "user"), "invalid_count");
  refused(await store.addTasks(A, task(), "user"), "invalid");
  refused(await store.addTasks(A, [task({ dueDate: "2026-02-30" })], "user"), "invalid_date");
  refused(await store.addTasks(A, [task({ dueTime: "24:00" })], "user"), "invalid_time");
  refused(await store.addTasks(A, [task({ dueTime: "7:05" })], "user"), "invalid_time");
  refused(await store.addTasks(A, [task({ repeat: "weekly:0" })], "user"), "invalid_repeat");
  refused(await store.addTasks(A, [task({ repeat: "weekly:1,1" })], "user"), "invalid_repeat");
  refused(await store.addTasks(A, [task({ repeat: "hourly" })], "user"), "invalid_repeat");
  refused(await store.addTasks(A, [task({ kind: "quiz" })], "user"), "invalid");
  refused(await store.addTasks(A, [task({ title: "x".repeat(121) })], "user"), "too_long");
  refused(await store.addTasks(A, [task({ title: " " })], "user"), "empty");
  refused(await store.addTasks(A, [task({ subject: "maths" })], "user"), "invalid_subject");
  refused(await store.addTasks(A, [task({ title: "Email kid@example.com" })], "user"), "sensitive");
  refused(await store.addTasks(A, [task({ notebookId: "x".repeat(257) })], "user"), "invalid");
  refused(await store.addTasks(A, [task({ status: "done" })], "user"), "unknown_field");
  const second = refused(await store.addTasks(A, [task(), task({ dueDate: "2026-02-30" })], "user"), "invalid_date");
  assert.equal(second.field, "tasks[1].dueDate");
  assert.equal(count(d1, "study_tasks"), 0, "a refused batch writes nothing");
  assert.equal(good(await store.addTasks(A, Array.from({ length: STUDENT_PLAN_LIMITS.tasksPerAdd }, () => task()), "user")).tasks.length, 14);
  refused(await store.updateTask(A, "id-1", { dueDate: "2026-02-31" }, "user", 1), "invalid_date");
  refused(await store.updateTask(A, "id-1", { status: "finished" }, "user", 1), "invalid");
  refused(await store.updateTask(A, "id-1", {}, "user", 1), "empty");
});

test("tasks: at most 300 open; an over-limit batch writes nothing; finished tasks do not count", async () => {
  const { d1, store } = await setup();
  seedOpenTasks(d1, A, STUDENT_PLAN_LIMITS.openTasks - 5);
  refused(await store.addTasks(A, Array.from({ length: 6 }, () => task()), "user"), "limit_reached");
  assert.equal(count(d1, "study_tasks", A), 295, "all or nothing");
  const added = good(await store.addTasks(A, Array.from({ length: 5 }, () => task()), "user")).tasks;
  assert.equal(added.length, 5);
  assert.equal(count(d1, "study_tasks", A), 300);
  refused(await store.addTasks(A, [task()], "user"), "limit_reached");
  good(await store.addTasks(B, [task()], "user")); // per account

  const first = added[0]!.id;
  good(await store.updateTask(A, first, { status: "done" }, "user", 1));
  const reopenBlocked = good(await store.addTasks(A, [task({ title: "fills the slot" })], "user")).tasks[0]!;
  refused(await store.updateTask(A, first, { status: "open" }, "user", 2), "limit_reached");
  assert.equal((d1.sqlite.prepare("SELECT status FROM study_tasks WHERE user_id = ? AND id = ?").get(A, first) as { status: string }).status, "done");
  good(await store.updateTask(A, reopenBlocked.id, { status: "skipped" }, "user", 1));
  assert.equal(good(await store.updateTask(A, first, { status: "open" }, "user", 2)).task.status, "open");
  assert.equal(good(await store.updateTask(A, first, { title: "edit at the cap" }, "user", 3)).task.title, "edit at the cap");
});

test("tasks: closed tasks are listed for 7 days and deleted after 90", async () => {
  const { d1, store } = await setup();
  const insert = d1.sqlite.prepare(`INSERT INTO study_tasks (user_id, id, kind, title, due_date, status, done_at, created_by, created_at, updated_at)
    VALUES (?, ?, 'study', ?, '2026-10-01', ?, ?, 'user', ?, ?)`);
  const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
  insert.run(A, "done-3d", "done 3 days ago", "done", ago(3), ago(40), ago(3));
  insert.run(A, "done-10d", "done 10 days ago", "done", ago(10), ago(40), ago(10));
  insert.run(A, "done-89d", "done 89 days ago", "done", ago(89), ago(100), ago(89));
  insert.run(A, "done-91d", "done 91 days ago", "done", ago(91), ago(100), ago(91));
  insert.run(A, "skip-2d", "skipped 2 days ago", "skipped", null, ago(40), ago(2));
  insert.run(A, "skip-95d", "skipped 95 days ago", "skipped", null, ago(100), ago(95));
  insert.run(B, "b-done-91d", "other account", "done", ago(91), ago(100), ago(91));
  insert.run(A, "open-old", "still open", "open", null, ago(200), ago(200));

  assert.deepEqual((await store.getPlan(A)).tasks.map((item) => item.id).sort(), ["done-3d", "open-old", "skip-2d"]);
  assert.equal(count(d1, "study_tasks", A), 7, "reading deletes nothing");
  good(await store.addTasks(A, [task()], "user"));
  const left = (d1.sqlite.prepare("SELECT id FROM study_tasks WHERE user_id = ? ORDER BY id").all(A) as Array<{ id: string }>).map((row) => row.id);
  assert.deepEqual(left, ["done-10d", "done-3d", "done-89d", "id-1", "open-old", "skip-2d"]);
  assert.equal(count(d1, "study_tasks", B), 1, "another account's old tasks are not touched");
});

test("tasks: linking an exam, and deleting the exam unlinks its tasks", async () => {
  const { store } = await setup();
  good(await store.addExam(A, exam(), "user"));
  good(await store.addExam(B, exam({ title: "B exam" }), "user"));
  refused(await store.addTasks(A, [task({ examId: "nope" })], "user"), "exam_not_found");
  refused(await store.addTasks(A, [task({ examId: "id-2" })], "user"), "exam_not_found"); // B's exam
  const tasks = good(await store.addTasks(A, [task({ examId: "id-1" }), task({ title: "Unlinked" })], "ai")).tasks;
  assert.equal(tasks[0]!.examId, "id-1");
  refused(await store.updateTask(A, tasks[1]!.id, { examId: "id-2" }, "user", 1), "exam_not_found");
  assert.equal(good(await store.updateTask(A, tasks[1]!.id, { examId: "id-1" }, "user", 1)).task.examId, "id-1");

  good(await store.deleteExam(A, "id-1"));
  const after = (await store.getPlan(A)).tasks;
  assert.deepEqual(after.map((item) => item.examId), [null, null]);
  assert.deepEqual(after.map((item) => item.revision).sort(), [2, 3], "unlinking moves the revision");
  assert.equal((await store.getPlan(B)).exams.length, 1);
});

// ---------- isolation ----------

test("accounts are isolated: B cannot read, change or delete A's data", async () => {
  const { d1, store } = await setup();
  good(await store.saveProfile(A, { goal: "A's goal" }, "user", null));
  good(await store.addExam(A, exam(), "user"));
  good(await store.addTasks(A, [task()], "user"));
  const examId = "id-1";
  const taskId = "id-2";

  assert.deepEqual(await store.getPlan(B), { profile: null, exams: [], tasks: [] });
  refused(await store.updateExam(B, examId, { title: "hijacked" }, "user", 1), "not_found");
  refused(await store.updateExam(B, examId, { title: "hijacked" }, "ai", null), "not_found");
  refused(await store.updateTask(B, taskId, { status: "done" }, "user", 1), "not_found");
  refused(await store.deleteExam(B, examId), "not_found");
  refused(await store.deleteTask(B, taskId), "not_found");
  refused(await store.saveProfile(B, { goal: "B's goal" }, "user", 1), "stale_revision");
  const bProfile = good(await store.saveProfile(B, { goal: "B's goal" }, "user", null)).profile;
  assert.equal(bProfile.goal, "B's goal");

  const plan = await store.getPlan(A);
  assert.equal(plan.profile?.goal, "A's goal");
  assert.deepEqual([plan.exams[0]?.title, plan.exams[0]?.revision, plan.tasks[0]?.status, plan.tasks[0]?.revision], ["Unit 3 test", 1, "open", 1]);
  assert.equal(count(d1, "student_profile"), 2);
});

// ---------- fence ----------

test("a fenced account (deletion or ban purge started) cannot write; reads and cleanup still work", async () => {
  const { d1, store } = await setup();
  good(await store.saveProfile(A, { goal: "Before the fence" }, "user", null));
  good(await store.addExam(A, exam(), "user"));
  good(await store.addTasks(A, [task()], "user"));
  d1.sqlite.prepare(`INSERT INTO study_domain_account_fences (user_id, reason, created_at) VALUES (?, 'deleting', ?)`).run(A, STAMP);

  const fenced = async (run: () => Promise<unknown>) => await assert.rejects(run(), (error: unknown) =>
    error instanceof StudentPlanStoreError && error.code === "study_account_fenced");
  await fenced(() => store.saveProfile(A, { goal: "After" }, "user", 1));
  await fenced(() => store.addExam(A, exam({ title: "Late" }), "user"));
  await fenced(() => store.updateExam(A, "id-1", { title: "Late" }, "user", 1));
  await fenced(() => store.addTasks(A, [task({ title: "Late" })], "ai"));
  await fenced(() => store.updateTask(A, "id-2", { status: "done" }, "user", 1));
  await fenced(() => createStudentPlanStore(d1).saveProfile(A, { region: "x" }, "ai", 1));
  assert.equal((await store.getPlan(A)).profile?.goal, "Before the fence");
  assert.deepEqual([count(d1, "study_exams", A), count(d1, "study_tasks", A)], [1, 1]);
  assert.equal((await store.getPlan(A)).tasks[0]?.status, "open");

  // Deletes are not fenced (like every study table), so the cleanup chain can finish; another account is unaffected.
  good(await store.saveProfile(B, { goal: "B is fine" }, "user", null));
  await deleteStudentPlan(d1, A);
  assert.deepEqual([count(d1, "student_profile", A), count(d1, "study_exams", A), count(d1, "study_tasks", A)], [0, 0, 0]);
  assert.equal(count(d1, "student_profile", B), 1);
});

test("other database failures also become StudentPlanStoreError", async () => {
  const { d1 } = await setup();
  const broken = { ...d1, prepare: () => { throw new Error("d1 offline"); } };
  const store = createStudentPlanStore(broken);
  await assert.rejects(store.getPlan(A), (error: unknown) => error instanceof StudentPlanStoreError && error.code === "student_plan_read_failed");
  await assert.rejects(store.addExam(A, exam(), "user"), (error: unknown) => error instanceof StudentPlanStoreError && error.code === "student_plan_exam_failed");
  // The tables of a database that never got d1/0015.
  const bare = createStudentPlanStore(createTestD1());
  await assert.rejects(bare.getPlan(A), StudentPlanStoreError);
  await assert.rejects(bare.saveProfile(A, { goal: "x" }, "user", null), StudentPlanStoreError);
});

// ---------- deletion ----------

test("deleteStudentPlan removes all three tables for one account and leaves the others", async () => {
  const { d1, store } = await setup();
  for (const user of [A, B]) {
    good(await store.saveProfile(user, { goal: `goal of ${user}` }, "user", null));
    good(await store.addExam(user, exam(), "user"));
    good(await store.addTasks(user, [task(), task({ title: "Second" })], "user"));
  }
  await deleteStudentPlan(d1, A);
  assert.deepEqual([count(d1, "student_profile", A), count(d1, "study_exams", A), count(d1, "study_tasks", A)], [0, 0, 0]);
  assert.deepEqual([count(d1, "student_profile", B), count(d1, "study_exams", B), count(d1, "study_tasks", B)], [1, 1, 2]);
  await deleteStudentPlan(d1, A); // nothing left is fine
});

test("deleteStudentPlan skips tables that are not created yet and rethrows anything else", async () => {
  await deleteStudentPlan(createTestD1(), A); // before d1/0015
  const partial = createTestD1();
  partial.sqlite.exec(`CREATE TABLE student_profile (user_id TEXT PRIMARY KEY); INSERT INTO student_profile VALUES ('${A}'), ('${B}')`);
  await deleteStudentPlan(partial, A);
  assert.deepEqual((partial.sqlite.prepare("SELECT user_id FROM student_profile").all() as Array<{ user_id: string }>).map((row) => row.user_id), [B]);

  const { d1 } = await setup();
  const broken = { ...d1, prepare: (sql: string) => { if (/study_exams/.test(sql)) throw new Error("d1 offline"); return d1.prepare(sql); } };
  await assert.rejects(deleteStudentPlan(broken, A), /d1 offline/);
});

// ---------- SQL scoping ----------

test("every student plan statement is scoped by user_id and none reads calendar_token_hash", () => {
  for (const [name, statement] of Object.entries(STUDENT_PLAN_SQL)) {
    assert.match(statement, /\?1\b/, name);
    assert.doesNotMatch(statement, /calendar_token_hash/, name);
    for (const from of statement.matchAll(/\b(?:FROM|UPDATE|INTO)\s+(student_profile|study_exams|study_tasks)\b([\s\S]*)/g)) {
      assert.match(from[0], /user_id = \?1|\(user_id, |\?1/, `${name}: ${from[1]}`);
    }
    if (/^(SELECT|UPDATE|DELETE)/.test(statement)) assert.match(statement, /user_id = \?1/, name);
  }
});

test("at run time the first bound value of every statement is the account", async () => {
  const { d1 } = await setup();
  const bound: Array<{ sql: string; values: unknown[] }> = [];
  const wrapStatement = (statement: any): any => ({ ...statement, bind: (...values: unknown[]) => { bound.push({ sql: statement.sql, values }); return wrapStatement(statement.bind(...values)); } });
  const spied = { ...d1, prepare: (sql: string) => wrapStatement(d1.prepare(sql)) };
  let n = 0;
  const store = createStudentPlanStore(spied, { now: () => NOW, newId: () => `id-${++n}` });
  good(await store.saveProfile(A, { goal: "g" }, "user", null));
  good(await store.saveProfile(A, { region: "r" }, "ai", 1));
  good(await store.addExam(A, exam(), "user"));
  good(await store.updateExam(A, "id-1", { title: "t2" }, "user", 1));
  good(await store.addTasks(A, [task({ examId: "id-1" }), task()], "user"));
  good(await store.updateTask(A, "id-2", { status: "done" }, "user", 1));
  good(await store.updateTask(A, "id-2", { status: "open" }, "user", 2));
  await store.getPlan(A);
  good(await store.deleteTask(A, "id-3"));
  good(await store.deleteExam(A, "id-1"));
  await deleteStudentPlan(spied, A);

  const known = new Set<string>(Object.values(STUDENT_PLAN_SQL));
  assert.ok(bound.length > 20);
  for (const { sql, values } of bound) {
    assert.ok(known.has(sql), `unknown statement: ${sql}`);
    assert.equal(values[0], A, sql);
  }
  const used = new Set(bound.map(({ sql }) => sql));
  const names = Object.entries(STUDENT_PLAN_SQL).filter(([, sql]) => !used.has(sql)).map(([name]) => name);
  assert.deepEqual(names, [], "every statement is exercised by this flow");
});

// ---------- pure validators ----------

test("isRealDate, isClockTime and normalizeRepeat", () => {
  for (const date of ["2026-02-28", "2028-02-29", "2026-12-31", "2000-01-01"]) assert.equal(isRealDate(date), true, date);
  for (const date of ["2026-02-30", "2027-02-29", "2026-04-31", "2026-00-10", "2026-10-00", "2026-1-01", "2026-10-23 ", "1999-12-31", "2101-01-01", 20261023, null]) assert.equal(isRealDate(date), false, String(date));
  for (const time of ["00:00", "09:05", "23:59"]) assert.equal(isClockTime(time), true, time);
  for (const time of ["24:00", "9:05", "12:60", "12:5", "1200", "12:00:00", null]) assert.equal(isClockTime(time), false, String(time));
  assert.equal(normalizeRepeat("daily"), "daily");
  assert.equal(normalizeRepeat("weekly:5,1,3"), "weekly:1,3,5");
  assert.equal(normalizeRepeat("weekly:7"), "weekly:7");
  for (const rule of ["weekly:", "weekly:0", "weekly:8", "weekly:1,1", "weekly:1,,2", "weekly:1,2,3,4,5,6,7,1", "Daily", "weekly 1", 3, null]) assert.equal(normalizeRepeat(rule), null, String(rule));
});

test("validators trim, normalise and reject personal information", () => {
  assert.deepEqual(validateExamInput({ title: "  Mid\n term  ", examDate: "2026-11-05" }), { ok: true, value: { title: "Mid term", subject: null, examDate: "2026-11-05", scope: null } });
  assert.deepEqual(validateExamPatch({ subject: null, status: "done" }), { ok: true, value: { subject: null, status: "done" } });
  assert.deepEqual(validateExamPatch({ subject: undefined, title: "x" }), { ok: true, value: { title: "x" } }, "undefined means absent");
  assert.deepEqual(validateExamPatch({ subject: undefined }), { ok: false, reason: "empty" });
  assert.deepEqual(validateTaskInput({ kind: "reminder", title: "Bring ruler", dueDate: "2026-10-24", repeat: "weekly:5,1" }), { ok: true, value: {
    kind: "reminder", title: "Bring ruler", subject: null, dueDate: "2026-10-24", dueTime: null, examId: null, notebookId: null, sectionId: null, repeat: "weekly:1,5" } });
  assert.deepEqual(validateTaskPatch({ dueTime: null }), { ok: true, value: { dueTime: null } });
  assert.deepEqual(validateTaskInput({ kind: "study", title: "Call 138 0013 8000", dueDate: "2026-10-24" }), { ok: false, reason: "sensitive", field: "title" });
  assert.deepEqual(validateProfilePatch({ goal: "  line one\r\nline two  " }), { ok: true, value: { goal: "line one\nline two" } });
  assert.deepEqual(validateProfilePatch({ region: "Zhe\tjiang" }), { ok: true, value: { region: "Zhe jiang" } });
  assert.deepEqual(validateProfilePatch({ region: "x".repeat(41) }), { ok: false, reason: "too_long", field: "region" });
  assert.deepEqual(validateProfilePatch({ textbooks: {} }), { ok: true, value: { textbooks: {} } });
  assert.deepEqual(validateProfilePatch({ subjects: "math" }), { ok: false, reason: "invalid", field: "subjects" });
});
