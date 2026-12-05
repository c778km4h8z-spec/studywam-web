import type { CloudflareEnv, D1DatabaseLike, D1PreparedStatementLike } from "../types.ts";
import {
  EXAM_REVIEW_WINDOW_DAYS, PLAN_ACTORS, PROFILE_FIELDS, STUDENT_PLAN_LIMITS, applyProfilePatch, isProfileSubject,
  validateExamInput, validateExamPatch, validateProfilePatch, validateTaskInput, validateTaskPatch,
  type EditedBy, type ExamStatus, type PlanActor, type PlanValidationReason, type ProfileSubject, type ProfileValues,
  type StudentProfile, type StudyExam, type StudyTask, type TaskInput, type TaskKind, type TaskStatus,
} from "../../../shared/studentPlan.ts";

/**
 * The student's profile, exams and study tasks on Cloudflare D1 (docs/STUDENT_ECOSYSTEM_PLAN.md S2, d1/0015_student_plan.sql).
 * D1 has no RLS, so every statement below binds the account as ?1 (test/student-plan-store.test.ts checks each one).
 * Multi-statement writes go through db.batch (one transaction); a conditional write is followed by a study_batch_abort
 * guard so a lost race or a full quota rolls the whole batch back. Off unless STUDENT_PLAN_ENABLED is "true" and
 * STUDY_DB is bound.
 */

export function studentPlanEnabled(env: Pick<CloudflareEnv, "STUDENT_PLAN_ENABLED" | "STUDY_DB">): boolean {
  return env.STUDENT_PLAN_ENABLED === "true" && Boolean(env.STUDY_DB);
}

/** Storage is unavailable or fenced (account deletion in progress). The handler answers 503. */
export class StudentPlanStoreError extends Error {
  readonly code: string;
  constructor(code: string, options?: { cause?: unknown }) {
    super(code, options);
    this.name = "StudentPlanStoreError";
    this.code = code;
  }
}

const PROFILE_COLUMNS = "grade_year, subjects, textbooks, region, weekly_minutes, goal, worry_subject, worry_note, portrait, portrait_disabled, edited_by, onboarded_at, created_at, updated_at, revision";
const EXAM_COLUMNS = "id, title, subject, exam_date, scope, status, created_by, created_at, updated_at, revision";
const TASK_COLUMNS = "id, kind, title, subject, due_date, due_time, exam_id, notebook_id, section_id, repeat, status, done_at, created_by, created_at, updated_at, revision";

