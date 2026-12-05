import test from "node:test";
import assert from "node:assert/strict";
import { buildNotebookContext, parseNotebookStudyContext } from "../shared/notebookStudyContext.ts";
import { NOTEBOOK_STUDY_LIMITS } from "../shared/notebookStudyLimits.ts";
import { projectLearningRecord, summarizeLearningState } from "../shared/learningStateSummary.ts";

const notebook = { id: "nb-test", name: "Course", sections: [{ id: "ns-a", name: "Active", sortOrder: 1 },
  { id: "ns-m", name: "Mastered", sortOrder: 0 }] };
const today = "2026-10-13";
const entries = [
  { id: "w1", notebookId: notebook.id, sectionId: "ns-a", problem: "Solve x+2=4", status: "active", nextReview: today,
    updatedAt: "2026-10-12", stuckPoint: { source: "student", text: "Inverse operations" }, images: ["IMAGE_SECRET"] },
  { id: "w2", notebookId: notebook.id, sectionId: "ns-m", problem: "Solve x+3=7", status: "mastered", nextReview: today },
  { id: "foreign", notebookId: "nb-other", problem: "FOREIGN_SECRET", nextReview: today },
];
const cards = [{ id: "c1", notebookId: notebook.id, sectionId: "ns-a", front: "Derivative?", back: "Rate of change", nextReview: today }];
const input = { notebook, entries, cards, today };

