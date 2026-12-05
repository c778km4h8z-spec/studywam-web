import { normalizeLearningStage, type LearningStage } from "../../../shared/learningStage.ts";
import {
  EXAM_REVIEW_WINDOW_DAYS, type StudentProfile, type StudyExam, type StudyTask,
} from "../../../shared/studentPlan.ts";
import { learnerTimeZone } from "../ai/timeContext.ts";
import type { StudentPlan } from "./store.ts";

/**
 * What the model is shown about the learner's study plan (docs/STUDENT_ECOSYSTEM_PLAN.md sections 4.2 and 4.10, batch S4).
 * Two separate renderers, on purpose: the teacher's block ("About this learner") and the classmate's block
 * ("Class context"). The classmate block is built from scratch and never from the teacher block, so a field added to the
 * teacher's block later cannot reach a classmate by accident.
 *
 * Pure functions, no I/O. Every date and every day count is worked out on the learner's own calendar (their IANA time
 * zone, as in timeContext.ts). Free text written by the learner or the teacher (titles, goal, notes) is collapsed to one
 * line so it cannot forge a heading or a label.
 */

export const TEACHER_CONTEXT_LIMIT = 1200;
export const CLASS_CONTEXT_LIMIT = 400;

const TEACHER_HEADING = "## About this learner (study plan)";
const CLASS_HEADING = "## Class context (shared by your teacher)";
const LABEL_HINT = "Refer to items by their labels (E1, T2) when you call the plan tools.";

const UPCOMING_EXAMS = 5;
const REVIEW_EXAMS = 2;
const OPEN_TASKS = 10;
const TASK_HORIZON_DAYS = 7;
const CLASS_EXAMS = 3;
const CLASS_HOMEWORK = 3;
const CLASS_HOMEWORK_HORIZON_DAYS = 3;
const SCOPE_CLIP = 120;
const DAY_MS = 86_400_000;

type Input = { plan: StudentPlan; stage?: unknown; timeZone?: unknown; now: Date; onboardingEnabled?: boolean };

// ---------- calendar ----------

/** YYYY-MM-DD of `now` on the wall clock of `timeZone`. */
export function localDate(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const dayNumber = (date: string) => {
  const [year, month, day] = date.split("-").map(Number);
  return Math.round(Date.UTC(year!, month! - 1, day!) / DAY_MS);
};
/** Whole calendar days from `from` to `to` (both YYYY-MM-DD); negative when `to` is earlier. */
export const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);
export const addDays = (date: string, days: number) => new Date((dayNumber(date) + days) * DAY_MS).toISOString().slice(0, 10);

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
/** days > 0 is in the future. */
function relativeDay(days: number): string {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}

// ---------- text ----------

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const clip = (text: string, limit: number) => {
  const chars = Array.from(text);
  return chars.length > limit ? `${chars.slice(0, limit - 1).join("")}…` : text;
};
const size = (text: string) => Array.from(text).length;

const STAGE_NAMES: Record<LearningStage, string> = {
  primary: "primary school", middle: "middle school", high: "high school", university: "university",
};

function levelText(stage: unknown, gradeYear: number | null): string | null {
  const name = normalizeLearningStage(stage);
  if (name && gradeYear) return `${STAGE_NAMES[name]}, year ${gradeYear}`;
  if (name) return STAGE_NAMES[name];
  return gradeYear ? `year ${gradeYear}` : null;
}

// ---------- selection ----------

const byDate = (a: { examDate: string; createdAt: string; id: string }, b: { examDate: string; createdAt: string; id: string }) =>
  a.examDate.localeCompare(b.examDate) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/** Upcoming exams whose day has not passed yet, nearest first. */
function futureExams(exams: readonly StudyExam[], today: string): StudyExam[] {
  return exams.filter((exam) => exam.status === "upcoming" && exam.examDate >= today).sort(byDate);
}

/** Exams still marked upcoming whose date passed at most EXAM_REVIEW_WINDOW_DAYS days ago. */
function examsToFollowUp(exams: readonly StudyExam[], today: string): StudyExam[] {
  const earliest = addDays(today, -EXAM_REVIEW_WINDOW_DAYS);
  return exams.filter((exam) => exam.status === "upcoming" && exam.examDate < today && exam.examDate >= earliest).sort(byDate);
}

