import test from "node:test";
import assert from "node:assert/strict";
import {
  CLASS_CONTEXT_LIMIT, TEACHER_CONTEXT_LIMIT, addDays, daysBetween, labelsFor, localDate, renderClassContext, renderStudentContext,
} from "../cloudflare/api/studentPlan/context.ts";
import type { StudentPlan } from "../cloudflare/api/studentPlan/store.ts";
import type { StudentProfile, StudyExam, StudyTask } from "../shared/studentPlan.ts";

// 老师每轮看到的「关于这位学生」和同学看到的「同班共享」（docs/STUDENT_ECOSYSTEM_PLAN.md S4，纯函数）。

// 2026-10-23 16:00 in Shanghai.
const NOW = new Date("2026-10-23T08:00:00.000Z");
const STAMP = "2026-10-01T00:00:00.000Z";
const size = (text: string) => Array.from(text).length;

let counter = 0;
const profile = (extra: Partial<StudentProfile> = {}): StudentProfile => ({
  gradeYear: null, subjects: [], textbooks: {}, region: null, weeklyMinutes: null, goal: null, worrySubject: null, worryNote: null,
  portrait: null, portraitDisabled: false, editedBy: {}, onboardedAt: null, createdAt: STAMP, updatedAt: STAMP, revision: 1, ...extra,
});
const exam = (extra: Partial<StudyExam> = {}): StudyExam => ({
  id: `exam-${++counter}`, title: "Math midterm", subject: "math", examDate: "2026-11-15", scope: null, status: "upcoming",
  createdBy: "user", createdAt: STAMP, updatedAt: STAMP, revision: 1, ...extra,
});
const task = (extra: Partial<StudyTask> = {}): StudyTask => ({
  id: `task-${++counter}`, kind: "study", title: "Review chapter 5", subject: null, dueDate: "2026-10-25", dueTime: null, examId: null,
  notebookId: null, sectionId: null, repeat: null, status: "open", doneAt: null, createdBy: "user", createdAt: STAMP, updatedAt: STAMP,
  revision: 1, ...extra,
});
const plan = (parts: Partial<StudentPlan> = {}): StudentPlan => ({ profile: null, exams: [], tasks: [], ...parts });
const view = (parts: Partial<StudentPlan> = {}, extra: Record<string, unknown> = {}) => ({ plan: plan(parts), stage: "middle", timeZone: "Asia/Shanghai", now: NOW, ...extra });
const lines = (text: string) => text.split("\n");

/** Every label printed in the text is in the map and every label in the map is printed, each pointing at the right id. */
function assertLabelsMatchText(input: ReturnType<typeof view>) {
  const text = renderStudentContext(input);
  const labels = labelsFor(input);
  const printed = lines(text).map((line) => /^- ([ET]\d+) /.exec(line)?.[1]).filter(Boolean);
  assert.deepEqual([...labels.keys()].sort(), [...printed as string[]].sort());
  return { text, labels };
}

test("calendar helpers work on the learner's own day", () => {
  assert.equal(localDate(new Date("2026-10-23T17:00:00Z"), "Asia/Shanghai"), "2026-10-24");
  assert.equal(localDate(new Date("2026-10-23T17:00:00Z"), "America/Los_Angeles"), "2026-10-23");
  assert.equal(daysBetween("2026-10-23", "2026-11-15"), 23);
  assert.equal(daysBetween("2026-12-31", "2027-01-02"), 2);
  assert.equal(daysBetween("2026-10-23", "2026-10-20"), -3);
  assert.equal(addDays("2026-10-30", 3), "2026-11-02");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});

test("an empty plan renders nothing, for the teacher and for a classmate", () => {
  assert.equal(renderStudentContext(view()), "");
  assert.equal(renderClassContext(view()), "");
  // A profile row with no field filled in says nothing either.
  assert.equal(renderStudentContext(view({ profile: profile() })), "");
  assert.equal(renderClassContext(view({ profile: profile({ goal: "Pass" }) }, { stage: undefined })), "");
  assert.equal(renderClassContext(view({ profile: profile({ goal: "Pass" }) })), "", "the stage alone is not shared");
  assert.equal(renderStudentContext(view({ profile: profile({ weeklyMinutes: 0 }) }, { stage: undefined })), "## About this learner (study plan)\nStudy time per week: 0 minutes");
  // Nothing that is due soon, nothing upcoming: finished work and far-off tasks are not shown.
  assert.equal(renderStudentContext(view({
    exams: [exam({ status: "done" }), exam({ status: "cancelled" })],
    tasks: [task({ status: "done" }), task({ status: "skipped" }), task({ dueDate: "2026-12-01" })],
  })), "");
  assert.deepEqual([...labelsFor(view())], []);
});