/** Every statement this module prepares. calendar_token_hash (reserved for S9) is never selected. */
export const STUDENT_PLAN_SQL = {
  profile: `SELECT ${PROFILE_COLUMNS} FROM student_profile WHERE user_id = ?1`,
  // ?1 user ?2 grade_year ?3 subjects ?4 textbooks ?5 region ?6 weekly_minutes ?7 goal ?8 worry_subject ?9 worry_note
  // ?10 portrait ?11 portrait_disabled ?12 edited_by ?13 onboarded_at ?14 now
  insertProfile: `INSERT INTO student_profile (user_id, grade_year, subjects, textbooks, region, weekly_minutes, goal, worry_subject, worry_note, portrait, portrait_disabled, edited_by, onboarded_at, created_at, updated_at, revision)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14, 1)`,
  // Same ?1..?13, ?14 now, ?15 the revision the new state was computed from.
  updateProfile: `UPDATE student_profile SET grade_year = ?2, subjects = ?3, textbooks = ?4, region = ?5, weekly_minutes = ?6, goal = ?7,
  worry_subject = ?8, worry_note = ?9, portrait = ?10, portrait_disabled = ?11, edited_by = ?12, onboarded_at = ?13, updated_at = ?14, revision = revision + 1
WHERE user_id = ?1 AND revision = ?15`,
  // Right after the conditional write it guards. It touches no table, so the account is bound only to keep one rule
  // for every statement here.
  casGuard: `INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE changes() <> 1 AND ?1 IS NOT NULL`,

  // ?2 earliest exam_date of a done exam still listed
  exams: `SELECT ${EXAM_COLUMNS} FROM study_exams WHERE user_id = ?1 AND (status = 'upcoming' OR (status = 'done' AND exam_date >= ?2))
ORDER BY exam_date, created_at, id LIMIT 100`,
  exam: `SELECT ${EXAM_COLUMNS} FROM study_exams WHERE user_id = ?1 AND id = ?2`,
  examExists: `SELECT 1 AS found FROM study_exams WHERE user_id = ?1 AND id = ?2`,
  // ?2 the cap: refuses when the account already has that many upcoming exams dated ?3 or later (?3 is today minus
  // EXAM_REVIEW_WINDOW_DAYS: an exam left unmarked for longer than that no longer takes a place). Runs before the write.
  examLimitGuard: `INSERT INTO study_batch_abort(reason) SELECT 'student_plan_limit' WHERE (SELECT count(*) FROM study_exams WHERE user_id = ?1 AND status = 'upcoming' AND exam_date >= ?3) >= ?2`,
  // ?1 user ?2 id ?3 title ?4 subject ?5 exam_date ?6 scope ?7 created_by ?8 now
  insertExam: `INSERT INTO study_exams (user_id, id, title, subject, exam_date, scope, status, created_by, created_at, updated_at, revision)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'upcoming', ?7, ?8, ?8, 1)`,
  // ?1 user ?2 id ?3 title ?4 subject ?5 exam_date ?6 scope ?7 status ?8 now ?9 revision
  updateExam: `UPDATE study_exams SET title = ?3, subject = ?4, exam_date = ?5, scope = ?6, status = ?7, updated_at = ?8, revision = revision + 1
WHERE user_id = ?1 AND id = ?2 AND revision = ?9`,
  deleteExam: `DELETE FROM study_exams WHERE user_id = ?1 AND id = ?2`,
  // Tasks keep no dangling exam id. The revision moves so a concurrent edit built on the old row loses its CAS.
  detachExamTasks: `UPDATE study_tasks SET exam_id = NULL, updated_at = ?3, revision = revision + 1 WHERE user_id = ?1 AND exam_id = ?2`,

  // ?2 earliest close time of a done or skipped task still listed
  tasks: `SELECT ${TASK_COLUMNS} FROM study_tasks WHERE user_id = ?1 AND (status = 'open' OR (status IN ('done', 'skipped') AND coalesce(done_at, updated_at) >= ?2))
ORDER BY due_date, coalesce(due_time, '99:99'), created_at, id LIMIT 600`,
  task: `SELECT ${TASK_COLUMNS} FROM study_tasks WHERE user_id = ?1 AND id = ?2`,
  // ?2 how many tasks the write adds ?3 the cap: refuses when open tasks + ?2 would exceed it. Runs before the write.
  taskLimitGuard: `INSERT INTO study_batch_abort(reason) SELECT 'student_plan_limit' WHERE (SELECT count(*) FROM study_tasks WHERE user_id = ?1 AND status = 'open') + ?2 > ?3`,
  // ?2 cutoff: done or skipped tasks closed before it are removed.
  purgeClosedTasks: `DELETE FROM study_tasks WHERE user_id = ?1 AND status IN ('done', 'skipped') AND coalesce(done_at, updated_at) < ?2`,
  // ?1 user ?2 id ?3 kind ?4 title ?5 subject ?6 due_date ?7 due_time ?8 exam_id ?9 notebook_id ?10 section_id ?11 repeat ?12 created_by ?13 now
  insertTask: `INSERT INTO study_tasks (user_id, id, kind, title, subject, due_date, due_time, exam_id, notebook_id, section_id, repeat, status, done_at, created_by, created_at, updated_at, revision)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'open', NULL, ?12, ?13, ?13, 1)`,
  // ?1 user ?2 id ?3 kind ?4 title ?5 subject ?6 due_date ?7 due_time ?8 exam_id ?9 notebook_id ?10 section_id ?11 repeat
  // ?12 status ?13 done_at ?14 now ?15 revision
  updateTask: `UPDATE study_tasks SET kind = ?3, title = ?4, subject = ?5, due_date = ?6, due_time = ?7, exam_id = ?8, notebook_id = ?9, section_id = ?10,
  repeat = ?11, status = ?12, done_at = ?13, updated_at = ?14, revision = revision + 1
WHERE user_id = ?1 AND id = ?2 AND revision = ?15`,
  deleteTask: `DELETE FROM study_tasks WHERE user_id = ?1 AND id = ?2`,

  // Account deletion and the banned purge.
  deleteProfile: `DELETE FROM student_profile WHERE user_id = ?1`,
  deleteExams: `DELETE FROM study_exams WHERE user_id = ?1`,
  deleteTasks: `DELETE FROM study_tasks WHERE user_id = ?1`,
} as const;

