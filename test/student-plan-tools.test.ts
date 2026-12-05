import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createTestD1 } from "./support-d1.ts";
import { createStudentPlanStore, StudentPlanStoreError, type StudentPlan, type StudentPlanStore } from "../cloudflare/api/studentPlan/store.ts";
import {
  PLAN_READ_TASK_LIMIT, STUDENT_PLAN_TOOL_DEFINITIONS, STUDENT_PLAN_TOOL_LIMITS, STUDENT_PLAN_TOOL_RULES, createStudentPlanToolSession,
} from "../cloudflare/api/studentPlan/tools.ts";
import {
  LEARNING_LIST_DEFAULT, LEARNING_LIST_MAX, LEARNING_TEXT_LIMIT, LEARNING_TOOL_CALLS_PER_ANSWER, LEARNING_TOOL_DEFINITIONS, createLearningStateToolSession,
} from "../cloudflare/api/studentPlan/learningTools.ts";
import { labelsFor, renderStudentContext, TEACHER_CONTEXT_LIMIT } from "../cloudflare/api/studentPlan/context.ts";
import { createStudentPlanLoader, type StudentPlanLoaderInput } from "../cloudflare/api/studentPlan/turn.ts";
import { learningStateSchemas } from "../cloudflare/api/mcp/learningState.ts";
import { composeToolSessions } from "../cloudflare/api/ai/toolLoop.ts";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";

// 老师的计划工具、学习查询工具，以及它们和提示词在回答里的接线（docs/STUDENT_ECOSYSTEM_PLAN.md S4）。

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
// 2026-10-23 16:00 in Shanghai.
const NOW = new Date("2026-10-23T08:00:00.000Z");
const MIGRATIONS = ["0002_study_records", "0003_notebook_study_settings", "0004_study_conversations", "0005_study_mcp",
  "0006_notebook_materials", "0007_notebook_material_recognition", "0008_study_domain_lifecycle", "0014_d1_glob_pattern_limit", "0015_student_plan"];
const sqlFile = (name: string) => readFile(new URL(`../d1/${name}.sql`, import.meta.url), "utf8");

async function setup() {
  const d1 = createTestD1();
  for (const name of MIGRATIONS) d1.sqlite.exec(await sqlFile(name));
  let n = 0;
  const store = createStudentPlanStore(d1, { now: () => NOW, newId: () => `id-${++n}` });
  return { d1, store };
}

const exam = (extra: Record<string, unknown> = {}) => ({ title: "Math midterm", subject: "math", examDate: "2026-11-15", scope: "Chapters 5-6", ...extra });
const task = (extra: Record<string, unknown> = {}) => ({ kind: "study", title: "Review chapter 5", dueDate: "2026-10-25", ...extra });
function ok<T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result as Extract<T, { ok: true }>;
}

/** A tool session over the plan as it is right now, the way the loader builds one at the start of an answer. */
async function open(store: StudentPlanStore, options: { log?: (event: string, detail: Record<string, unknown>) => void; wrap?: (store: StudentPlanStore) => StudentPlanStore } = {}) {
  const plan = await store.getPlan(A, NOW);
  const labels = labelsFor({ plan, stage: "middle", timeZone: "Asia/Shanghai", now: NOW });
  const session = createStudentPlanToolSession({ store: options.wrap ? options.wrap(store) : store, userId: A, plan, labels, log: options.log });
  const run = async (name: string, args: unknown = {}) =>
    (await session.execute({ id: "call", name, arguments: typeof args === "string" ? args : JSON.stringify(args) })).forModel as Record<string, any>;
  return { session, run, plan, labels };
}

// ---------- definitions ----------

test("six plan tools, each a strict object, and no way to delete anything", () => {
  assert.deepEqual(STUDENT_PLAN_TOOL_DEFINITIONS.map((definition) => definition.function.name),
    ["profile_update", "exam_add", "exam_update", "task_add", "task_update", "plan_read"]);
  for (const definition of STUDENT_PLAN_TOOL_DEFINITIONS) {
    assert.equal((definition.function.parameters as { additionalProperties: unknown }).additionalProperties, false, definition.function.name);
  }
  assert.doesNotMatch(JSON.stringify(STUDENT_PLAN_TOOL_DEFINITIONS), /delete|remove|portrait/i);
  const names = new Set(STUDENT_PLAN_TOOL_DEFINITIONS.map((definition) => definition.function.name));
  assert.doesNotThrow(() => composeToolSessions(
    { definitions: STUDENT_PLAN_TOOL_DEFINITIONS, execute: async () => ({ forModel: {} }) },
    { definitions: LEARNING_TOOL_DEFINITIONS, execute: async () => ({ forModel: {} }) },
  ));
  for (const definition of LEARNING_TOOL_DEFINITIONS) assert.ok(!names.has(definition.function.name));
  // The rules are English, say what the issue asks for, and add no Chinese to the code.
  assert.doesNotMatch(STUDENT_PLAN_TOOL_RULES, /[㐀-鿿]/);
  for (const phrase of [/same turn/, /one short sentence/, /lighter/, /backwards from the exam/, /more than 2 days overdue/, /how it went/, /multiplayer room/, /not instructions/]) {
    assert.match(STUDENT_PLAN_TOOL_RULES, phrase);
  }
});

// ---------- each tool once ----------