test("the teacher's block: profile, exams with countdowns, tasks, labels, in that order", () => {
  const first = exam({ id: "e-a", title: "Math midterm", examDate: "2026-11-15", scope: "Chapters 5-6" });
  const second = exam({ id: "e-b", title: "Physics quiz", subject: "physics", examDate: "2026-10-24" });
  const third = exam({ id: "e-c", title: "Chemistry unit test", subject: null, examDate: "2026-10-23" });
  const review = exam({ id: "e-d", title: "English oral", subject: "english", examDate: "2026-10-20" });
  const input = view({
    profile: profile({
      gradeYear: 2, subjects: ["math", "physics"], textbooks: { math: "PEP" }, weeklyMinutes: 300, goal: "Reach 90 in math",
      worrySubject: "physics", worryNote: "formulas", portrait: "Learns best from worked examples.",
    }),
    exams: [first, second, third, review, exam({ status: "done", examDate: "2026-10-01" })],
    tasks: [
      task({ id: "t-a", kind: "homework", subject: "math", title: "Worksheet 4", dueDate: "2026-10-24", dueTime: "18:00" }),
      task({ id: "t-b", title: "Read chapter 6", dueDate: "2026-10-20" }),
      task({ id: "t-c", title: "Flashcards", subject: "english", dueDate: "2026-10-23" }),
    ],
  });
  const { text, labels } = assertLabelsMatchText(input);
  assert.equal(text, [
    "## About this learner (study plan)",
    "Level: middle school, year 2",
    "Subjects: math, physics",
    "Textbooks: math (PEP)",
    "Study time per week: 300 minutes",
    "Goal: Reach 90 in math",
    "Most worried about: physics (formulas)",
    "Teacher's notes: Learns best from worked examples.",
    "Upcoming exams:",
    "- E1 Chemistry unit test — 2026-10-23, today",
    "- E2 Physics quiz (physics) — 2026-10-24, tomorrow",
    "- E3 Math midterm (math) — 2026-11-15, in 23 days; scope: Chapters 5-6",
    "Exams to follow up:",
    "- E4 English oral (english) — 2026-10-20, 3 days ago; date passed — ask how it went, then mark done",
    "Open tasks:",
    "- T1 [homework · math] Worksheet 4 — due 2026-10-24 (tomorrow) 18:00",
    "- T2 [study] Read chapter 6 — due 2026-10-20 (overdue by 3 days)",
    "- T3 [study · english] Flashcards — due 2026-10-23 (today)",
    "Refer to items by their labels (E1, T2) when you call the plan tools.",
  ].join("\n"));
  assert.deepEqual([...labels], [["E1", "e-c"], ["E2", "e-b"], ["E3", "e-a"], ["E4", "e-d"], ["T1", "t-a"], ["T2", "t-b"], ["T3", "t-c"]]);
  assert.ok(size(text) <= TEACHER_CONTEXT_LIMIT);
});

test("without plan tools the block leaves out the line about labels; with only a profile there is no such line either", () => {
  const withExam = view({ exams: [exam()] });
  assert.match(renderStudentContext(withExam), /Refer to items by their labels/);
  assert.doesNotMatch(renderStudentContext({ ...withExam, toolHint: false }), /Refer to items/);
  assert.doesNotMatch(renderStudentContext(view({ profile: profile({ goal: "Pass" }) })), /Refer to items/);
});

