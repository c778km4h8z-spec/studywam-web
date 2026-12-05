/**
 * The student's profile, exams and study tasks (docs/STUDENT_ECOSYSTEM_PLAN.md section 4.1, batch S2).
 * Pure types, limits and validation shared by the Worker store and, later, the client. No I/O.
 *
 * Rules that must not regress:
 *  - subjects are stored as ids (PROFILE_SUBJECTS), never as display names;
 *  - free text is rejected when it looks like contact or identity data (same detector as learning memory);
 *  - dates must be real calendar dates (2026-02-30 is invalid);
 *  - a field the student edited by hand can never be overwritten by the AI (applyProfilePatch).
 */
import { containsSensitivePersonalInfo } from "./learningMemory.ts";

export const PROFILE_SUBJECTS = [
  "chinese", "math", "english", "physics", "chemistry", "biology", "history", "geography", "politics", "science", "other",
] as const;
export type ProfileSubject = (typeof PROFILE_SUBJECTS)[number];
export const isProfileSubject = (value: unknown): value is ProfileSubject =>
  typeof value === "string" && (PROFILE_SUBJECTS as readonly string[]).includes(value);

export const PLAN_ACTORS = ["user", "ai"] as const;
export type PlanActor = (typeof PLAN_ACTORS)[number];

export const EXAM_STATUSES = ["upcoming", "done", "cancelled"] as const;
export type ExamStatus = (typeof EXAM_STATUSES)[number];
export const TASK_KINDS = ["study", "homework", "review", "reminder"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
export const TASK_STATUSES = ["open", "done", "skipped"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const STUDENT_PLAN_LIMITS = Object.freeze({
  /** Exams with status "upcoming" per account. */
  openExams: 30,
  /** Tasks with status "open" per account. */
  openTasks: 300,
  /** Tasks one addTasks call may create. */
  tasksPerAdd: 14,
  /** Done or skipped tasks are deleted this many days after they were closed. */
  closedTaskRetentionDays: 90,
  /** getPlan returns done exams whose date is at most this many days ago. */
  doneExamWindowDays: 30,
  /** getPlan returns done or skipped tasks closed at most this many days ago. */
  closedTaskWindowDays: 7,
});

/**
 * An exam still marked "upcoming" this many days after its date is no longer shown to the teacher as something to follow
 * up, and no longer counts against STUDENT_PLAN_LIMITS.openExams (docs/STUDENT_ECOSYSTEM_PLAN.md S4).
 */
export const EXAM_REVIEW_WINDOW_DAYS = 14;

/** Lengths count Unicode code points, like the D1 CHECK constraints count characters. */
export const PLAN_TEXT_LIMITS = Object.freeze({
  examTitle: 80, examScope: 300, taskTitle: 120, goal: 200, worryNote: 200, portrait: 400, region: 40, textbook: 40, id: 256,
});

export const MAX_WEEKLY_MINUTES = 10080;

export type PlanValidationReason =
  | "invalid" | "unknown_field" | "empty" | "too_long" | "sensitive" | "invalid_subject"
  | "out_of_range" | "invalid_date" | "invalid_time" | "invalid_repeat";
export type Validated<T> = { ok: true; value: T } | { ok: false; reason: PlanValidationReason; field?: string };

const bad = (reason: PlanValidationReason, field?: string): { ok: false; reason: PlanValidationReason; field?: string } =>
  ({ ok: false, reason, ...(field ? { field } : {}) });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
/** A key counts as present only when it holds a value; undefined (an omitted optional) is absent, null is a deliberate clear. */
const has = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key) && (object as Record<string, unknown>)[key] !== undefined;
const codePoints = (text: string) => Array.from(text).length;

// ---------- text, dates and times ----------

type TextResult = { ok: true; value: string } | { ok: false; reason: PlanValidationReason };

/** Trimmed, NFC text. Single-line fields collapse whitespace; all fields drop control characters. */
function cleanText(value: unknown, max: number, options: { multiline?: boolean } = {}): TextResult {
  if (typeof value !== "string") return { ok: false, reason: "invalid" };
  let text = value.normalize("NFC").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  text = options.multiline ? text.replace(/\r\n?/g, "\n").trim() : text.replace(/\s+/g, " ").trim();
  if (!text) return { ok: false, reason: "empty" };
  if (codePoints(text) > max) return { ok: false, reason: "too_long" };
  if (containsSensitivePersonalInfo(text)) return { ok: false, reason: "sensitive" };
  return { ok: true, value: text };
}

/** YYYY-MM-DD that exists on the calendar, years 2000-2100. */
export function isRealDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 2000 || year > 2100) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** HH:MM, 00:00 to 23:59. */
export const isClockTime = (value: unknown): value is string =>
  typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