export type PlanFailureReason =
  | PlanValidationReason
  | "invalid_count" | "stale_revision" | "limit_reached" | "not_found" | "exam_not_found"
  | "edited_by_user" | "forbidden" | "portrait_disabled";
export type PlanFailure = { ok: false; reason: PlanFailureReason; field?: string; fields?: string[] };

export type StudentPlan = { profile: StudentProfile | null; exams: StudyExam[]; tasks: StudyTask[] };

export interface StudentPlanStore {
  /** The profile (null before the first save), upcoming exams plus done ones from the last 30 days, open tasks plus closed ones from the last 7. */
  getPlan(userId: string, now?: Date): Promise<StudentPlan>;
  /** expectedRevision null means "there is no profile yet"; with a profile it must equal the stored revision. */
  saveProfile(userId: string, patch: unknown, actor: PlanActor, expectedRevision: number | null): Promise<{ ok: true; profile: StudentProfile } | PlanFailure>;
  addExam(userId: string, input: unknown, actor: PlanActor): Promise<{ ok: true; exam: StudyExam } | PlanFailure>;
  /** revision null updates whatever is stored (still compare-and-set against the row just read). */
  updateExam(userId: string, id: string, patch: unknown, actor: PlanActor, revision: number | null): Promise<{ ok: true; exam: StudyExam } | PlanFailure>;
  /** Students only; the handler never offers it to the AI. */
  deleteExam(userId: string, id: string): Promise<{ ok: true } | PlanFailure>;
  /** 1 to 14 tasks in one call. Also removes this account's tasks closed more than 90 days ago. */
  addTasks(userId: string, inputs: unknown, actor: PlanActor): Promise<{ ok: true; tasks: StudyTask[] } | PlanFailure>;
  updateTask(userId: string, id: string, patch: unknown, actor: PlanActor, revision: number | null): Promise<{ ok: true; task: StudyTask } | PlanFailure>;
  deleteTask(userId: string, id: string): Promise<{ ok: true } | PlanFailure>;
}

// ---------- rows ----------

type ProfileRow = {
  grade_year: number | null; subjects: string; textbooks: string; region: string | null; weekly_minutes: number | null;
  goal: string | null; worry_subject: string | null; worry_note: string | null; portrait: string | null;
  portrait_disabled: number; edited_by: string; onboarded_at: string | null; created_at: string; updated_at: string; revision: number;
};
type ExamRow = {
  id: string; title: string; subject: string | null; exam_date: string; scope: string | null; status: string; created_by: string;
  created_at: string; updated_at: string; revision: number;
};
type TaskRow = {
  id: string; kind: string; title: string; subject: string | null; due_date: string; due_time: string | null; exam_id: string | null;
  notebook_id: string | null; section_id: string | null; repeat: string | null; status: string; done_at: string | null;
  created_by: string; created_at: string; updated_at: string; revision: number;
};

function parseJson(text: string, fallback: unknown): unknown {
  try { return JSON.parse(text); } catch { return fallback; }
}

function profileFromRow(row: ProfileRow): StudentProfile {
  const subjects = parseJson(row.subjects, []);
  const textbooks = parseJson(row.textbooks, {});
  const editedBy = parseJson(row.edited_by, {});
  const objectEntries = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : []);
  return {
    gradeYear: row.grade_year === null ? null : Number(row.grade_year),
    subjects: Array.isArray(subjects) ? subjects.filter(isProfileSubject) : [],
    textbooks: Object.fromEntries(objectEntries(textbooks).filter(([subject, version]) => isProfileSubject(subject) && typeof version === "string")) as ProfileValues["textbooks"],
    region: row.region,
    weeklyMinutes: row.weekly_minutes === null ? null : Number(row.weekly_minutes),
    goal: row.goal,
    worrySubject: row.worry_subject as ProfileSubject | null,
    worryNote: row.worry_note,
    portrait: row.portrait,
    portraitDisabled: Number(row.portrait_disabled) === 1,
    editedBy: Object.fromEntries(objectEntries(editedBy).filter(([field, actor]) =>
      (PROFILE_FIELDS as readonly string[]).includes(field) && (PLAN_ACTORS as readonly unknown[]).includes(actor))) as EditedBy,
    onboardedAt: row.onboarded_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: Number(row.revision),
  };
}

function examFromRow(row: ExamRow): StudyExam {
  return {
    id: row.id, title: row.title, subject: row.subject as ProfileSubject | null, examDate: row.exam_date, scope: row.scope,
    status: row.status as ExamStatus, createdBy: row.created_by as PlanActor, createdAt: row.created_at, updatedAt: row.updated_at,
    revision: Number(row.revision),
  };
}