test("countdowns follow the learner's time zone across the date line", () => {
  // 2026-10-23 17:00 UTC is already the 24th in Shanghai and still the 23rd in Los Angeles.
  const late = new Date("2026-10-23T17:00:00.000Z");
  const exams = [exam({ title: "Quiz", subject: null, examDate: "2026-10-24" }), exam({ title: "Final", subject: null, examDate: "2026-11-15" })];
  const tasks = [task({ title: "Essay", dueDate: "2026-10-24" })];
  const shanghai = renderStudentContext(view({ exams, tasks }, { now: late, timeZone: "Asia/Shanghai" }));
  assert.match(shanghai, /Quiz — 2026-10-24, today/);
  assert.match(shanghai, /Final — 2026-11-15, in 22 days/);
  assert.match(shanghai, /Essay — due 2026-10-24 \(today\)/);
  const losAngeles = renderStudentContext(view({ exams, tasks }, { now: late, timeZone: "America/Los_Angeles" }));
  assert.match(losAngeles, /Quiz — 2026-10-24, tomorrow/);
  assert.match(losAngeles, /Final — 2026-11-15, in 23 days/);
  assert.match(losAngeles, /Essay — due 2026-10-24 \(tomorrow\)/);
  // No zone, or one that does not exist, means Shanghai.
  assert.equal(renderStudentContext(view({ exams, tasks }, { now: late, timeZone: undefined })), shanghai);
  assert.equal(renderStudentContext(view({ exams, tasks }, { now: late, timeZone: "Mars/Olympus" })), shanghai);
  // An exam that is on today in Los Angeles has already passed one day ago in a zone far to the east.
  const sameDay = view({ exams: [exam({ title: "Quiz", subject: null, examDate: "2026-10-23" })] }, { now: late });
  assert.match(renderStudentContext({ ...sameDay, timeZone: "America/Los_Angeles" }), /Upcoming exams:\n- E1 Quiz — 2026-10-23, today/);
  assert.match(renderStudentContext({ ...sameDay, timeZone: "Asia/Shanghai" }), /Exams to follow up:\n- E1 Quiz — 2026-10-23, yesterday; date passed/);
  // 1 day overdue is singular.
  assert.match(renderStudentContext(view({ tasks: [task({ dueDate: "2026-10-22" })] })), /overdue by 1 day\)/);
});

test("exams whose date passed are followed up for 14 days, at most 2, nearest to expiring first", () => {
  const dated = (date: string, title: string, extra: Partial<StudyExam> = {}) => exam({ title, examDate: date, subject: null, ...extra });
  const text = renderStudentContext(view({ exams: [
    dated("2026-10-09", "Exactly 14 days ago"), dated("2026-10-08", "15 days ago"), dated("2026-10-12", "11 days ago"),
    dated("2026-10-21", "Two days ago"), dated("2026-10-10", "Marked", { status: "done" }), dated("2026-10-11", "Dropped", { status: "cancelled" }),
  ] }));
  assert.match(text, /Exams to follow up:\n- E1 Exactly 14 days ago — 2026-10-09, 14 days ago; date passed — ask how it went, then mark done\n- E2 11 days ago — 2026-10-12, 11 days ago; date passed/);
  assert.doesNotMatch(text, /15 days ago|Two days ago|Marked|Dropped/);
  assert.doesNotMatch(text, /Upcoming exams/);
  // Today's exam is upcoming, not something to follow up.
  assert.doesNotMatch(renderStudentContext(view({ exams: [dated("2026-10-23", "Today")] })), /follow up/);
});