/** "daily", or "weekly:" plus distinct weekdays 1-7 (Monday = 1). Returns the canonical form (sorted) or null. */
export function normalizeRepeat(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value === "daily") return value;
  const match = /^weekly:([1-7](?:,[1-7]){0,6})$/.exec(value);
  if (!match) return null;
  const days = match[1]!.split(",");
  if (new Set(days).size !== days.length) return null;
  return `weekly:${days.sort().join(",")}`;
}

function optionalText(object: Record<string, unknown>, key: string, max: number, options: { multiline?: boolean } = {}): Validated<string | null> {
  const raw = object[key];
  if (raw === null) return { ok: true, value: null };
  const text = cleanText(raw, max, options);
  return text.ok ? text : bad(text.reason, key);
}

function optionalSubject(object: Record<string, unknown>, key: string): Validated<ProfileSubject | null> {
  const raw = object[key];
  if (raw === null) return { ok: true, value: null };
  return isProfileSubject(raw) ? { ok: true, value: raw } : bad("invalid_subject", key);
}

function optionalId(object: Record<string, unknown>, key: string): Validated<string | null> {
  const raw = object[key];
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return bad("invalid", key);
  const id = raw.trim();
  if (!id || codePoints(id) > PLAN_TEXT_LIMITS.id || /[\u0000-\u001F\u007F]/.test(id)) return bad("invalid", key);
  return { ok: true, value: id };
}

/** Reject keys outside the allowed set so a typo or a forbidden column is an error, not a silent drop. */
function unknownKey(object: Record<string, unknown>, allowed: readonly string[]): string | null {
  return Object.keys(object).find((key) => !allowed.includes(key)) ?? null;
}

// ---------- profile ----------

export const PROFILE_FIELDS = [
  "gradeYear", "subjects", "textbooks", "region", "weeklyMinutes", "goal", "worrySubject", "worryNote", "portrait",
] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

export type EditedBy = Partial<Record<ProfileField, PlanActor>>;

export type ProfileValues = {
  gradeYear: number | null;
  subjects: ProfileSubject[];
  textbooks: Partial<Record<ProfileSubject, string>>;
  region: string | null;
  weeklyMinutes: number | null;
  goal: string | null;
  worrySubject: ProfileSubject | null;
  worryNote: string | null;
  portrait: string | null;
  portraitDisabled: boolean;
  editedBy: EditedBy;
  onboardedAt: string | null;
};

/** What the API returns. calendar_token_hash is never part of it. */
export type StudentProfile = ProfileValues & { createdAt: string; updatedAt: string; revision: number };

export const EMPTY_PROFILE_VALUES: ProfileValues = Object.freeze({
  gradeYear: null, subjects: [], textbooks: {}, region: null, weeklyMinutes: null, goal: null, worrySubject: null,
  worryNote: null, portrait: null, portraitDisabled: false, editedBy: {}, onboardedAt: null,
}) as ProfileValues;