function taskFromRow(row: TaskRow): StudyTask {
  return {
    id: row.id, kind: row.kind as TaskKind, title: row.title, subject: row.subject as ProfileSubject | null, dueDate: row.due_date,
    dueTime: row.due_time, examId: row.exam_id, notebookId: row.notebook_id, sectionId: row.section_id, repeat: row.repeat,
    status: row.status as TaskStatus, doneAt: row.done_at, createdBy: row.created_by as PlanActor, createdAt: row.created_at,
    updatedAt: row.updated_at, revision: Number(row.revision),
  };
}

const DAY_MS = 86_400_000;
const message = (error: unknown) => String((error as { message?: unknown })?.message ?? error);
/** The reason a study_batch_abort guard raised: cas_miss, or batch_abort for the quota guard ('student_plan_limit' takes the ELSE branch). */
const abortReason = (error: unknown) => /(cas_miss|batch_abort)/.exec(message(error))?.[1] ?? null;
const failure = (result: { reason: PlanValidationReason; field?: string }): PlanFailure => ({ ok: false, ...result });
const STALE: PlanFailure = { ok: false, reason: "stale_revision" };
const LIMIT: PlanFailure = { ok: false, reason: "limit_reached" };
const NOT_FOUND: PlanFailure = { ok: false, reason: "not_found" };