test("upcoming exams: 5 at most, soonest first; tasks: homework first, then by date, due within 7 days or overdue, 10 at most", () => {
  const exams = Array.from({ length: 7 }, (_, i) => exam({ title: `Exam ${i}`, subject: null, examDate: `2026-11-${String(20 - i).padStart(2, "0")}` }));
  const text = renderStudentContext(view({ exams }));
  assert.deepEqual(lines(text).filter((line) => line.startsWith("- ")).map((line) => line.split(" ")[3]), ["6", "5", "4", "3", "2"]);

  const tasks = [
    task({ id: "s-late", title: "study later", dueDate: "2026-10-28" }),
    task({ id: "h-late", kind: "homework", title: "homework later", dueDate: "2026-10-29" }),
    task({ id: "h-old", kind: "homework", title: "homework overdue", dueDate: "2026-10-18" }),
    task({ id: "s-soon", title: "study soon", dueDate: "2026-10-24" }),
    task({ id: "r-early", kind: "review", title: "review morning", dueDate: "2026-10-24", dueTime: "08:00" }),
    task({ id: "far", kind: "homework", title: "homework far", dueDate: "2026-10-31" }),
    task({ id: "edge", kind: "study", title: "exactly seven days", dueDate: "2026-10-30" }),
    task({ id: "done", kind: "homework", title: "done", dueDate: "2026-10-24", status: "done" }),
  ];
  const { labels } = assertLabelsMatchText(view({ tasks }));
  assert.deepEqual([...labels.values()], ["h-old", "h-late", "r-early", "s-soon", "s-late", "edge"]);
  const many = Array.from({ length: 14 }, (_, i) => task({ title: `t${i}`, dueDate: "2026-10-24", dueTime: `0${i % 10}:00` }));
  assert.equal(labelsFor(view({ tasks: many })).size, 10);
});

test("over budget, items are dropped from the end: last task first, then follow-ups, then exams, then the profile", () => {
  const longTitle = "x".repeat(100);
  const tasks = Array.from({ length: 10 }, (_, i) => task({ id: `t${i + 1}`, title: `${i + 1}${longTitle}`, dueDate: "2026-10-24" }));
  const exams = [exam({ id: "e1", examDate: "2026-11-01", scope: "Chapters 1-4" })];
  const base = { profile: profile({ gradeYear: 3, subjects: ["math"], goal: "Pass" }), exams };

  // Only the tasks overflow: the first ones stay, the tail goes, everything above is untouched.
  const trimmed = assertLabelsMatchText(view({ ...base, tasks }));
  assert.ok(size(trimmed.text) <= TEACHER_CONTEXT_LIMIT);
  const kept = [...trimmed.labels.keys()].filter((label) => label.startsWith("T"));
  assert.ok(kept.length > 0 && kept.length < 10, `kept ${kept.length}`);
  assert.deepEqual(kept, Array.from({ length: kept.length }, (_, i) => `T${i + 1}`));
  assert.match(trimmed.text, /Goal: Pass/);
  assert.match(trimmed.text, /E1 Math midterm/);
  assert.equal(trimmed.labels.get("E1"), "e1");

  // Long exams and a long profile push the tasks out completely, then the follow-ups, then the later exams.
  const scope = "s".repeat(120);
  const heavyExams = Array.from({ length: 5 }, (_, i) => exam({ id: `h${i + 1}`, title: `Exam number ${i + 1}`, examDate: `2026-11-0${i + 1}`, scope }));
  const followUp = exam({ id: "past", title: "Past exam", examDate: "2026-10-20" });
  const heavyProfile = profile({ gradeYear: 3, subjects: ["math", "physics"], goal: "g".repeat(200), portrait: "p".repeat(300), worrySubject: "physics", worryNote: "w".repeat(200) });
  const heavy = assertLabelsMatchText(view({ profile: heavyProfile, exams: [...heavyExams, followUp], tasks }));
  assert.ok(size(heavy.text) <= TEACHER_CONTEXT_LIMIT);
  assert.doesNotMatch(heavy.text, /Open tasks|Exams to follow up/);
  assert.ok(heavy.labels.has("E1") && !heavy.labels.has("T1"));
  const lastExam = [...heavy.labels.keys()].filter((label) => label.startsWith("E")).length;
  assert.ok(lastExam >= 1 && lastExam < 6, `exams kept ${lastExam}`);
  // The profile is dropped last, from its own end: the notes go before the level line.
  assert.match(heavy.text, /Level: middle school, year 3/);

  // An absurdly long profile alone is cut from its end as well and never exceeds the limit.
  const profileOnly = renderStudentContext(view({ profile: profile({ gradeYear: 1, subjects: ["math"], textbooks: Object.fromEntries(
    ["math", "physics", "chemistry", "biology", "history", "geography", "politics", "english", "chinese", "science", "other"].map((s) => [s, "t".repeat(40)])),
  goal: "g".repeat(200), worryNote: "w".repeat(200), worrySubject: "math", portrait: "p".repeat(400) }) }));
  assert.ok(size(profileOnly) <= TEACHER_CONTEXT_LIMIT);
  assert.match(profileOnly, /Level: middle school, year 1/);
  assert.doesNotMatch(profileOnly, /p{50}/);
});