/** A partial update. null clears a field. */
export type ProfilePatch = {
  gradeYear?: number | null;
  subjects?: ProfileSubject[];
  textbooks?: Partial<Record<ProfileSubject, string>>;
  region?: string | null;
  weeklyMinutes?: number | null;
  goal?: string | null;
  worrySubject?: ProfileSubject | null;
  worryNote?: string | null;
  portrait?: string | null;
  /** Student only. true turns the portrait off (and clears it); false lets the teacher write it again. */
  portraitDisabled?: boolean;
  /** Only true is accepted: marks the first meeting as done. */
  onboarded?: true;
};
const PROFILE_PATCH_KEYS: readonly string[] = [...PROFILE_FIELDS, "portraitDisabled", "onboarded"];

export function validateProfilePatch(input: unknown): Validated<ProfilePatch> {
  if (!isRecord(input)) return bad("invalid");
  const stray = unknownKey(input, PROFILE_PATCH_KEYS);
  if (stray) return bad("unknown_field", stray);
  if (!Object.keys(input).some((key) => input[key] !== undefined)) return bad("empty");
  const patch: ProfilePatch = {};

  if (has(input, "gradeYear")) {
    const value = input.gradeYear;
    if (value !== null && (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 6)) return bad("out_of_range", "gradeYear");
    patch.gradeYear = value as number | null;
  }
  if (has(input, "subjects")) {
    const value = input.subjects;
    if (!Array.isArray(value) || value.length > PROFILE_SUBJECTS.length) return bad("invalid", "subjects");
    if (!value.every(isProfileSubject)) return bad("invalid_subject", "subjects");
    patch.subjects = PROFILE_SUBJECTS.filter((subject) => value.includes(subject));
  }
  if (has(input, "textbooks")) {
    const value = input.textbooks;
    if (!isRecord(value)) return bad("invalid", "textbooks");
    const textbooks: Partial<Record<ProfileSubject, string>> = {};
    for (const [subject, version] of Object.entries(value)) {
      if (!isProfileSubject(subject)) return bad("invalid_subject", "textbooks");
      const text = cleanText(version, PLAN_TEXT_LIMITS.textbook);
      if (!text.ok) return bad(text.reason, "textbooks");
      textbooks[subject] = text.value;
    }
    patch.textbooks = textbooks;
  }
  if (has(input, "region")) {
    const value = optionalText(input, "region", PLAN_TEXT_LIMITS.region);
    if (!value.ok) return value;
    patch.region = value.value;
  }
  if (has(input, "weeklyMinutes")) {
    const value = input.weeklyMinutes;
    if (value !== null && (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_WEEKLY_MINUTES)) return bad("out_of_range", "weeklyMinutes");
    patch.weeklyMinutes = value as number | null;
  }
  for (const [key, max] of [["goal", PLAN_TEXT_LIMITS.goal], ["worryNote", PLAN_TEXT_LIMITS.worryNote], ["portrait", PLAN_TEXT_LIMITS.portrait]] as const) {
    if (!has(input, key)) continue;
    const value = optionalText(input, key, max, { multiline: true });
    if (!value.ok) return value;
    patch[key] = value.value;
  }
  if (has(input, "worrySubject")) {
    const value = optionalSubject(input, "worrySubject");
    if (!value.ok) return value;
    patch.worrySubject = value.value;
  }
  if (has(input, "portraitDisabled")) {
    if (typeof input.portraitDisabled !== "boolean") return bad("invalid", "portraitDisabled");
    patch.portraitDisabled = input.portraitDisabled;
  }
  if (has(input, "onboarded")) {
    if (input.onboarded !== true) return bad("invalid", "onboarded");
    patch.onboarded = true;
  }
  return { ok: true, value: patch };
}

export type ProfileChange =
  | { ok: true; values: ProfileValues; changed: ProfileField[] }
  | { ok: false; reason: "edited_by_user"; fields: ProfileField[] }
  | { ok: false; reason: "forbidden"; fields: string[] }
  | { ok: false; reason: "portrait_disabled" };

/**
 * Applies a validated patch to the current profile (null = no row yet) and returns the complete next state.
 *  - actor "user": every patched field is recorded as edited by the user. Clearing the portrait also turns it off.
 *  - actor "ai": a patch that touches any field the student edited is refused as a whole; the AI cannot write
 *    portraitDisabled. Fields it writes are recorded as "ai".
 *  - the portrait can only hold text while it is on; turning it off clears it.
 */