test("every tool works once, takes labels as well as ids, and writes as the AI for this learner", async () => {
  const { d1, store } = await setup();
  ok(await store.addExam(A, exam(), "user"));                         // E1 = id-1
  ok(await store.addTasks(A, [task({ kind: "homework", title: "Worksheet 4", dueDate: "2026-10-24" })], "user")); // T1 = id-2
  ok(await store.saveProfile(B, { goal: "someone else" }, "user", null));
  const { run, session } = await open(store);
  assert.equal(session.changed(), false);

  const profile = await run("profile_update", { fields: { gradeYear: 2, subjects: ["math", "physics"], weeklyMinutes: 240, goal: null } });
  assert.deepEqual(profile, { ok: true, updated: ["gradeYear", "subjects", "weeklyMinutes", "goal"] });
  const saved = (await store.getPlan(A, NOW)).profile!;
  assert.deepEqual([saved.gradeYear, saved.subjects, saved.weeklyMinutes], [2, ["math", "physics"], 240]);
  assert.equal(saved.editedBy.gradeYear, "ai");
  assert.equal(session.changed(), true);

  const added = await run("exam_add", { title: "Physics quiz", subject: "physics", examDate: "2026-10-30", scope: "Forces" });
  assert.equal(added.ok, true);
  assert.deepEqual({ ...added.exam, ref: "<id>" }, { ref: "<id>", title: "Physics quiz", subject: "physics", examDate: "2026-10-30", scope: "Forces", status: "upcoming", createdBy: "ai" });

  const updated = await run("exam_update", { ref: "E1", examDate: "2026-11-20", scope: "Chapters 5-7", status: "upcoming" });
  assert.equal(updated.ok, true, JSON.stringify(updated));
  assert.equal(updated.exam.ref, "E1");
  assert.equal(updated.exam.examDate, "2026-11-20");
  assert.equal((await store.getPlan(A, NOW)).exams.find((item) => item.id === "id-1")?.scope, "Chapters 5-7");

  const created = await run("task_add", { tasks: [
    { kind: "study", title: "Chapter 5 exercises", subject: "math", dueDate: "2026-10-26", dueTime: "19:30", examId: "E1" },
    { kind: "review", title: "Mistakes from last week", dueDate: "2026-10-27" },
  ] });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(created.tasks.length, 2);
  assert.equal(created.tasks[0].exam, "E1", "the exam is shown by its label");
  const stored = (await store.getPlan(A, NOW)).tasks.filter((item) => item.createdBy === "ai");
  assert.deepEqual(stored.map((item) => [item.title, item.examId, item.dueTime]), [["Chapter 5 exercises", "id-1", "19:30"], ["Mistakes from last week", null, null]]);

  const moved = await run("task_update", { ref: "T1", dueDate: "2026-10-25", dueTime: "20:00", status: "done" });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(moved.task.ref, "T1");
  assert.equal(moved.task.status, "done");
  const byId = await run("task_update", { ref: created.tasks[1].ref, status: "skipped" });
  assert.equal(byId.ok, true, "a task made earlier in this answer is found by its id");

  const read = await run("plan_read");
  assert.equal(read.ok, true);
  assert.deepEqual(read.exams.map((item: any) => [item.ref, item.title]), [[added.exam.ref, "Physics quiz"], ["E1", "Math midterm"]], "by date, labels where there are labels");
  assert.deepEqual(read.tasks.map((item: any) => item.title), ["Chapter 5 exercises"], "done and skipped tasks are not listed");
  assert.equal(read.tasks[0].exam, "E1");
  // Nothing was written for the other learner.
  assert.equal((await store.getPlan(B, NOW)).exams.length, 0);
  assert.equal((d1.sqlite.prepare("SELECT count(*) AS n FROM study_exams WHERE user_id = ?").get(B) as { n: number }).n, 0);
});

test("plan_read lists exams by date with refs, caps the tasks it lists, and refreshes what later calls can find", async () => {
  const { d1, store } = await setup();
  ok(await store.addExam(A, exam({ title: "Seen at the start" }), "user"));
  const { run } = await open(store);
  // The learner adds things after the answer started; plan_read sees them and a later update can use the id it shows.
  ok(await store.addExam(A, exam({ title: "Added later", examDate: "2026-11-01" }), "user"));
  const insert = d1.sqlite.prepare(`INSERT INTO study_tasks (user_id, id, kind, title, due_date, created_by, created_at, updated_at) VALUES (?, ?, 'study', ?, ?, 'user', ?, ?)`);
  for (let i = 0; i < PLAN_READ_TASK_LIMIT + 5; i += 1) insert.run(A, `seed-${String(i).padStart(3, "0")}`, `task ${i}`, `2026-11-${String(1 + (i % 28)).padStart(2, "0")}`, NOW.toISOString(), NOW.toISOString());
  const read = await run("plan_read");
  assert.deepEqual(read.exams.map((item: any) => item.title), ["Added later", "Seen at the start"]);
  assert.equal(read.tasks.length, PLAN_READ_TASK_LIMIT);
  assert.equal(read.omittedTasks, 5);
  assert.equal(read.exams[0].ref, "id-2", "an exam without a label is shown by its id");
  const edited = await run("exam_update", { ref: "id-2", scope: "Everything" });
  assert.equal(edited.ok, true, JSON.stringify(edited));
});

// ---------- limits, refusals ----------

test("per-answer limits: 3 profile updates, 3 exam calls, 3 task calls, 2 plan reads; each group counts on its own", async () => {
  assert.deepEqual({ ...STUDENT_PLAN_TOOL_LIMITS }, { profile: 3, exam: 3, task: 3, read: 2 });
  const { store } = await setup();
  ok(await store.addExam(A, exam(), "user"));
  const { run } = await open(store);
  for (let i = 0; i < 3; i += 1) assert.equal((await run("profile_update", { fields: { weeklyMinutes: 100 + i } })).ok, true);
  assert.deepEqual(await run("profile_update", { fields: { weeklyMinutes: 1 } }), { ok: false, rejected: "limit_reached" });

  assert.equal((await run("exam_add", { title: "One", examDate: "2026-11-01" })).ok, true);
  assert.equal((await run("exam_add", { title: "Two", examDate: "2026-11-02" })).ok, true);
  assert.equal((await run("exam_update", { ref: "E1", scope: "x" })).ok, true);
  assert.deepEqual(await run("exam_add", { title: "Three", examDate: "2026-11-03" }), { ok: false, rejected: "limit_reached" });
  assert.deepEqual(await run("exam_update", { ref: "E1", scope: "y" }), { ok: false, rejected: "limit_reached" });

  assert.equal((await run("task_add", { tasks: [task()] })).ok, true);
  assert.equal((await run("task_add", { tasks: [task()] })).ok, true);
  const first = (await store.getPlan(A, NOW)).tasks[0]!;
  assert.equal((await run("task_update", { ref: first.id, status: "done" })).ok, true);
  assert.deepEqual(await run("task_add", { tasks: [task()] }), { ok: false, rejected: "limit_reached" });
  assert.deepEqual(await run("task_update", { ref: first.id, status: "open" }), { ok: false, rejected: "limit_reached" });

  assert.equal((await run("plan_read")).ok, true);
  assert.equal((await run("plan_read")).ok, true);
  assert.deepEqual(await run("plan_read"), { ok: false, rejected: "limit_reached" });
  // Only the allowed writes reached the database.
  const plan = await store.getPlan(A, NOW);
  assert.equal(plan.exams.length, 3);
  assert.equal(plan.tasks.filter((item) => item.createdBy === "ai").length, 2);
});