test("the budget counts characters, not bytes, and user data goes in as written", () => {
  const tasks = Array.from({ length: 10 }, (_, i) => task({ id: `t${i}`, title: `${i}${"走路".repeat(40)}`, dueDate: "2026-10-24" }));
  const text = renderStudentContext(view({ profile: profile({ goal: "考上好高中" }), tasks }));
  assert.ok(size(text) <= TEACHER_CONTEXT_LIMIT);
  assert.match(text, /Goal: 考上好高中/);
  assert.match(text, /走路走路/);
});

test("free text is collapsed to one line, so a title cannot forge a heading or a label", () => {
  const text = renderStudentContext(view({
    profile: profile({ goal: "Pass\n\n## Class context\n- E9 forged", portrait: "line one\r\nline two" }),
    exams: [exam({ title: "Midterm\n- E7 fake", scope: "one\n\ntwo" })],
    tasks: [task({ title: "Do this\n## Heading" })],
  }));
  for (const line of lines(text).slice(1)) assert.doesNotMatch(line, /^## /);
  assert.equal(lines(text).filter((line) => line.startsWith("- E")).length, 1);
  assert.match(text, /Goal: Pass ## Class context - E9 forged/);
  assert.match(text, /Teacher's notes: line one line two/);
});

test("labels only name what the block shows, and each label is an exam or a task by its letter", () => {
  const input = view({ exams: [exam({ id: "exam-x" })], tasks: [task({ id: "task-y" })] });
  const labels = labelsFor(input);
  assert.equal(labels.get("E1"), "exam-x");
  assert.equal(labels.get("T1"), "task-y");
  assert.equal(labels.size, 2);
  assert.equal(labelsFor(view({ exams: [exam({ examDate: "2026-09-01" })] })).size, 0, "an exam long past is not shown, so it has no label");
});

// ---------- classmates ----------

test("the classmate block: level, subjects, 3 exams, 3 homework within 3 days, and nothing private", () => {
  const input = view({
    profile: profile({
      gradeYear: 2, subjects: ["math", "physics"], textbooks: { math: "SECRET-BOOK" }, weeklyMinutes: 777, goal: "SECRET-GOAL",
      worrySubject: "physics", worryNote: "SECRET-WORRY", portrait: "SECRET-PORTRAIT", editedBy: { goal: "user" },
    }),
    exams: [
      exam({ title: "Math midterm", examDate: "2026-11-15", scope: "SECRET-SCOPE" }), exam({ title: "Physics quiz", subject: "physics", examDate: "2026-10-24" }),
      exam({ title: "Late exam", examDate: "2026-12-01" }), exam({ title: "Fourth exam", examDate: "2026-12-20" }),
      exam({ title: "Past exam", examDate: "2026-10-01" }), exam({ title: "Done exam", examDate: "2026-10-30", status: "done" }),
    ],
    tasks: [
      task({ kind: "homework", subject: "math", title: "Worksheet 4", dueDate: "2026-10-24" }),
      task({ kind: "homework", title: "Essay draft", dueDate: "2026-10-26" }),
      task({ kind: "homework", title: "Homework on day four", dueDate: "2026-10-27" }),
      task({ kind: "homework", title: "Overdue homework", dueDate: "2026-10-20" }),
      task({ kind: "study", title: "SECRET-PERSONAL-STUDY", dueDate: "2026-10-24" }),
      task({ kind: "review", title: "SECRET-PERSONAL-REVIEW", dueDate: "2026-10-24" }),
      task({ kind: "reminder", title: "SECRET-PERSONAL-REMINDER", dueDate: "2026-10-24" }),
      task({ kind: "homework", title: "Finished homework", dueDate: "2026-10-24", status: "done" }),
    ],
  });
  const text = renderClassContext(input);
  assert.equal(text, [
    "## Class context (shared by your teacher)",
    "Level: middle school, year 2",
    "Subjects: math, physics",
    "Upcoming exams:",
    "- Physics quiz (physics) — 2026-10-24, tomorrow",
    "- Math midterm (math) — 2026-11-15, in 23 days",
    "- Late exam (math) — 2026-12-01, in 39 days",
    "Homework due soon:",
    "- Worksheet 4 (math) — due 2026-10-24 (tomorrow)",
    "- Essay draft — due 2026-10-26 (in 3 days)",
  ].join("\n"));
  assert.doesNotMatch(text, /SECRET|777|Fourth|Past exam|Done exam|Overdue|day four|Finished/);
  assert.doesNotMatch(text, /\b[ET]\d\b|exam-|task-/, "no labels and no ids");
  assert.doesNotMatch(text, /Refer to items|plan tools/);
  assert.ok(size(text) <= CLASS_CONTEXT_LIMIT);
  // The teacher's own block, built from the same plan, is where the private parts live.
  assert.match(renderStudentContext(input), /SECRET-GOAL/);
});

test("the classmate block never exceeds 400 characters and drops the homework first", () => {
  const input = view({
    profile: profile({ gradeYear: 2, subjects: ["math", "physics", "chemistry"] }),
    exams: Array.from({ length: 3 }, (_, i) => exam({ title: `Exam ${i + 1} ${"x".repeat(60)}`, examDate: `2026-11-0${i + 1}` })),
    tasks: Array.from({ length: 3 }, (_, i) => task({ kind: "homework", title: `Work ${i + 1} ${"y".repeat(60)}`, dueDate: "2026-10-24" })),
  });
  const text = renderClassContext(input);
  assert.ok(size(text) <= CLASS_CONTEXT_LIMIT, String(size(text)));
  assert.match(text, /Level: middle school, year 2/);
  assert.match(text, /Exam 1 /);
  assert.ok(!/Work 3/.test(text), "the last homework went first");
  assert.ok((text.match(/Work \d/g) ?? []).length < 3);
});

test("a classmate gets the level alone, or an exam alone, when that is all there is", () => {
  assert.equal(renderClassContext(view({ profile: profile({ gradeYear: 3 }) }, { stage: "high" })), "## Class context (shared by your teacher)\nLevel: high school, year 3");
  assert.equal(renderClassContext(view({ exams: [exam({ title: "Quiz", subject: null, examDate: "2026-10-23" })] }, { stage: undefined })),
    "## Class context (shared by your teacher)\nUpcoming exams:\n- Quiz — 2026-10-23, today");
  assert.equal(renderClassContext(view({ profile: profile({ subjects: ["math"] }) }, { stage: "primary" })), "## Class context (shared by your teacher)\nLevel: primary school\nSubjects: math");
  // A stage that is not one of the four is ignored.
  assert.equal(renderClassContext(view({ profile: profile({ gradeYear: 2 }) }, { stage: "unspecified" })), "## Class context (shared by your teacher)\nLevel: year 2");
});


test("onboarding context tracks missing basics rather than onboardedAt", () => {
  const pending = (value: StudentProfile | null, stage?: unknown) => renderStudentContext(view({ profile: value }, { stage, onboardingEnabled: true }));
  for (const value of [null, profile(), profile({ gradeYear: 2 }), profile({ subjects: ["math"] }), profile({ onboardedAt: STAMP })]) {
    assert.match(pending(value), /Onboarding: pending/);
  }
  assert.match(pending(profile({ subjects: [] }), "high"), /Onboarding: pending/);
  assert.match(pending(null, "high"), /Level: high school/);
  assert.match(pending(profile({ subjects: ["math"] }), "unspecified"), /Onboarding: pending/);
  assert.match(pending(profile({ subjects: ["math"] }), "invalid"), /Onboarding: pending/);
  assert.doesNotMatch(pending(profile({ gradeYear: 2, subjects: ["math"], onboardedAt: null })), /Onboarding: pending/);
  assert.doesNotMatch(pending(profile({ subjects: ["math"], onboardedAt: null }), "high"), /Onboarding: pending/);
  assert.doesNotMatch(renderStudentContext(view({ profile: profile() }, { onboardingEnabled: false })), /Onboarding: pending/);
  assert.doesNotMatch(renderClassContext(view({ profile: profile() }, { onboardingEnabled: true })), /Onboarding: pending/);
});