/** Open tasks that are overdue or due within a week: homework first, then by date. */
function dueTasks(tasks: readonly StudyTask[], today: string): StudyTask[] {
  const last = addDays(today, TASK_HORIZON_DAYS);
  return tasks.filter((task) => task.status === "open" && task.dueDate <= last).sort((a, b) =>
    Number(b.kind === "homework") - Number(a.kind === "homework")
    || a.dueDate.localeCompare(b.dueDate) || (a.dueTime ?? "99:99").localeCompare(b.dueTime ?? "99:99")
    || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

// ---------- lines ----------

const subjectSuffix = (subject: string | null) => (subject ? ` (${subject})` : "");

function examLine(label: string | null, exam: StudyExam, today: string, mode: "upcoming" | "followUp" | "class"): string {
  const days = daysBetween(today, exam.examDate);
  const head = `${label ? `${label} ` : ""}${oneLine(exam.title)}${subjectSuffix(exam.subject)} — ${exam.examDate}, ${relativeDay(days)}`;
  if (mode === "followUp") return `${head}; date passed — ask how it went, then mark done`;
  if (mode === "upcoming" && exam.scope) return `${head}; scope: ${clip(oneLine(exam.scope), SCOPE_CLIP)}`;
  return head;
}

function dueText(task: StudyTask, today: string): string {
  const days = daysBetween(today, task.dueDate);
  const when = days < 0 ? `overdue by ${plural(-days, "day")}` : relativeDay(days);
  return `due ${task.dueDate} (${when})${task.dueTime ? ` ${task.dueTime}` : ""}`;
}

function taskLine(label: string, task: StudyTask, today: string): string {
  const kind = task.subject ? `${task.kind} · ${task.subject}` : task.kind;
  return `${label} [${kind}] ${oneLine(task.title)} — ${dueText(task, today)}`;
}

function profileLines(profile: StudentProfile | null, stage: unknown, includeStage = false): string[] {
  if (!profile) {
    const level = includeStage ? levelText(stage, null) : null;
    return level ? [`Level: ${level}`] : [];
  }
  const lines: string[] = [];
  if (profile.subjects.length) lines.push(`Subjects: ${profile.subjects.join(", ")}`);
  const textbooks = Object.entries(profile.textbooks).map(([subject, version]) => `${subject} (${oneLine(version ?? "")})`);
  if (textbooks.length) lines.push(`Textbooks: ${textbooks.join(", ")}`);
  if (profile.weeklyMinutes !== null) lines.push(`Study time per week: ${profile.weeklyMinutes} minutes`);
  if (profile.goal) lines.push(`Goal: ${oneLine(profile.goal)}`);
  if (profile.worrySubject || profile.worryNote) {
    const subject = profile.worrySubject ?? "";
    const note = profile.worryNote ? oneLine(profile.worryNote) : "";
    lines.push(`Most worried about: ${[subject, note && `(${note})`].filter(Boolean).join(" ")}`);
  }
  if (profile.portrait) lines.push(`Teacher's notes: ${oneLine(profile.portrait)}`);
  // Onboarding includes a known account stage so the teacher only asks for the missing basics.
  const level = levelText(stage, profile.gradeYear);
  if (level && (includeStage || lines.length || profile.gradeYear !== null)) lines.unshift(`Level: ${level}`);
  return lines;
}

// ---------- budget ----------

type Item = { line: string; label?: string; id?: string };
/** A plain section is bare lines ("Level: ..."); any other has a title and a dash before each item. */
type Section = { title: string; items: Item[]; plain?: boolean };

function assemble(heading: string, sections: readonly Section[], footer: string): string {
  const shown = sections.filter((section) => section.items.length);
  if (!shown.length) return "";
  const hasLabels = shown.some((section) => section.items.some((item) => item.label));
  return [heading, ...shown.flatMap((section) => section.plain
    ? section.items.map((item) => item.line)
    : [`${section.title}:`, ...section.items.map((item) => `- ${item.line}`)]),
  ...(footer && hasLabels ? [footer] : [])].join("\n");
}

/**
 * Fits the block into `limit` characters by dropping the last item of the last non-empty section, over and over: a section
 * that runs empty disappears with its title, then the one before it loses items. Returns the text and what is left.
 */
function fit(heading: string, sections: Section[], footer: string, limit: number): { text: string; sections: Section[] } {
  const kept = sections.map((section) => ({ ...section, items: [...section.items] }));
  for (;;) {
    const text = assemble(heading, kept, footer);
    if (size(text) <= limit) return { text, sections: kept };
    const last = [...kept].reverse().find((section) => section.items.length);
    if (!last) return { text: "", sections: kept };
    last.items.pop();
  }
}

// ---------- teacher ----------

function teacherSections({ plan, stage, timeZone, now, onboardingEnabled }: Input): { today: string; sections: Section[] } {
  const today = localDate(now, learnerTimeZone(timeZone));
  const upcoming = futureExams(plan.exams, today).slice(0, UPCOMING_EXAMS);
  const followUp = examsToFollowUp(plan.exams, today).slice(0, REVIEW_EXAMS);
  const tasks = dueTasks(plan.tasks, today).slice(0, OPEN_TASKS);
  const missingBasics = (!plan.profile?.gradeYear && !normalizeLearningStage(stage)) || !plan.profile?.subjects.length;
  let exam = 0;
  return {
    today,
    sections: [
      { title: "Onboarding", plain: true, items: onboardingEnabled && missingBasics ? [{ line: "Onboarding: pending (basic information is missing); ask only for missing basics at a suitable pause." }] : [] },
      { title: "Profile", plain: true, items: profileLines(plan.profile, stage, onboardingEnabled).map((line) => ({ line })) },
      { title: "Upcoming exams", items: upcoming.map((item) => {
        const label = `E${++exam}`;
        return { line: examLine(label, item, today, "upcoming"), label, id: item.id };
      }) },
      { title: "Exams to follow up", items: followUp.map((item) => {
        const label = `E${++exam}`;
        return { line: examLine(label, item, today, "followUp"), label, id: item.id };
      }) },
      { title: "Open tasks", items: tasks.map((item, index) => {
        const label = `T${index + 1}`;
        return { line: taskLine(label, item, today), label, id: item.id };
      }) },
    ],
  };
}

/**
 * The teacher's block, at most 1,200 characters; "" when there is nothing to say and onboarding is not enabled.
 * Order: profile, upcoming exams, exams whose date passed, tasks. Over budget, items go from the end: the last task first,
 * then the next one up, a section at a time. `toolHint: false` leaves out the line about labels when the turn has no plan tools.
 */
export function renderStudentContext(input: Input & { toolHint?: boolean }): string {
  const { sections } = teacherSections(input);
  return fit(TEACHER_HEADING, sections, input.toolHint === false ? "" : LABEL_HINT, TEACHER_CONTEXT_LIMIT).text;
}

/**
 * The labels shown by renderStudentContext for the same input (E1, T2 ... to the id they stand for). Only items that
 * survived the budget have a label, so the tools resolve exactly what the model could read.
 */
export function labelsFor(input: Input & { toolHint?: boolean }): Map<string, string> {
  const { sections } = teacherSections(input);
  const labels = new Map<string, string>();
  for (const section of fit(TEACHER_HEADING, sections, input.toolHint === false ? "" : LABEL_HINT, TEACHER_CONTEXT_LIMIT).sections) {
    for (const item of section.items) if (item.label && item.id) labels.set(item.label, item.id);
  }
  return labels;
}

// ---------- classmate ----------

/**
 * The classmate's block (section 4.10), at most 400 characters; "" when there is nothing to share.
 * Only what the whole class knows: level, subjects, up to 3 upcoming exams, up to 3 homework tasks due within 3 days.
 * Never the teacher's notes, the goal, what worries the learner, study time, other task kinds, labels or ids.
 */
export function renderClassContext({ plan, stage, timeZone, now }: Input): string {
  const today = localDate(now, learnerTimeZone(timeZone));
  const profile = plan.profile;
  const level = profile && (profile.gradeYear !== null || profile.subjects.length) ? levelText(stage, profile.gradeYear) : null;
  const lastDay = addDays(today, CLASS_HOMEWORK_HORIZON_DAYS);
  const homework = plan.tasks
    .filter((task) => task.status === "open" && task.kind === "homework" && task.dueDate >= today && task.dueDate <= lastDay)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || (a.dueTime ?? "99:99").localeCompare(b.dueTime ?? "99:99") || a.id.localeCompare(b.id))
    .slice(0, CLASS_HOMEWORK);
  const sections: Section[] = [
    { title: "Profile", plain: true, items: [
      ...(level ? [{ line: `Level: ${level}` }] : []),
      ...(profile?.subjects.length ? [{ line: `Subjects: ${profile.subjects.join(", ")}` }] : []),
    ] },
    { title: "Upcoming exams", items: futureExams(plan.exams, today).slice(0, CLASS_EXAMS).map((exam) => ({ line: examLine(null, exam, today, "class") })) },
    { title: "Homework due soon", items: homework.map((task) => ({
      line: `${oneLine(task.title)}${subjectSuffix(task.subject)} — ${dueText(task, today)}`,
    })) },
  ];
  return fit(CLASS_HEADING, sections, "", CLASS_CONTEXT_LIMIT).text;
}