export function createStudentPlanStore(db: D1DatabaseLike, options: { now?: () => Date; newId?: () => string } = {}): StudentPlanStore {
  const clock = () => options.now?.() ?? new Date();
  const newId = options.newId || (() => crypto.randomUUID());
  /** Upcoming exams dated before this (UTC date) no longer count against the cap. */
  const examCapCutoff = () => new Date(clock().getTime() - EXAM_REVIEW_WINDOW_DAYS * DAY_MS).toISOString().slice(0, 10);
  const sql = (text: string, ...values: unknown[]): D1PreparedStatementLike => db.prepare(text).bind(...values);
  /** Database failures become StudentPlanStoreError; a fenced account (deletion or ban purge in progress) keeps its own code. */
  const wrap = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
    try { return await run(); } catch (error) {
      if (error instanceof StudentPlanStoreError) throw error;
      throw new StudentPlanStoreError(/study_account_fenced/.test(message(error)) ? "study_account_fenced" : label, { cause: error });
    }
  };
  const examExists = async (userId: string, id: string | null | undefined) =>
    !id || Boolean(await sql(STUDENT_PLAN_SQL.examExists, userId, id).first());
  const lastRow = <T>(results: Array<{ results: T[] }>): T => {
    const row = results[results.length - 1]?.results?.[0];
    if (!row) throw new StudentPlanStoreError("student_plan_write_unconfirmed");
    return row;
  };

  return {
    getPlan: (userId, now = clock()) => wrap("student_plan_read_failed", async () => {
      const examCutoff = new Date(now.getTime() - STUDENT_PLAN_LIMITS.doneExamWindowDays * DAY_MS).toISOString().slice(0, 10);
      const taskCutoff = new Date(now.getTime() - STUDENT_PLAN_LIMITS.closedTaskWindowDays * DAY_MS).toISOString();
      const [profile, exams, tasks] = await db.batch<ProfileRow & ExamRow & TaskRow>([
        sql(STUDENT_PLAN_SQL.profile, userId),
        sql(STUDENT_PLAN_SQL.exams, userId, examCutoff),
        sql(STUDENT_PLAN_SQL.tasks, userId, taskCutoff),
      ]);
      const profileRow = profile?.results?.[0];
      return {
        profile: profileRow ? profileFromRow(profileRow) : null,
        exams: (exams?.results ?? []).map(examFromRow),
        tasks: (tasks?.results ?? []).map(taskFromRow),
      };
    }),

    async saveProfile(userId, rawPatch, actor, expectedRevision) {
      const checked = validateProfilePatch(rawPatch);
      if (!checked.ok) return failure(checked);
      return wrap("student_plan_profile_failed", async () => {
        const row = await sql(STUDENT_PLAN_SQL.profile, userId).first<ProfileRow>();
        const current = row ? profileFromRow(row) : null;
        if ((current?.revision ?? null) !== expectedRevision) return STALE;
        const now = clock().toISOString();
        const change = applyProfilePatch(current, checked.value, actor, now);
        if (!change.ok) return change;
        const v = change.values;
        const values = [v.gradeYear, JSON.stringify(v.subjects), JSON.stringify(v.textbooks), v.region, v.weeklyMinutes, v.goal,
          v.worrySubject, v.worryNote, v.portrait, v.portraitDisabled ? 1 : 0, JSON.stringify(v.editedBy), v.onboardedAt];
        const statements = current
          ? [sql(STUDENT_PLAN_SQL.updateProfile, userId, ...values, now, current.revision), sql(STUDENT_PLAN_SQL.casGuard, userId), sql(STUDENT_PLAN_SQL.profile, userId)]
          : [sql(STUDENT_PLAN_SQL.insertProfile, userId, ...values, now), sql(STUDENT_PLAN_SQL.profile, userId)];
        try {
          return { ok: true as const, profile: profileFromRow(lastRow(await db.batch<ProfileRow>(statements))) };
        } catch (error) {
          // A concurrent first save hits the primary key; a concurrent update fails its compare-and-set.
          if (abortReason(error) === "cas_miss" || (!current && /UNIQUE constraint failed/.test(message(error)))) return STALE;
          throw error;
        }
      });
    },

    async addExam(userId, rawInput, actor) {
      const checked = validateExamInput(rawInput);
      if (!checked.ok) return failure(checked);
      return wrap("student_plan_exam_failed", async () => {
        const id = newId();
        const { title, subject, examDate, scope } = checked.value;
        try {
          const results = await db.batch<ExamRow>([
            sql(STUDENT_PLAN_SQL.examLimitGuard, userId, STUDENT_PLAN_LIMITS.openExams, examCapCutoff()),
            sql(STUDENT_PLAN_SQL.insertExam, userId, id, title, subject, examDate, scope, actor, clock().toISOString()),
            sql(STUDENT_PLAN_SQL.exam, userId, id),
          ]);
          return { ok: true as const, exam: examFromRow(lastRow(results)) };
        } catch (error) {
          if (abortReason(error) === "batch_abort") return LIMIT;
          throw error;
        }
      });
    },

    async updateExam(userId, id, rawPatch, _actor, revision) {
      const checked = validateExamPatch(rawPatch);
      if (!checked.ok) return failure(checked);
      return wrap("student_plan_exam_failed", async () => {
        const row = await sql(STUDENT_PLAN_SQL.exam, userId, id).first<ExamRow>();
        if (!row) return NOT_FOUND;
        const current = examFromRow(row);
        if (revision !== null && revision !== current.revision) return STALE;
        const next = { ...current, ...checked.value };
        // Bringing a finished or cancelled exam back counts against the cap again.
        const reopens = next.status === "upcoming" && current.status !== "upcoming";
        try {
          const results = await db.batch<ExamRow>([
            ...(reopens ? [sql(STUDENT_PLAN_SQL.examLimitGuard, userId, STUDENT_PLAN_LIMITS.openExams, examCapCutoff())] : []),
            sql(STUDENT_PLAN_SQL.updateExam, userId, id, next.title, next.subject, next.examDate, next.scope, next.status, clock().toISOString(), current.revision),
            sql(STUDENT_PLAN_SQL.casGuard, userId),
            sql(STUDENT_PLAN_SQL.exam, userId, id),
          ]);
          return { ok: true as const, exam: examFromRow(lastRow(results)) };
        } catch (error) {
          const reason = abortReason(error);
          if (reason === "cas_miss") return STALE;
          if (reason === "batch_abort") return LIMIT;
          throw error;
        }
      });
    },

    deleteExam: (userId, id) => wrap("student_plan_exam_failed", async () => {
      const results = await db.batch([
        sql(STUDENT_PLAN_SQL.deleteExam, userId, id),
        sql(STUDENT_PLAN_SQL.detachExamTasks, userId, id, clock().toISOString()),
      ]);
      return (results[0]?.meta?.changes ?? 0) > 0 ? { ok: true as const } : NOT_FOUND;
    }),

    async addTasks(userId, rawInputs, actor) {
      if (!Array.isArray(rawInputs)) return { ok: false, reason: "invalid" };
      if (rawInputs.length < 1 || rawInputs.length > STUDENT_PLAN_LIMITS.tasksPerAdd) return { ok: false, reason: "invalid_count" };
      const inputs: TaskInput[] = [];
      for (const [index, raw] of rawInputs.entries()) {
        const checked = validateTaskInput(raw);
        if (!checked.ok) return failure({ reason: checked.reason, field: `tasks[${index}]${checked.field ? `.${checked.field}` : ""}` });
        inputs.push(checked.value);
      }
      return wrap("student_plan_task_failed", async () => {
        for (const examId of new Set(inputs.map((input) => input.examId))) {
          if (!await examExists(userId, examId)) return { ok: false as const, reason: "exam_not_found" as const };
        }
        const now = clock();
        const nowIso = now.toISOString();
        const retention = new Date(now.getTime() - STUDENT_PLAN_LIMITS.closedTaskRetentionDays * DAY_MS).toISOString();
        const tasks: StudyTask[] = inputs.map((input) => ({
          ...input, id: newId(), status: "open", doneAt: null, createdBy: actor, createdAt: nowIso, updatedAt: nowIso, revision: 1,
        }));
        try {
          await db.batch([
            sql(STUDENT_PLAN_SQL.taskLimitGuard, userId, tasks.length, STUDENT_PLAN_LIMITS.openTasks),
            sql(STUDENT_PLAN_SQL.purgeClosedTasks, userId, retention),
            ...tasks.map((task) => sql(STUDENT_PLAN_SQL.insertTask, userId, task.id, task.kind, task.title, task.subject, task.dueDate,
              task.dueTime, task.examId, task.notebookId, task.sectionId, task.repeat, actor, nowIso)),
          ]);
          return { ok: true as const, tasks };
        } catch (error) {
          if (abortReason(error) === "batch_abort") return LIMIT;
          throw error;
        }
      });
    },

    async updateTask(userId, id, rawPatch, _actor, revision) {
      const checked = validateTaskPatch(rawPatch);
      if (!checked.ok) return failure(checked);
      return wrap("student_plan_task_failed", async () => {
        const row = await sql(STUDENT_PLAN_SQL.task, userId, id).first<TaskRow>();
        if (!row) return NOT_FOUND;
        const current = taskFromRow(row);
        if (revision !== null && revision !== current.revision) return STALE;
        const next = { ...current, ...checked.value };
        if (next.examId !== current.examId && !await examExists(userId, next.examId)) return { ok: false as const, reason: "exam_not_found" as const };
        const now = clock().toISOString();
        // done_at is the time the task was completed; skipped and open tasks have none.
        const doneAt = next.status !== "done" ? null : current.status === "done" ? current.doneAt : now;
        const reopens = next.status === "open" && current.status !== "open";
        try {
          const results = await db.batch<TaskRow>([
            ...(reopens ? [sql(STUDENT_PLAN_SQL.taskLimitGuard, userId, 1, STUDENT_PLAN_LIMITS.openTasks)] : []),
            sql(STUDENT_PLAN_SQL.updateTask, userId, id, next.kind, next.title, next.subject, next.dueDate, next.dueTime, next.examId,
              next.notebookId, next.sectionId, next.repeat, next.status, doneAt, now, current.revision),
            sql(STUDENT_PLAN_SQL.casGuard, userId),
            sql(STUDENT_PLAN_SQL.task, userId, id),
          ]);
          return { ok: true as const, task: taskFromRow(lastRow(results)) };
        } catch (error) {
          const reason = abortReason(error);
          if (reason === "cas_miss") return STALE;
          if (reason === "batch_abort") return LIMIT;
          throw error;
        }
      });
    },

    deleteTask: (userId, id) => wrap("student_plan_task_failed", async () => {
      const result = await sql(STUDENT_PLAN_SQL.deleteTask, userId, id).run();
      return (result.meta?.changes ?? 0) > 0 ? { ok: true as const } : NOT_FOUND;
    }),
  };
}

/**
 * Account deletion and the banned purge. Before d1/0015 is applied there is nothing to delete, and a missing table must
 * not block either chain; any other failure still throws so the chain can be retried.
 */
export async function deleteStudentPlan(db: D1DatabaseLike, userId: string): Promise<void> {
  for (const [table, statement] of [
    ["student_profile", STUDENT_PLAN_SQL.deleteProfile],
    ["study_exams", STUDENT_PLAN_SQL.deleteExams],
    ["study_tasks", STUDENT_PLAN_SQL.deleteTasks],
  ] as const) {
    try { await db.prepare(statement).bind(userId).run(); } catch (error) {
      if (new RegExp(`no such table: (?:main\\.)?${table}\\b`).test(message(error))) continue;
      throw error;
    }
  }
}