export function applyProfilePatch(current: ProfileValues | null, patch: ProfilePatch, actor: PlanActor, nowIso: string): ProfileChange {
  const base = current ?? EMPTY_PROFILE_VALUES;
  const touched = PROFILE_FIELDS.filter((field) => has(patch, field));
  if (actor === "ai") {
    if (has(patch, "portraitDisabled")) return { ok: false, reason: "forbidden", fields: ["portraitDisabled"] };
    if (base.portraitDisabled && typeof patch.portrait === "string") return { ok: false, reason: "portrait_disabled" };
    const locked = touched.filter((field) => base.editedBy[field] === "user");
    if (locked.length) return { ok: false, reason: "edited_by_user", fields: locked };
  }

  const next: ProfileValues = { ...base, subjects: [...base.subjects], textbooks: { ...base.textbooks }, editedBy: { ...base.editedBy } };
  for (const field of touched) (next as Record<string, unknown>)[field] = patch[field];
  for (const field of touched) next.editedBy[field] = actor;

  if (has(patch, "portraitDisabled")) next.portraitDisabled = Boolean(patch.portraitDisabled);
  else if (actor === "user" && has(patch, "portrait") && patch.portrait === null) next.portraitDisabled = true;

  if (next.portraitDisabled) {
    if (typeof patch.portrait === "string") return { ok: false, reason: "portrait_disabled" };
    if (next.portrait !== null) next.editedBy.portrait = actor;
    next.portrait = null;
  } else if (base.portraitDisabled && !has(patch, "portrait")) {
    // The student turned the portrait back on: the teacher may write a fresh one.
    delete next.editedBy.portrait;
  }
  if (patch.onboarded && !next.onboardedAt) next.onboardedAt = nowIso;
  return { ok: true, values: next, changed: touched };
}

// ---------- exams ----------

export type ExamInput = { title: string; subject: ProfileSubject | null; examDate: string; scope: string | null };
export type ExamPatch = Partial<ExamInput> & { status?: ExamStatus };
export type StudyExam = ExamInput & {
  id: string; status: ExamStatus; createdBy: PlanActor; createdAt: string; updatedAt: string; revision: number;
};

const EXAM_KEYS = ["title", "subject", "examDate", "scope"] as const;

function readExamFields(input: Record<string, unknown>, partial: boolean): Validated<ExamPatch> {
  const out: ExamPatch = {};
  if (has(input, "title") || !partial) {
    const title = cleanText(input.title, PLAN_TEXT_LIMITS.examTitle);
    if (!title.ok) return bad(title.reason, "title");
    out.title = title.value;
  }
  if (has(input, "examDate") || !partial) {
    if (!isRealDate(input.examDate)) return bad("invalid_date", "examDate");
    out.examDate = input.examDate;
  }
  if (has(input, "subject")) {
    const subject = optionalSubject(input, "subject");
    if (!subject.ok) return subject;
    out.subject = subject.value;
  } else if (!partial) out.subject = null;
  if (has(input, "scope")) {
    const scope = optionalText(input, "scope", PLAN_TEXT_LIMITS.examScope, { multiline: true });
    if (!scope.ok) return scope;
    out.scope = scope.value;
  } else if (!partial) out.scope = null;
  return { ok: true, value: out };
}

/** A new exam: title and examDate are required; subject and scope may be omitted or null. */
export function validateExamInput(input: unknown): Validated<ExamInput> {
  if (!isRecord(input)) return bad("invalid");
  const stray = unknownKey(input, EXAM_KEYS);
  if (stray) return bad("unknown_field", stray);
  const result = readExamFields(input, false);
  return result.ok ? { ok: true, value: result.value as ExamInput } : result;
}