test("notebook context reuses shared projections and counts, never mutates the source or reads another notebook", () => {
  const original = JSON.stringify(input);
  const built = buildNotebookContext({ ...input, sectionId: "ns-a", entryIds: ["foreign", "w1"], cardIds: ["c1"] });
  const data = JSON.parse(built.l1.text);
  const projected = [...entries.filter(row => row.notebookId === notebook.id).map(row => projectLearningRecord({ record_type: "mistake", local_id: row.id, payload: row })!),
    ...cards.map(row => projectLearningRecord({ record_type: "flashcard", local_id: row.id, payload: row })!)];
  assert.deepEqual(data.counts, summarizeLearningState(projected, today).totals);
  assert.deepEqual(data.counts, { wrongQuestions: 2, flashcards: 1, dueReviews: 2, unresolvedStuckPoints: 1 });
  assert.equal(JSON.stringify(input), original);
  assert.doesNotMatch(built.text, /IMAGE_SECRET|FOREIGN_SECRET|images\"/);
  assert.deepEqual(JSON.parse(built.l2!.text).items.map((item: { id: string }) => item.id), ["c1", "w1"]);
});

test("context output is deterministic, including source order, local review day and image-selection placeholders", () => {
  const first = buildNotebookContext(input);
  assert.deepEqual(buildNotebookContext({ ...input, entries: [...entries].reverse(), cards: [...cards].reverse(),
    notebook: { ...notebook, sections: [...notebook.sections].reverse() } }), first);
  const local = buildNotebookContext({ ...input, entries: [{ id: "w-time", notebookId: notebook.id, nextReview: "2026-10-14T00:30:00Z",
    problem: "Question 1 (see the original image)" }], cards: [], timeZone: "America/Los_Angeles" });
  const data = JSON.parse(local.l1.text);
  assert.equal(data.counts.dueReviews, 1);
  assert.equal(data.recentWrongQuestions[0].title, "");
  assert.equal(buildNotebookContext(input).l2, undefined);
});

test("an explicitly selected item takes priority over its chapter without including sibling text", () => {
  const built = buildNotebookContext({ ...input, sectionId: "ns-a", entryIds: ["w1"] });
  assert.deepEqual(JSON.parse(built.l2!.text).items.map((item: { id: string }) => item.id), ["w1"]);
  assert.doesNotMatch(built.l2!.text, /Derivative/);
  assert.equal(JSON.parse(built.l1.text).counts.flashcards, 1);
  const chapter = buildNotebookContext({ ...input, sectionId: "ns-a", entryIds: [] });
  assert.equal(JSON.parse(chapter.l2!.text).items.length, 2);
});

test("fixed L1 clipping removes question summaries, then mastered chapters, before unresolved evidence", () => {
  const manySections = Array.from({ length: 35 }, (_, index) => ({ id: `ns-${index}`, name: "Mastered chapter ".repeat(5), sortOrder: index }));
  const manyEntries = manySections.map((section, index) => ({ id: `w-${index}`, notebookId: notebook.id, sectionId: section.id,
    status: "mastered", problem: "Question summary ".repeat(15), updatedAt: `2026-10-${String(index % 12 + 1).padStart(2, "0")}` }));
  const built = buildNotebookContext({ notebook: { ...notebook, sections: [...manySections, { id: "ns-active", name: "Active", sortOrder: 100 }] },
    entries: [...manyEntries, { id: "w-active", notebookId: notebook.id, sectionId: "ns-active", status: "active", nextReview: today,
      stuckPoint: { source: "student", text: "Retained unresolved evidence" } }], cards: [], today, locale: "en" });
  const data = JSON.parse(built.l1.text);
  assert.ok(built.truncated);
  assert.ok(built.l1.tokens <= NOTEBOOK_STUDY_LIMITS.l1Tokens);
  assert.equal(data.recentWrongQuestions.length, 0);
  assert.ok(data.omitted.sections > 0);
  assert.ok(data.sections.some((section: { id: string }) => section.id === "ns-active"));
  assert.equal(data.unresolvedStuckPoints[0].text, "Retained unresolved evidence");
  assert.equal(data.counts.dueReviews, 1);
  assert.match(data.notice, /more items are not listed/);
});

test("large evidence sets still preserve aggregate due counts and explicitly report omissions", () => {
  const huge = Array.from({ length: 120 }, (_, index) => ({ id: `w-${index}`, notebookId: notebook.id,
    nextReview: today, stuckPoint: { source: "student", text: "Unresolved ".repeat(20) } }));
  const built = buildNotebookContext({ ...input, entries: huge, cards: [] });
  const data = JSON.parse(built.l1.text);
  assert.ok(built.l1.tokens <= 4_000);
  assert.equal(data.counts.dueReviews, 120);
  assert.equal(data.counts.unresolvedStuckPoints, 120);
  assert.ok(data.omitted.stuckPoints > 0);
  assert.ok(data.notice);
});

test("L2 holds complete selected text when it fits, excludes media and marks oversized details", () => {
  const safe = buildNotebookContext({ ...input, entryIds: ["w1"], cardIds: ["c1"] });
  assert.equal(safe.l2!.truncated, false);
  assert.equal(JSON.parse(safe.l2!.text).items.find((item: { id: string }) => item.id === "w1").problem, entries[0].problem);
  const huge = buildNotebookContext({ ...input, entries: [{ id: "w1", notebookId: notebook.id,
    problem: "Long question ".repeat(4_000), takeaway: "Long notes ".repeat(4_000),
    categoryDetail: "![image](https://private.test/source) data:image/png;base64,SECRET <img src='SECRET'>" }], entryIds: ["w1"] });
  assert.ok(huge.l2!.tokens <= 12_000);
  assert.ok(huge.l2!.truncated);
  assert.equal(JSON.parse(huge.l2!.text).items[0].truncated, true);
  assert.doesNotMatch(huge.text, /SECRET|private\.test|data:image|<img|!\[image/);
  assert.ok(parseNotebookStudyContext({ notebookId: notebook.id, studyMode: "learn", l1: huge.l1.text, l2: huge.l2!.text }).ok);
});

test("server shape checks reject oversized layers, browser instructions, images and invalid notebook modes", () => {
  const base = { notebookId: notebook.id, studyMode: "learn", l1: "State" };
  assert.ok(parseNotebookStudyContext(base).ok);
  for (const patch of [{ l1: "x".repeat(4_001) }, { l2: "x".repeat(12_001) }]) {
    assert.deepEqual(parseNotebookStudyContext({ ...base, ...patch }), { ok: false, reason: "notebook_context_too_large" });
  }
  for (const patch of [{ brief: "browser instructions" }, { tokens: 0 }, { studyMode: "mastered" }, { notebookId: "../foreign" },
    { l1: "data:image/png;base64,secret" }, { l2: [{ type: "image" }] }, { l1: "" }, { l2: "<img src='secret'>" }]) {
    assert.deepEqual(parseNotebookStudyContext({ ...base, ...patch }), { ok: false, reason: "invalid_notebook_context" });
  }
});

test("local attachment schemes never leak and the generated layers pass the server parser", () => {
  const built = buildNotebookContext({ ...input, notebook: { ...notebook, name: "Course blob:https://private.test/BOOK_SECRET" },
    entries: [{ id: "w1", notebookId: notebook.id, problem: "Work from blob:https://private.test/IMAGE_SECRET",
      takeaway: "Use file:///private/NOTES_SECRET", stuckPoint: { source: "student", text: "Need file:///private/EVIDENCE_SECRET" } }],
    cards: [{ id: "c1", notebookId: notebook.id, front: "Look at blob:https://private.test/CARD_SECRET", back: "Try file:///private/BACK_SECRET" }],
    entryIds: ["w1"], cardIds: ["c1"] });
  assert.doesNotMatch(built.text, /SECRET|blob:|file:|private\.test/);
  assert.ok(parseNotebookStudyContext({ notebookId: notebook.id, studyMode: "learn", l1: built.l1.text, l2: built.l2!.text }).ok);
});

test("normal words containing URI suffixes and valid colon-delimited identifiers remain unchanged", () => {
  const book = { id: "nb-file:1", name: "Describe the profile: curve", sections: [{ id: "ns-file:1", name: "Profile: curve" }] };
  const built = buildNotebookContext({ notebook: book, entries: [{ id: "w-file:1", notebookId: book.id, sectionId: "ns-file:1",
    problem: "Describe the profile: curve" }], cards: [], today, entryIds: ["w-file:1"] });
  const l1 = JSON.parse(built.l1.text), l2 = JSON.parse(built.l2!.text);
  assert.equal(l1.notebook.id, book.id);
  assert.equal(l1.notebook.name, book.name);
  assert.equal(l1.sections[0].id, "ns-file:1");
  assert.equal(l2.items[0].id, "w-file:1");
  assert.equal(l2.items[0].problem, "Describe the profile: curve");
  assert.ok(parseNotebookStudyContext({ notebookId: book.id, studyMode: "learn", l1: built.l1.text, l2: built.l2!.text }).ok);
  assert.ok(parseNotebookStudyContext({ notebookId: book.id, studyMode: "learn", l1: "Describe the profile: curve and metadata: counts" }).ok);
});