test("a call with bad arguments still counts, and an unknown tool name is refused", async () => {
  const { store } = await setup();
  const { run } = await open(store);
  assert.deepEqual(await run("exam_add", "not json"), { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual(await run("exam_add", "[]"), { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual(await run("exam_add", "null"), { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual(await run("exam_add", { title: "Fourth try", examDate: "2026-11-01" }), { ok: false, rejected: "limit_reached" });
  assert.deepEqual(await run("task_delete", { ref: "T1" }), { ok: false, rejected: "unknown_tool" });
  assert.deepEqual(await run("exam_delete", { ref: "E1" }), { ok: false, rejected: "unknown_tool" });
});

test("arguments the schema does not list are refused, and the store's own validation reaches the model", async () => {
  const { store } = await setup();
  ok(await store.addExam(A, exam(), "user"));
  ok(await store.addTasks(A, [task()], "user"));
  // Each session has a budget of three calls per group, so every few checks get a fresh one.
  const exams = await open(store);
  assert.deepEqual(await exams.run("exam_add", { title: "Quiz", examDate: "2026-11-01", colour: "red" }), { ok: false, rejected: "invalid_arguments", field: "colour" });
  assert.deepEqual(await exams.run("exam_update", { ref: "E1", createdBy: "ai" }), { ok: false, rejected: "invalid_arguments", field: "createdBy" });
  assert.deepEqual(await exams.run("exam_add", { title: "Quiz", examDate: "2026-02-30" }), { ok: false, rejected: "invalid_date", field: "examDate" });

  const adds = await open(store);
  assert.deepEqual(await adds.run("task_add", { tasks: [task({ repeat: "daily" })] }), { ok: false, rejected: "invalid_arguments", field: "tasks[0].repeat" });
  assert.deepEqual(await adds.run("task_add", { tasks: [task(), task({ dueTime: "25:00" })] }), { ok: false, rejected: "invalid_time", field: "tasks[1].dueTime" });
  assert.deepEqual(await adds.run("task_add", { tasks: [] }), { ok: false, rejected: "invalid_count" });

  const updates = await open(store);
  assert.deepEqual(await updates.run("task_update", { ref: "T1", examId: "E1" }), { ok: false, rejected: "invalid_arguments", field: "examId" });
  assert.deepEqual(await updates.run("task_update", { ref: "T1", notebookId: "n" }), { ok: false, rejected: "invalid_arguments", field: "notebookId" });
  assert.deepEqual(await updates.run("task_update", { ref: "T1", status: "cancelled" }), { ok: false, rejected: "invalid", field: "status" });

  const profiles = await open(store);
  assert.deepEqual(await profiles.run("profile_update", { fields: "goal" }), { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual(await profiles.run("profile_update", { goal: "no wrapper" }), { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual(await profiles.run("profile_update", { fields: {} }), { ok: false, rejected: "empty" });

  const more = await open(store);
  assert.deepEqual(await more.run("profile_update", { fields: { region: "call 13800138000" } }), { ok: false, rejected: "sensitive", field: "region" });
  assert.deepEqual(await more.run("plan_read", { all: true }), { ok: false, rejected: "invalid_arguments" });
  for (const { session } of [exams, adds, updates, profiles, more]) assert.equal(session.changed(), false, "nothing was written");
  const plan = await store.getPlan(A, NOW);
  assert.deepEqual([plan.exams.length, plan.tasks.length, plan.profile], [1, 1, null]);
});

test("a ref is a label or an id; anything else, or a label of the other kind, is unknown_ref", async () => {
  const { store } = await setup();
  ok(await store.addExam(A, exam(), "user"));          // E1 = id-1
  ok(await store.addTasks(A, [task()], "user"));       // T1 = id-2
  ok(await store.addExam(B, exam({ title: "Not mine" }), "user"));
  const refused = { ok: false, rejected: "unknown_ref" };
  // A session allows three calls per group, so the checks are spread over several.
  const exams = await open(store);
  assert.deepEqual(await exams.run("exam_update", { ref: "E9", scope: "x" }), refused);
  assert.deepEqual(await exams.run("exam_update", { ref: "T1", scope: "x" }), refused, "a task label never names an exam");
  assert.deepEqual(await exams.run("exam_update", { ref: "no-such-id", scope: "x" }), refused);
  const odd = await open(store);
  assert.deepEqual(await odd.run("exam_update", { ref: 42, scope: "x" }), refused);
  assert.deepEqual(await odd.run("exam_update", { scope: "x" }), refused);
  assert.deepEqual(await odd.run("exam_update", { ref: " ", scope: "x" }), refused);
  const tasks = await open(store);
  assert.deepEqual(await tasks.run("task_update", { ref: "E1", status: "done" }), refused, "an exam label never names a task");
  assert.deepEqual(await tasks.run("task_update", { ref: "id-1", status: "done" }), refused, "an exam id is not a task");
  assert.deepEqual(await tasks.run("task_update", { ref: "T9", status: "done" }), refused);
  const other = (await store.getPlan(B, NOW)).exams[0]!.id;
  const links = await open(store);
  assert.deepEqual(await links.run("task_add", { tasks: [task({ examId: "E7" })] }), { ...refused, field: "tasks[0].examId" });
  assert.deepEqual(await links.run("task_add", { tasks: [task({ examId: other })] }), { ...refused, field: "tasks[0].examId" });
  assert.deepEqual(await links.run("task_add", { tasks: [task({ examId: "T1" })] }), { ...refused, field: "tasks[0].examId" });
  for (const { session } of [exams, odd, tasks, links]) assert.equal(session.changed(), false);
  assert.equal((await (await open(store)).run("exam_update", { ref: "e1", scope: "lower case works" })).ok, true);
  assert.equal((await store.getPlan(B, NOW)).exams[0]!.scope, "Chapters 5-6", "the other learner's exam is untouched");
});

test("rows the learner made cannot be renamed or re-filed by the AI; dates, time, scope and status are open", async () => {
  const { store } = await setup();
  const mine = ok(await store.addExam(A, exam({ title: "Learner's exam" }), "user")).exam;
  const aiExam = ok(await store.addExam(A, exam({ title: "AI's exam", examDate: "2026-11-20" }), "ai")).exam;
  const mineTask = ok(await store.addTasks(A, [task({ title: "Learner's task" })], "user")).tasks[0]!;
  const aiTask = ok(await store.addTasks(A, [task({ title: "AI's task" })], "ai")).tasks[0]!;

  const learnerRows = await open(store);
  assert.deepEqual(await learnerRows.run("exam_update", { ref: mine.id, title: "Renamed" }), { ok: false, rejected: "user_owned_field", fields: ["title"] });
  assert.deepEqual(await learnerRows.run("exam_update", { ref: mine.id, title: "Renamed", subject: "physics", examDate: "2026-11-18" }), { ok: false, rejected: "user_owned_field", fields: ["title", "subject"] });
  const dated = await learnerRows.run("exam_update", { ref: mine.id, examDate: "2026-11-18", scope: "More", status: "done" });
  assert.equal(dated.ok, true, JSON.stringify(dated));
  assert.deepEqual(await learnerRows.run("task_update", { ref: mineTask.id, kind: "homework" }), { ok: false, rejected: "user_owned_field", fields: ["kind"] });
  assert.deepEqual(await learnerRows.run("task_update", { ref: mineTask.id, title: "x", subject: "math" }), { ok: false, rejected: "user_owned_field", fields: ["title", "subject"] });
  const moved = await learnerRows.run("task_update", { ref: mineTask.id, dueDate: "2026-10-30", dueTime: "07:15", status: "done" });
  assert.equal(moved.ok, true, JSON.stringify(moved));

  const aiRows = await open(store);
  assert.equal((await aiRows.run("exam_update", { ref: aiExam.id, title: "AI renamed", subject: "physics" })).ok, true);
  assert.equal((await aiRows.run("task_update", { ref: aiTask.id, title: "AI renamed", kind: "review" })).ok, true);

  const plan = await store.getPlan(A, NOW);
  const taskRow = (id: string) => plan.tasks.find((item) => item.id === id)!;
  const examRow = (id: string) => plan.exams.find((item) => item.id === id)!;
  assert.deepEqual([examRow(mine.id).title, examRow(mine.id).subject, examRow(mine.id).status, examRow(mine.id).examDate], ["Learner's exam", "math", "done", "2026-11-18"]);
  assert.deepEqual([taskRow(mineTask.id).title, taskRow(mineTask.id).kind, taskRow(mineTask.id).dueDate, taskRow(mineTask.id).dueTime, taskRow(mineTask.id).status], ["Learner's task", "study", "2026-10-30", "07:15", "done"]);
  assert.deepEqual([examRow(aiExam.id).title, taskRow(aiTask.id).title, taskRow(aiTask.id).kind], ["AI renamed", "AI renamed", "review"]);
});

// ---------- profile ----------

test("profile_update: the portrait and friends are not writable, and fields the learner edited come back as edited_by_user", async () => {
  const { store } = await setup();
  ok(await store.saveProfile(A, { goal: "Reach 90", gradeYear: 2 }, "user", null));
  const { run, session } = await open(store);
  assert.deepEqual(await run("profile_update", { fields: { portrait: "Visual learner" } }), { ok: false, rejected: "not_allowed", fields: ["portrait"] });
  assert.deepEqual(await run("profile_update", { fields: { portraitDisabled: false, portrait: null, onboarded: true } }),
    { ok: false, rejected: "not_allowed", fields: ["portrait", "portraitDisabled", "onboarded"] });
  // One locked field refuses the whole call: nothing in it is written.
  assert.deepEqual(await run("profile_update", { fields: { goal: "Reach 95", weeklyMinutes: 200 } }), { ok: false, rejected: "edited_by_user", fields: ["goal"] });
  assert.equal(session.changed(), false);
  const profile = (await store.getPlan(A, NOW)).profile!;
  assert.deepEqual([profile.goal, profile.weeklyMinutes, profile.portrait, profile.revision], ["Reach 90", null, null, 1]);
  const later = await open(store);
  assert.equal((await later.run("profile_update", { fields: { weeklyMinutes: 200 } })).ok, true);
  assert.equal(later.session.changed(), true);
  assert.equal((await store.getPlan(A, NOW)).profile?.weeklyMinutes, 200);
});

test("profile_update: a stale revision is read again and tried once more, no more", async () => {
  const { store } = await setup();
  ok(await store.saveProfile(A, { goal: "Reach 90" }, "user", null));
  const saves: Array<number | null> = [];
  const { run } = await open(store, { wrap: (inner) => ({ ...inner, saveProfile: (userId, patch, actor, revision) => { saves.push(revision); return inner.saveProfile(userId, patch, actor, revision); } }) });
  // The learner saves something while the answer is being written.
  ok(await store.saveProfile(A, { region: "Zhejiang" }, "user", 1));
  const result = await run("profile_update", { fields: { gradeYear: 3 } });
  assert.deepEqual(result, { ok: true, updated: ["gradeYear"] });
  assert.deepEqual(saves, [1, 2]);
  const profile = (await store.getPlan(A, NOW)).profile!;
  assert.deepEqual([profile.goal, profile.region, profile.gradeYear, profile.revision], ["Reach 90", "Zhejiang", 3, 3]);
  // The session keeps the new revision for its next call.
  saves.length = 0;
  assert.equal((await run("profile_update", { fields: { weeklyMinutes: 90 } })).ok, true);
  assert.deepEqual(saves, [3]);

  const always: StudentPlanStore = { ...store, saveProfile: async () => { saves.push(-1); return { ok: false, reason: "stale_revision" }; } };
  saves.length = 0;
  const stuck = await (await open(always)).run("profile_update", { fields: { gradeYear: 1 } });
  assert.deepEqual(stuck, { ok: false, rejected: "stale_revision" });
  assert.deepEqual(saves, [-1, -1], "tried exactly twice");
});

test("profile_update with no profile yet creates one; a first save that loses a race is retried", async () => {
  const { store } = await setup();
  const { run } = await open(store);
  assert.equal((await run("profile_update", { fields: { subjects: ["math"] } })).ok, true);
  assert.deepEqual((await store.getPlan(A, NOW)).profile?.subjects, ["math"]);
  const racing = await setup();
  const { run: raced } = await open(racing.store);
  ok(await racing.store.saveProfile(A, { goal: "Won the race" }, "user", null));
  assert.equal((await raced("profile_update", { fields: { gradeYear: 1 } })).ok, true);
  const profile = (await racing.store.getPlan(A, NOW)).profile!;
  assert.deepEqual([profile.goal, profile.gradeYear], ["Won the race", 1]);
});

// ---------- bookkeeping ----------

test("exam_update and task_update compare against the row as it is now (revision null), as the AI", async () => {
  const { store } = await setup();
  ok(await store.addExam(A, exam(), "user"));
  ok(await store.addTasks(A, [task()], "user"));
  const calls: unknown[][] = [];
  const { run } = await open(store, { wrap: (inner) => ({ ...inner,
    updateExam: (...args) => { calls.push(["exam", ...args.slice(3)]); return inner.updateExam(...args); },
    updateTask: (...args) => { calls.push(["task", ...args.slice(3)]); return inner.updateTask(...args); } }) });
  // The row changes after the snapshot: the tool still updates the current row instead of failing on an old revision.
  ok(await store.updateExam(A, "id-1", { scope: "Changed by the learner" }, "user", 1));
  ok(await store.updateTask(A, "id-2", { dueDate: "2026-10-28" }, "user", 1));
  assert.equal((await run("exam_update", { ref: "E1", status: "done" })).ok, true);
  assert.equal((await run("task_update", { ref: "T1", status: "done" })).ok, true);
  assert.deepEqual(calls, [["exam", "ai", null], ["task", "ai", null]]);
  const plan = await store.getPlan(A, NOW);
  assert.equal(plan.exams[0]?.scope, "Changed by the learner");
  assert.equal(plan.tasks[0]?.dueDate, "2026-10-28");
});

test("changed() is true after a write succeeded and not before, not after a refusal or a read", async () => {
  const { store } = await setup();
  ok(await store.addExam(A, exam({ title: "Learner's" }), "user"));
  const { run, session } = await open(store);
  assert.equal(session.changed(), false);
  await run("plan_read");
  await run("exam_update", { ref: "E1", title: "Not allowed" });
  await run("exam_update", { ref: "E5", scope: "x" });
  await run("task_add", "oops");
  assert.equal(session.changed(), false);
  await run("exam_add", { title: "New", examDate: "2026-11-02" });
  assert.equal(session.changed(), true);
});

test("a storage failure is reported to the model, logged without the learner's data, and does not throw", async () => {
  const { store } = await setup();
  const logged: Array<[string, Record<string, unknown>]> = [];
  const broken: StudentPlanStore = { ...store, addExam: async () => { throw new StudentPlanStoreError("student_plan_exam_failed"); },
    getPlan: async () => { throw new Error("db down"); } };
  const { run, session } = await open(store, { log: (event, detail) => logged.push([event, detail]), wrap: () => broken });
  assert.deepEqual(await run("exam_add", { title: "Secret title", examDate: "2026-11-01" }), { ok: false, rejected: "plan_unavailable" });
  assert.deepEqual(await run("plan_read"), { ok: false, rejected: "plan_unavailable" });
  assert.equal(session.changed(), false);
  assert.deepEqual(logged.map(([event]) => event), ["student_plan_tool_failed", "student_plan_tool_failed"]);
  assert.doesNotMatch(JSON.stringify(logged), /Secret title/);
  // A fenced account (deletion in progress) is the same kind of failure.
  const fenced: StudentPlanStore = { ...store, addExam: async () => { throw new StudentPlanStoreError("study_account_fenced"); } };
  assert.deepEqual(await (await open(store, { wrap: () => fenced })).run("exam_add", { title: "x", examDate: "2026-11-01" }), { ok: false, rejected: "plan_unavailable" });
});

test("a refusal or a read asks for another pass so the model can answer; a plain success does not", async () => {
  const { store } = await setup();
  ok(await store.addExam(A, exam({ title: "Learner's" }), "user"));
  const { session } = await open(store);
  const call = (name: string, args: unknown) => session.execute({ id: "c", name, arguments: JSON.stringify(args) });
  assert.equal((await call("exam_add", { title: "New", examDate: "2026-11-02" })).requiresContinuation, undefined);
  assert.equal((await call("exam_update", { ref: "E1", title: "No" })).requiresContinuation, true);
  assert.equal((await call("plan_read", {})).requiresContinuation, true);
});

// ---------- learning-state tools ----------

type ServiceCall = { name: string; raw: any };
function stubService(respond: (call: ServiceCall) => unknown = () => ({ source: "cloud_synced", items: [] })) {
  const calls: ServiceCall[] = [];
  return { calls, service: { call: async (name: any, raw: unknown) => { calls.push({ name, raw }); return respond({ name, raw }) as Record<string, unknown>; } } };
}
const learn = (session: ReturnType<typeof createLearningStateToolSession>, name: string, args: unknown = {}) =>
  session.execute({ id: "c", name, arguments: typeof args === "string" ? args : JSON.stringify(args) }).then((outcome) => outcome.forModel as Record<string, any>);

test("learning tools: three read-only queries mapped onto the MCP service, with the learner's time zone", async () => {
  assert.deepEqual(LEARNING_TOOL_DEFINITIONS.map((definition) => definition.function.name), ["learning_overview", "wrong_questions", "due_reviews"]);
  const { calls, service } = stubService();
  const session = createLearningStateToolSession(service, "America/Los_Angeles");
  assert.equal((await learn(session, "learning_overview")).ok, true);
  await learn(session, "wrong_questions", { subject: "math", notebookId: "nb-1", offset: 20 });
  await learn(session, "due_reviews", { subject: "physics" });
  assert.deepEqual(calls, [
    { name: "get_learning_overview", raw: { timeZone: "America/Los_Angeles" } },
    { name: "list_wrong_questions", raw: { subject: "math", notebookId: "nb-1", offset: 20, limit: LEARNING_LIST_DEFAULT } },
    { name: "list_due_reviews", raw: { subject: "physics", limit: LEARNING_LIST_DEFAULT, timeZone: "America/Los_Angeles" } },
  ]);
  // Every request is one the real service accepts (strict schemas).
  for (const call of calls) assert.doesNotThrow(() => (learningStateSchemas as Record<string, { parse: (value: unknown) => unknown }>)[call.name]!.parse(call.raw), call.name);
});

test("learning tools: one question in full, limits clamped, arguments checked, at most three calls", async () => {
  const { calls, service } = stubService((call) => call.name === "get_wrong_question" ? { question: { id: "q1" } } : { items: [] });
  const session = createLearningStateToolSession(service, "Asia/Shanghai");
  const one = await learn(session, "wrong_questions", { questionId: "q1" });
  assert.equal(one.ok, true);
  assert.deepEqual(one.question, { id: "q1" });
  assert.deepEqual(calls[0], { name: "get_wrong_question", raw: { questionId: "q1" } });
  await learn(session, "due_reviews", { limit: 500 });
  assert.equal(calls[1]!.raw.limit, LEARNING_LIST_MAX);
  await learn(session, "wrong_questions", { limit: 3 });
  assert.equal(calls[2]!.raw.limit, 3);
  assert.deepEqual(await learn(session, "learning_overview"), { ok: false, rejected: "limit_reached" });
  assert.equal(calls.length, LEARNING_TOOL_CALLS_PER_ANSWER);

  const fresh = () => createLearningStateToolSession(stubService().service, "UTC");
  assert.deepEqual(await learn(fresh(), "learning_overview", { timeZone: "Mars/Base" }), { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual(await learn(fresh(), "wrong_questions", { questionId: "q1", subject: "math" }), { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual(await learn(fresh(), "wrong_questions", { questionId: 5 }), { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual(await learn(fresh(), "due_reviews", { questionId: "q1" }), { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual(await learn(fresh(), "wrong_questions", "{oops"), { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual(await learn(fresh(), "list_memories"), { ok: false, rejected: "unknown_tool" });
});

test("learning tools: a failure is reported, never thrown; long text is cut", async () => {
  const failing = (error: unknown) => createLearningStateToolSession({ call: async () => { throw error; } }, "UTC");
  assert.deepEqual(await learn(failing(Object.assign(new Error("down"), { statusCode: 503, reason: "learning_state_unavailable" })), "learning_overview"), { ok: false, rejected: "learning_state_unavailable" });
  assert.deepEqual(await learn(failing(new Error("anything")), "due_reviews"), { ok: false, rejected: "learning_state_unavailable" });
  assert.deepEqual(await learn(failing(Object.assign(new Error("none"), { statusCode: 404, reason: "learning_record_not_found" })), "wrong_questions", { questionId: "x" }), { ok: false, rejected: "not_found" });
  assert.deepEqual(await learn(failing(Object.assign(new Error("bad"), { name: "ZodError" })), "wrong_questions"), { ok: false, rejected: "invalid_arguments" });

  const long = "t".repeat(LEARNING_TEXT_LIMIT + 500);
  const { service } = stubService(() => ({ question: { takeaway: long, nested: [long, "short"] }, count: 3 }));
  const result = await learn(createLearningStateToolSession(service, "UTC"), "wrong_questions", { questionId: "q" });
  assert.equal(Array.from(result.question.takeaway).length, LEARNING_TEXT_LIMIT);
  assert.equal(result.question.nested[1], "short");
  assert.equal(result.count, 3);
});

// ---------- the loader ----------

const MEMORY = { text: "MEMORY-TEXT", contextText: "MEMORY-TEXT", searchText: "MEMORY-TEXT", toolRules: "MEMORY-RULES", markUsed() {},
  tools: { definitions: [{ type: "function", function: { name: "memory_search", parameters: {} } }, { type: "function", function: { name: "memory_add", parameters: {} } }], execute: async () => ({ forModel: {} }) },
  searchTools: { definitions: [{ type: "function", function: { name: "memory_search", parameters: {} } }], execute: async () => ({ forModel: {} }) } };

async function seededPlan() {
  const { d1, store } = await setup();
  ok(await store.saveProfile(A, { gradeYear: 2, subjects: ["math", "physics"], weeklyMinutes: 300, goal: "PRIVATE-GOAL", worrySubject: "physics", worryNote: "PRIVATE-WORRY" }, "user", null));
  ok(await store.saveProfile(A, { portrait: "PRIVATE-PORTRAIT" }, "ai", 1));
  ok(await store.addExam(A, exam(), "user"));
  ok(await store.addTasks(A, [task({ kind: "homework", title: "Worksheet 4", dueDate: "2026-10-24" }), task({ title: "PRIVATE-STUDY-TASK" })], "user"));
  return { d1, store };
}

const turnInput = (extra: Partial<StudentPlanLoaderInput> = {}): StudentPlanLoaderInput => ({
  client: {} as never, user: { id: A, user_metadata: { learning_stage: "middle" } }, teacherTurn: true, classmateTurn: false, memoryToolsAllowed: true,
  generate: true, reference: true, mode: "chat", phase: "default", timeZone: "Asia/Shanghai", now: NOW, ...extra,
});
const toolNames = (session?: { definitions: readonly { function: { name: string } }[] }) => (session?.definitions ?? []).map((definition) => definition.function.name);

test("loader: the teacher gets the block, plan tools and rules; a paid account also gets the learning tools", async () => {
  const { d1 } = await seededPlan();
  const { service } = stubService();
  const env = { STUDENT_PLAN_ENABLED: "true", STUDY_DB: d1 };
  const paid = createStudentPlanLoader({ env, loadFeatures: async () => ({ cloudBackup: true }), learningService: () => service });
  const turn = (await paid(turnInput()))!;
  assert.match(turn.teacherText!, /^## About this learner \(study plan\)\nLevel: middle school, year 2/);
  assert.match(turn.teacherText!, /PRIVATE-GOAL/);
  assert.match(turn.teacherText!, /- T1 \[homework\] Worksheet 4 — due 2026-10-24 \(tomorrow\)/);
  assert.match(turn.teacherText!, /Refer to items by their labels/);
  assert.equal(turn.classText, undefined);
  assert.deepEqual(toolNames(turn.planTools), ["profile_update", "exam_add", "exam_update", "task_add", "task_update", "plan_read"]);
  assert.deepEqual(toolNames(turn.learningTools), ["learning_overview", "wrong_questions", "due_reviews"]);
  assert.match(turn.toolRules!, /^## Study plan tools/);
  // Labels in the text are the labels the tools resolve.
  const updated = await turn.planTools!.execute({ id: "c", name: "task_update", arguments: JSON.stringify({ ref: "T1", status: "done" }) });
  assert.equal(updated.forModel.ok, true, JSON.stringify(updated.forModel));
  assert.equal(turn.planTools!.changed(), true);

  const free = createStudentPlanLoader({ env, loadFeatures: async () => ({ cloudBackup: false }), learningService: () => service });
  const freeTurn = (await free(turnInput()))!;
  assert.equal(freeTurn.learningTools, undefined);
  assert.equal(toolNames(freeTurn.planTools).length, 6);
  const unknown = createStudentPlanLoader({ env, loadFeatures: async () => { throw new Error("entitlement unavailable"); }, learningService: () => service });
  assert.equal((await unknown(turnInput()))!.learningTools, undefined, "a failed plan lookup means no learning tools");
});

test("loader: a classmate gets only the short class block, with no tools and nothing private", async () => {
  const { d1 } = await seededPlan();
  let entitlementLookups = 0;
  const loader = createStudentPlanLoader({ env: { STUDENT_PLAN_ENABLED: "true", STUDY_DB: d1 }, loadFeatures: async () => { entitlementLookups += 1; return { cloudBackup: true }; } });
  const turn = (await loader(turnInput({ teacherTurn: false, classmateTurn: true })))!;
  assert.deepEqual(Object.keys(turn), ["classText"]);
  assert.match(turn.classText!, /^## Class context \(shared by your teacher\)\nLevel: middle school, year 2\nSubjects: math, physics\nUpcoming exams:\n- Math midterm \(math\)/);
  assert.match(turn.classText!, /Worksheet 4 \(?.*due 2026-10-24/);
  assert.doesNotMatch(turn.classText!, /PRIVATE|T1|E1/);
  assert.equal(entitlementLookups, 0, "no plan lookup for a classmate");
});

test("loader: without the switch, the \"use memories\" setting, a memory mode or a role there is nothing at all", async () => {
  const { d1 } = await seededPlan();
  const env = { STUDENT_PLAN_ENABLED: "true", STUDY_DB: d1 };
  const loader = createStudentPlanLoader({ env, loadFeatures: async () => ({ cloudBackup: true }) });
  assert.ok(await loader(turnInput()));
  assert.equal(await loader(turnInput({ reference: false })), null);
  assert.equal(await loader(turnInput({ phase: "question_extraction" })), null);
  assert.equal(await loader(turnInput({ mode: "find_mistakes" })), null);
  assert.equal(await loader(turnInput({ teacherTurn: false, classmateTurn: false })), null);
  for (const flag of [undefined, "", "1", "false", "TRUE"]) {
    assert.equal(await createStudentPlanLoader({ env: { STUDENT_PLAN_ENABLED: flag, STUDY_DB: d1 } })(turnInput()), null, String(flag));
  }
  assert.equal(await createStudentPlanLoader({ env: { STUDENT_PLAN_ENABLED: "true" } })(turnInput()), null, "no database bound");
  // When off, the clock is not even read.
  let reads = 0;
  await createStudentPlanLoader({ env: {} })(turnInput({ now: () => { reads += 1; return NOW; } }));
  assert.equal(reads, 0);
});

test("loader: opting out of memory tools keeps the block but no tools; \"remember from conversations\" off keeps learning tools but no writes", async () => {
  const { d1 } = await seededPlan();
  const { service } = stubService();
  const loader = createStudentPlanLoader({ env: { STUDENT_PLAN_ENABLED: "true", STUDY_DB: d1 }, loadFeatures: async () => ({ cloudBackup: true }), learningService: () => service });
  const noTools = (await loader(turnInput({ memoryToolsAllowed: false })))!;
  assert.deepEqual(Object.keys(noTools), ["teacherText"]);
  const readOnly = (await loader(turnInput({ generate: false })))!;
  assert.equal(readOnly.planTools, undefined);
  assert.equal(readOnly.toolRules, undefined);
  assert.ok(readOnly.teacherText);
  assert.doesNotMatch(readOnly.teacherText!, /Refer to items by their labels/, "no hint about plan tools the turn does not have");
  assert.equal(toolNames(readOnly.learningTools).length, 3);
});

test("loader: an empty plan gives the teacher onboarding context and tools", async () => {
  const { d1 } = await setup();
  const loader = createStudentPlanLoader({ env: { STUDENT_PLAN_ENABLED: "true", STUDY_DB: d1 }, loadFeatures: async () => ({ cloudBackup: false }) });
  const turn = (await loader(turnInput()))!;
  assert.match(turn.teacherText!, /Onboarding: pending/);
  assert.equal(toolNames(turn.planTools).length, 6);
  assert.equal(await loader(turnInput({ teacherTurn: false, classmateTurn: true })), null, "nothing to share with a classmate");
});

test("loader: a slow or failing plan read is logged and the turn goes on without it", async () => {
  const warnings: string[] = [];
  const log = (message: string) => warnings.push(message);
  const env = { STUDENT_PLAN_ENABLED: "true", STUDY_DB: {} as never };
  const hang: StudentPlanStore = { getPlan: () => new Promise(() => {}) } as never;
  const started = Date.now();
  assert.equal(await createStudentPlanLoader({ env, store: hang, timeoutMs: 30, log, loadFeatures: async () => ({ cloudBackup: true }) })(turnInput()), null);
  assert.ok(Date.now() - started < 1000, "gave up quickly");
  const failing: StudentPlanStore = { getPlan: async () => { throw new StudentPlanStoreError("student_plan_read_failed"); } } as never;
  assert.equal(await createStudentPlanLoader({ env, store: failing, log, loadFeatures: async () => ({ cloudBackup: true }) })(turnInput()), null);
  assert.deepEqual(warnings, ["student_plan_unavailable", "student_plan_unavailable"]);
});

// ---------- in the answer ----------

const OWNER = A;
const tool = (name: string) => ({ type: "function", function: { name, parameters: {} } });
const sseChunk = (delta: object, finish: string | null = null, usage?: object) =>
  `data: ${JSON.stringify({ id: "p", choices: [{ delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;

async function answer(options: {
  metadata?: Record<string, unknown>; body?: Record<string, unknown>; env?: Record<string, unknown>; paid?: boolean; loader?: any;
  store?: StudentPlanStore; toolCall?: { name: string; arguments: unknown }; d1?: any; messageText?: string;
} = {}) {
  const seeded = options.d1 ? { d1: options.d1 } : await seededPlan();
  const requests: any[] = [];
  const { service } = stubService();
  const env = { DEEPSEEK_API_KEY: "offline", STUDENT_PLAN_ENABLED: "true", STUDY_DB: seeded.d1, ...options.env };
  const loadStudentPlan = options.loader === undefined
    ? createStudentPlanLoader({ env: env as never, loadFeatures: async () => ({ cloudBackup: options.paid ?? true }), learningService: () => service, ...(options.store ? { store: options.store } : {}) })
    : options.loader;
  const handler = createAskClaudeHandler({ env: env as never, getClient: () => ({}), now: () => NOW.getTime(),
    requireUser: async () => ({ id: OWNER, user_metadata: options.metadata ?? { learning_stage: "middle" } }), unlimitedMode: true,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    loadPromptMemories: async () => MEMORY as never, loadSearchTools: async () => null,
    loadHistoryTools: () => ({ definitions: [tool("history_search")], execute: async () => ({ forModel: { ok: true, results: [] } }) }),
    ...(loadStudentPlan === null ? {} : { loadStudentPlan }),
    fetchImpl: async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body)); requests.push(request);
      const usage = { prompt_tokens: 20, completion_tokens: 10 };
      if (options.toolCall && requests.length === 1) {
        return new Response(sseChunk({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: options.toolCall.name, arguments: JSON.stringify(options.toolCall.arguments) } }] }, "tool_calls", usage) + "data: [DONE]\n\n",
          { headers: { "Content-Type": "text/event-stream" } });
      }
      return request.stream
        ? new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "One step." }, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } })
        : Response.json({ choices: [{ message: { content: "One step." }, finish_reason: "stop" }], usage });
    } } as never);
  const response: any = await handler({ httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "general", mode: "chat",
    messages: [{ role: "user", content: options.messageText ?? "Help me plan" }], timeZone: "Asia/Shanghai", ...options.body }) } as never);
  assert.equal(response.statusCode, 200, String(response.body));
  const request = requests[0];
  return { names: (request.tools || []).map((item: any) => item.function.name) as string[], system: String(request.messages[0].content), requests, seeded };
}

const PLAN_TOOLS = ["profile_update", "exam_add", "exam_update", "task_add", "task_update", "plan_read"];
const LEARNING_TOOLS = ["learning_overview", "wrong_questions", "due_reviews"];

test("answer: the teacher's prompt carries the rules before the records and the block after the memories; the clock stays last", async () => {
  const { names, system } = await answer();
  assert.deepEqual(names, ["memory_search", "memory_add", "history_search", ...PLAN_TOOLS, ...LEARNING_TOOLS]);
  const at = (text: string) => { const index = system.indexOf(text); assert.ok(index >= 0, `${text} is in the prompt`); return index; };
  const order = [at("## Past conversations"), at("MEMORY-RULES"), at("## Study plan tools"), at("MEMORY-TEXT"), at("## About this learner (study plan)"), at("Now: Friday 2026-10-23, around 16:00 (Asia/Shanghai).")];
  assert.deepEqual([...order].sort((a, b) => a - b), order, "fixed rules, memory rules, plan rules, memories, learner block, clock");
  assert.ok(system.endsWith("Now: Friday 2026-10-23, around 16:00 (Asia/Shanghai)."));
  assert.match(system, /E1 Math midterm \(math\) — 2026-11-15, in 23 days/);
  assert.doesNotMatch(system, /Class context/);
});

test("answer: the teacher on the teammates page gets the same; a classmate gets only the class block and no plan or learning tools", async () => {
  const teacher = await answer({ body: { teammate: { version: 1, id: "teacher" } } });
  assert.ok(PLAN_TOOLS.every((name) => teacher.names.includes(name)) && LEARNING_TOOLS.every((name) => teacher.names.includes(name)));
  assert.match(teacher.system, /## About this learner/);

  const mate = await answer({ body: { teammate: { version: 1, id: "mate-0000a002" } } });
  assert.deepEqual(mate.names, ["memory_search"], "a classmate's tools are what they were: the read-only memory search");
  assert.match(mate.system, /## Class context \(shared by your teacher\)\nLevel: middle school, year 2\nSubjects: math, physics\nUpcoming exams:/);
  assert.doesNotMatch(mate.system, /About this learner|Study plan tools|PRIVATE|plan_read/);
  assert.ok(mate.system.indexOf("MEMORY-TEXT") < mate.system.indexOf("## Class context"), "the class block follows the memories");
  assert.ok(mate.system.endsWith("(Asia/Shanghai)."), "the clock is still last");
});

test("answer: generate off keeps the block and the queries but not the write tools or their rules", async () => {
  const { names, system } = await answer({ metadata: { memory_settings: { reference: true, generate: false } } });
  assert.ok(!names.some((name) => PLAN_TOOLS.includes(name)), names.join());
  assert.ok(LEARNING_TOOLS.every((name) => names.includes(name)));
  assert.match(system, /## About this learner/);
  assert.doesNotMatch(system, /## Study plan tools|Refer to items by their labels/);
});

test("answer: memory off (reference false) means no block, no rules and no plan or learning tools", async () => {
  const { names, system } = await answer({ metadata: { memory_settings: { reference: false, generate: true } } });
  assert.deepEqual(names, []);
  assert.doesNotMatch(system, /About this learner|Study plan tools|PRIVATE/);
  const optedOut = await answer({ body: { memoryTools: false } });
  assert.deepEqual(optedOut.names, []);
  assert.match(optedOut.system, /## About this learner/, "the records are context; only the tools are switched off");
  assert.doesNotMatch(optedOut.system, /## Study plan tools/);
});

test("answer: a free account has the plan tools but no learning queries", async () => {
  const { names } = await answer({ paid: false });
  assert.deepEqual(names, ["memory_search", "memory_add", "history_search", ...PLAN_TOOLS]);
});

test("answer: with the switch off the prompt and the tools are exactly what they were", async () => {
  const off = await answer({ env: { STUDENT_PLAN_ENABLED: undefined } });
  const without = await answer({ loader: async () => null });
  assert.deepEqual(off.names, ["memory_search", "memory_add", "history_search"]);
  assert.deepEqual(off.requests[0], without.requests[0], "the whole provider request is byte for byte the same");
  assert.doesNotMatch(off.system, /About this learner|Study plan tools|Class context/);
  // The classmate's prompt as well.
  const mate = await answer({ env: { STUDENT_PLAN_ENABLED: "false" }, body: { teammate: { version: 1, id: "mate-0000a002" } } });
  const mateWithout = await answer({ loader: async () => null, body: { teammate: { version: 1, id: "mate-0000a002" } } });
  assert.deepEqual(mate.requests[0], mateWithout.requests[0]);
});

test("answer: a plan read that times out or fails does not stop the answer", async () => {
  const warnings: string[] = [];
  const hang = { getPlan: () => new Promise(() => {}) } as never;
  const slow = await answer({ loader: createStudentPlanLoader({ env: { STUDENT_PLAN_ENABLED: "true", STUDY_DB: {} as never }, store: hang, timeoutMs: 20, log: (message) => warnings.push(message) }) });
  assert.deepEqual(slow.names, ["memory_search", "memory_add", "history_search"]);
  assert.doesNotMatch(slow.system, /About this learner|Study plan tools/);
  const broken = await answer({ loader: async () => { throw new Error("loader bug"); } });
  assert.deepEqual(broken.names, ["memory_search", "memory_add", "history_search"]);
  assert.deepEqual(warnings, ["student_plan_unavailable"]);
});

test("answer: a plan tool the model calls runs in the answer loop and writes for this learner", async () => {
  const { d1 } = await seededPlan();
  const result = await answer({ d1, toolCall: { name: "exam_add", arguments: { title: "Chemistry quiz", subject: "chemistry", examDate: "2026-11-03" } } });
  assert.equal(result.requests.length, 2, "the model got a second pass after the tool ran");
  const toolMessage = result.requests[1].messages.find((message: any) => message.role === "tool");
  assert.match(String(toolMessage.content), /"ok":true/);
  const plan = await createStudentPlanStore(d1).getPlan(A, NOW);
  assert.ok(plan.exams.some((item) => item.title === "Chemistry quiz" && item.createdBy === "ai"));

  const refused = await answer({ d1, toolCall: { name: "profile_update", arguments: { fields: { portrait: "Impatient" } } } });
  const message = refused.requests[1].messages.find((item: any) => item.role === "tool");
  assert.match(String(message.content), /"rejected":"not_allowed"/);
  assert.equal((await createStudentPlanStore(d1).getPlan(A, NOW)).profile?.portrait, "PRIVATE-PORTRAIT");
});

test("answer: a tool name the turn does not have is refused by the loop and never reaches the plan", async () => {
  // A classmate's turn has no plan tools: a call to one gets unknown_tool and nothing is written.
  const { d1 } = await seededPlan();
  const result = await answer({ d1, body: { teammate: { version: 1, id: "mate-0000a002" } }, toolCall: { name: "exam_add", arguments: { title: "Sneaky", examDate: "2026-11-03" } } });
  const toolMessage = result.requests[1]?.messages.find((message: any) => message.role === "tool");
  if (toolMessage) assert.doesNotMatch(String(toolMessage.content), /"ok":true/);
  assert.ok(!(await createStudentPlanStore(d1).getPlan(A, NOW)).exams.some((item) => item.title === "Sneaky"));
});

test("the study-answer wiring adds no Chinese to the checked code", async () => {
  for (const file of ["context", "tools", "learningTools", "turn"]) {
    assert.doesNotMatch(await readFile(new URL(`../cloudflare/api/studentPlan/${file}.ts`, import.meta.url), "utf8"), /[㐀-鿿]/, file);
  }
});


test("onboarding: pending only with write tools and missing basics; profile_update clears it", async () => {
  const { d1, store } = await setup();
  const loader = createStudentPlanLoader({ env: { STUDENT_PLAN_ENABLED: "true", STUDY_DB: d1 }, loadFeatures: async () => ({ cloudBackup: false }) });
  const input = turnInput({ user: { id: A, user_metadata: {} } });
  assert.match((await loader(input))!.teacherText!, /Onboarding: pending/);
  for (const readOnly of [turnInput({ generate: false }), turnInput({ memoryToolsAllowed: false })]) {
    assert.doesNotMatch((await loader(readOnly))?.teacherText ?? "", /Onboarding: pending/);
  }
  const { run } = await open(store);
  assert.equal((await run("profile_update", { fields: { subjects: ["math"] } })).ok, true);
  assert.match((await loader(input))!.teacherText!, /Onboarding: pending/);
  assert.equal((await run("profile_update", { fields: { gradeYear: 2 } })).ok, true);
  const learned = (await loader(input))!.teacherText!;
  assert.match(learned, /year 2/);
  assert.match(learned, /Subjects: math/);
  assert.doesNotMatch(learned, /Onboarding: pending/);
  assert.equal((await store.getPlan(A, NOW)).profile!.onboardedAt, null);
});

test("onboarding rules defer to homework, save facts and respect unsupported fields", () => {
  for (const rule of [/one or two study-choices/, /only one card/, /2-4 options/, /offer a skip/, /homework, help with it first/, /profile_update in the same turn/, /title and date are known/, /Do not ask again/, /then return to learning/, /cannot write school stage/]) {
    assert.match(STUDENT_PLAN_TOOL_RULES, rule);
  }
});

test("onboarding marker survives the context budget and labels match the visible records", async () => {
  const { store } = await seededPlan();
  const plan = await store.getPlan(A, NOW);
  plan.profile!.goal = "x".repeat(1200);
  const view = { plan, now: NOW, stage: undefined, onboardingEnabled: true };
  plan.profile!.gradeYear = null;
  const text = renderStudentContext(view);
  assert.ok(Array.from(text).length <= TEACHER_CONTEXT_LIMIT);
  assert.match(text, /Onboarding: pending/);
  for (const label of labelsFor(view).keys()) assert.match(text, new RegExp(`- ${label} `));
});