/** An update: any subset of the exam fields plus status; null clears subject and scope. */
export function validateExamPatch(input: unknown): Validated<ExamPatch> {
  if (!isRecord(input)) return bad("invalid");
  const stray = unknownKey(input, [...EXAM_KEYS, "status"]);
  if (stray) return bad("unknown_field", stray);
  if (!Object.keys(input).some((key) => input[key] !== undefined)) return bad("empty");
  const result = readExamFields(input, true);
  if (!result.ok) return result;
  if (has(input, "status")) {
    if (!(EXAM_STATUSES as readonly unknown[]).includes(input.status)) return bad("invalid", "status");
    result.value.status = input.status as ExamStatus;
  }
  return result;
}

// ---------- tasks ----------

export type TaskInput = {
  kind: TaskKind; title: string; subject: ProfileSubject | null; dueDate: string; dueTime: string | null;
  examId: string | null; notebookId: string | null; sectionId: string | null; repeat: string | null;
};
export type TaskPatch = Partial<TaskInput> & { status?: TaskStatus };
export type StudyTask = TaskInput & {
  id: string; status: TaskStatus; doneAt: string | null; createdBy: PlanActor; createdAt: string; updatedAt: string; revision: number;
};

const TASK_KEYS = ["kind", "title", "subject", "dueDate", "dueTime", "examId", "notebookId", "sectionId", "repeat"] as const;

function readTaskFields(input: Record<string, unknown>, partial: boolean): Validated<TaskPatch> {
  const out: TaskPatch = {};
  if (has(input, "kind") || !partial) {
    if (!(TASK_KINDS as readonly unknown[]).includes(input.kind)) return bad("invalid", "kind");
    out.kind = input.kind as TaskKind;
  }
  if (has(input, "title") || !partial) {
    const title = cleanText(input.title, PLAN_TEXT_LIMITS.taskTitle);
    if (!title.ok) return bad(title.reason, "title");
    out.title = title.value;
  }
  if (has(input, "dueDate") || !partial) {
    if (!isRealDate(input.dueDate)) return bad("invalid_date", "dueDate");
    out.dueDate = input.dueDate;
  }
  if (has(input, "subject")) {
    const subject = optionalSubject(input, "subject");
    if (!subject.ok) return subject;
    out.subject = subject.value;
  } else if (!partial) out.subject = null;
  if (has(input, "dueTime")) {
    if (input.dueTime !== null && !isClockTime(input.dueTime)) return bad("invalid_time", "dueTime");
    out.dueTime = input.dueTime as string | null;
  } else if (!partial) out.dueTime = null;
  for (const key of ["examId", "notebookId", "sectionId"] as const) {
    if (has(input, key)) {
      const id = optionalId(input, key);
      if (!id.ok) return id;
      out[key] = id.value;
    } else if (!partial) out[key] = null;
  }
  if (has(input, "repeat")) {
    if (input.repeat === null) out.repeat = null;
    else {
      const repeat = normalizeRepeat(input.repeat);
      if (!repeat) return bad("invalid_repeat", "repeat");
      out.repeat = repeat;
    }
  } else if (!partial) out.repeat = null;
  return { ok: true, value: out };
}

/** A new task: kind, title and dueDate are required; every other field may be omitted or null. */
export function validateTaskInput(input: unknown): Validated<TaskInput> {
  if (!isRecord(input)) return bad("invalid");
  const stray = unknownKey(input, TASK_KEYS);
  if (stray) return bad("unknown_field", stray);
  const result = readTaskFields(input, false);
  return result.ok ? { ok: true, value: result.value as TaskInput } : result;
}

/** An update: any subset of the task fields plus status. */
export function validateTaskPatch(input: unknown): Validated<TaskPatch> {
  if (!isRecord(input)) return bad("invalid");
  const stray = unknownKey(input, [...TASK_KEYS, "status"]);
  if (stray) return bad("unknown_field", stray);
  if (!Object.keys(input).some((key) => input[key] !== undefined)) return bad("empty");
  const result = readTaskFields(input, true);
  if (!result.ok) return result;
  if (has(input, "status")) {
    if (!(TASK_STATUSES as readonly unknown[]).includes(input.status)) return bad("invalid", "status");
    result.value.status = input.status as TaskStatus;
  }
  return result;
}
