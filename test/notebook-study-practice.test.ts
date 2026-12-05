import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { mount, window } from "./support-dom.ts";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import { notebookPracticeCandidates, notebookPracticeSourceId, NOTEBOOK_PRACTICE_SUBJECTS, isNotebookPracticeSubject, notebookPracticeDefaultSubject } from "../src/notebookStudy/notebookPractice.ts";
import type useNotebookPracticeSaver from "../src/notebookStudy/useNotebookPracticeSaver.ts";
import type useWrongBookActions from "../src/wrongBook/useWrongBookActions.ts";
import type { WrongBookActionsDeps } from "../src/wrongBook/useWrongBookActions.ts";
import type useWrongBookReviewActions from "../src/wrongBook/useWrongBookReviewActions.ts";
import type { WrongBookReviewActionsDeps } from "../src/wrongBook/useWrongBookReviewActions.ts";
import type useChatThread from "../src/chat/useChatThread.ts";
import type { WrongBookEntry } from "../src/study/runtimeTypes.ts";
import type { NotebookPracticeSaveInput } from "../src/notebookStudy/types.ts";
import { sm2Update } from "../src/study/sm2.ts";
import { addDays, todayISO } from "../src/study/dates.ts";

const book = { id: "book-a", name: "Physics", cover: "plain" as const, sections: [], sortOrder: 0, createdAt: "2026-10-13", updatedAt: "2026-10-13" };
const conversation = Object.freeze([
  { id: "request", role: "user", displayText: "Give me a question" },
  { id: "practice", role: "assistant", displayText: "A mass of 2 kg accelerates at 3 m/s². Find the force. Hint: F = ma." },
  { id: "partial", role: "assistant", displayText: "Unfinished", generationStatus: "incomplete" },
]);
const saveInput = { notebookId: book.id, sessionId: "chat-a", messageId: "practice", problem: "A mass of 2 kg accelerates at 3 m/s². Find the force.", subjectKey: "physics" };

test("practice subject choices use the existing four subject keys and reject unsupported or inherited keys", () => {
  assert.deepEqual(NOTEBOOK_PRACTICE_SUBJECTS, ["math", "chemistry", "physics", "biology"]);
  assert.equal(notebookPracticeDefaultSubject("physics"), "physics");
  assert.equal(notebookPracticeDefaultSubject("unsupported"), "math");
  for (const key of ["unsupported", "__proto__", "constructor", "general", null]) assert.equal(isNotebookPracticeSubject(key), false);
});

test("practice candidates exclude student requests, unfinished replies and empty bodies", () => {
  assert.deepEqual(notebookPracticeCandidates(conversation), [{ id: "practice", text: conversation[1].displayText, round: 1 }]);
  assert.equal(notebookPracticeSourceId("chat-a", "practice"), notebookPracticeSourceId("chat-a", "practice"));
  assert.notEqual(notebookPracticeSourceId("chat-b", "practice"), notebookPracticeSourceId("chat-a", "practice"));
  assert.notEqual(notebookPracticeSourceId("chat:a", "b"), notebookPracticeSourceId("chat", "a:b"));
  assert.notEqual(notebookPracticeSourceId('chat"a', "b"), notebookPracticeSourceId("chat", 'a"b'));
});

async function fixture() {
  const loaded = await loadRuntimeHook<typeof useNotebookPracticeSaver>("src/notebookStudy/useNotebookPracticeSaver.ts", {});
  const requests: Array<Record<string, unknown>> = [];
  const saved: unknown[][] = [];
  let resolveChoice!: (choice: Choice | null) => void;
  type Choice = { notebookId: string; notebookName: string; sectionId: string | null; reason: string };
  let choose: () => Promise<Choice | null> = async () => ({ notebookId: book.id, notebookName: book.name, sectionId: null, reason: "" });
  const original = Object.freeze({ id: "old", notebookId: book.id, status: "active", interval: 7, repetition: 2, nextReview: "2026-10-20", reviewCount: 4 });
  let props: Parameters<typeof useNotebookPracticeSaver>[0] = { ownerId: "owner", ownerRef: { current: "owner" }, canStudy: true,
    notebooks: [book], entries: [original], conversation, sessionId: "chat-a", selection: { notebookId: book.id, studyMode: "practice" },
    picker: { request: async request => { requests.push(request); return choose(); }, markSaved() {} },
    addEntry: async (...args) => { saved.push(args); return "new-entry"; },
  };
  let save!: ReturnType<typeof useNotebookPracticeSaver>;
  function Probe() { save = loaded.hook(props); return null; }
  const harness = await mount(() => React.createElement(Probe));
  return {
    requests, saved, original,
    save: (input = saveInput) => save(input),
    set: async (next: Partial<typeof props>) => { props = { ...props, ...next }; await harness.rerender(); },
    cancel: () => { choose = async () => null; },
    defer: () => { choose = () => new Promise(resolve => { resolveChoice = resolve; }); },
    resolve: () => resolveChoice({ notebookId: book.id, notebookName: book.name, sectionId: null, reason: "" }),
    close: async () => { harness.unmount(); await loaded.close(); },
  };
}

test("a student-confirmed practice stem uses the current notebook picker and existing save action without changing old review fields", async () => {
  const f = await fixture();
  try {
    const before = JSON.stringify(f.original);
    const result = await f.save();
    assert.deepEqual(result, { entryId: "new-entry", notebookName: book.name });
    assert.equal(f.requests[0].preferredNotebookId, book.id); assert.equal(f.requests[0].includeReason, false);
    assert.equal(f.requests[0].subjectKey, "physics"); assert.equal(f.requests[0].subjectName, "物理");
    assert.equal(f.saved[0][3], "physics");
    assert.equal(f.saved[0][0], saveInput.problem); assert.notEqual(f.saved[0][0], conversation[0].displayText);
    assert.deepEqual(f.saved[0][6], { historySessionId: "chat-a" });
    const metadata = f.saved[0][7] as Record<string, unknown>;
    assert.equal(metadata.notebookId, book.id); assert.equal(metadata.source, "generated_practice");
    for (const field of ["nextReview", "interval", "repetition", "status", "selfClaim"]) assert.equal(Object.hasOwn(metadata, field), false);
    assert.equal(JSON.stringify(f.original), before);
  } finally { await f.close(); }
});

test("cancelled picker, unsupported source, readonly access and changed owner cannot write practice", async () => {
  const f = await fixture();
  try {
    assert.equal(await f.save({ ...saveInput, messageId: "request" }), null);
    for (const subjectKey of ["unsupported", "__proto__", "constructor"]) assert.equal(await f.save({ ...saveInput, subjectKey }), null);
    assert.equal(f.requests.length, 0);
    await f.set({ canStudy: false }); assert.equal(await f.save(), null);
    await f.set({ canStudy: true, ownerRef: { current: "other-owner" } }); assert.equal(await f.save(), null);
    await f.set({ ownerRef: { current: "owner" } }); f.cancel(); assert.equal(await f.save(), null);
    assert.equal(f.saved.length, 0);
  } finally { await f.close(); }
});

test("late picker completion rechecks downgrade, mode change and deleted notebook; concurrent saves run once", async () => {
  const f = await fixture();
  try {
    f.defer();
    const pending = f.save(); await act(async () => { await Promise.resolve(); });
    assert.equal(await f.save(), null); assert.equal(f.requests.length, 1);
    await f.set({ canStudy: false }); f.resolve(); assert.equal(await pending, null); assert.equal(f.saved.length, 0);
    await f.set({ canStudy: true });
    f.defer(); const modePending = f.save(); await act(async () => { await Promise.resolve(); });
    await f.set({ selection: { notebookId: book.id, studyMode: "learn" } }); f.resolve(); assert.equal(await modePending, null);
    await f.set({ selection: { notebookId: book.id, studyMode: "practice" } });
    f.defer(); const deletedPending = f.save(); await act(async () => { await Promise.resolve(); });
    await f.set({ notebooks: [] }); f.resolve(); assert.equal(await deletedPending, null);
    assert.equal(f.saved.length, 0);
  } finally { await f.close(); }
});

test("retrying a source that was already saved does not append a duplicate practice question", async () => {
  const f = await fixture();
  try {
    await f.set({ entries: [{ id: "already-saved", notebookId: book.id, generatedQuestionId: notebookPracticeSourceId("chat-a", "practice") }] });
    assert.deepEqual(await f.save(), { entryId: "already-saved", notebookName: book.name });
    assert.equal(f.requests.length, 0); assert.equal(f.saved.length, 0);
  } finally { await f.close(); }
});

test("a matching practice source synchronized while the picker is open is reused without another write", async () => {
  const f = await fixture();
  try {
    f.defer(); const pending = f.save(); await act(async () => { await Promise.resolve(); });
    await f.set({ entries: [{ id: "synced-existing", notebookId: book.id, generatedQuestionId: notebookPracticeSourceId("chat-a", "practice") }] });
    f.resolve();
    assert.deepEqual(await pending, { entryId: "synced-existing", notebookName: book.name });
    assert.equal(f.requests.length, 1); assert.equal(f.saved.length, 0);
  } finally { await f.close(); }
});

test("a removed or incomplete source after picker admission cannot be saved", async () => {
  const f = await fixture();
  try {
    for (const nextConversation of [conversation.filter(message => message.id !== "practice"), conversation.map(message => message.id === "practice" ? { ...message, generationStatus: "incomplete" } : message)]) {
      await f.set({ conversation });
      f.defer(); const pending = f.save(); await act(async () => { await Promise.resolve(); });
      await f.set({ conversation: nextConversation }); f.resolve();
      assert.equal(await pending, null); assert.equal(f.saved.length, 0);
    }
    assert.equal(f.requests.length, 2);
  } finally { await f.close(); }
});

test("the actual practice dialog defaults to the current subject and lets the student choose another of the four subjects", async () => {
  const loaded = await loadRuntimeHook<React.ComponentType<Record<string, unknown>>>("src/notebookStudy/NotebookPracticeDialog.tsx", {});
  const submitted: NotebookPracticeSaveInput[] = [];
  const harness = await mount(() => React.createElement(loaded.hook, { notebookId: book.id, sessionId: "chat-a", candidates: notebookPracticeCandidates(conversation),
    defaultSubjectKey: "physics", onClose() {}, onContinue: (input: NotebookPracticeSaveInput) => submitted.push(input) }));
  try {
    const subjectSelect = harness.findAll("select")[1] as HTMLSelectElement;
    assert.equal(subjectSelect.value, "physics");
    assert.deepEqual([...subjectSelect.options].map(option => option.value), NOTEBOOK_PRACTICE_SUBJECTS);
    await act(async () => { subjectSelect.value = "chemistry"; subjectSelect.dispatchEvent(new window.Event("change", { bubbles: true })); });
    await harness.click(".msc-notebook-modal-actions .msc-btn-primary");
    assert.equal(submitted[0].subjectKey, "chemistry");
    assert.equal(submitted[0].messageId, "practice");
  } finally { harness.unmount(); await loaded.close(); }
});

test("actual chat and practice save preserve old review state; only the existing student rating applies SM-2", async () => {
  const mocks = { "src/localStudyStorage.ts": { saveWrongBookImages: async () => {}, deleteWrongBookImages: async () => {} } };
  const edit = await loadRuntimeHook<typeof useWrongBookActions>("src/wrongBook/useWrongBookActions.ts", mocks);
  const review = await loadRuntimeHook<typeof useWrongBookReviewActions>("src/wrongBook/useWrongBookReviewActions.ts", {});
  const practice = await loadRuntimeHook<typeof useNotebookPracticeSaver>("src/notebookStudy/useNotebookPracticeSaver.ts", {});
  const chat = await loadRuntimeHook<typeof useChatThread>("src/chat/useChatThread.ts", {
    "src/ai/studyApi.ts": { askClaude: async () => ({ reply: { apiContent: conversation[1].displayText, displayText: conversation[1].displayText } }) },
  });
  const old: WrongBookEntry = Object.freeze({ id: "old", notebookId: book.id, subject: "physics", problem: "Original physics problem", status: "active",
    easiness: 2.5, repetition: 2, interval: 7, reviewCount: 4, nextReview: "2026-10-20", updatedAt: "2026-10-12" });
  const other: WrongBookEntry = Object.freeze({ ...old, id: "other-book-entry", notebookId: "other-book" });
  let entries: WrongBookEntry[] = [old, other];
  let writes = 0;
  const persist = (next: WrongBookEntry[] | ((current: WrongBookEntry[]) => WrongBookEntry[])) => { writes++; entries = typeof next === "function" ? next(entries) : next; return true; };
  const shared = { historyOwnerId: "owner", persist, refreshLocalStudyData: async () => [], setLocalStorageError() {}, accessToken: "fixture",
    user: { id: "owner" } as WrongBookActionsDeps["user"], refreshSession: async () => null, clearSession() {}, setClassificationEditorEntryId() {}, setContentEditorEntryId() {} };
  let thread!: ReturnType<typeof useChatThread>;
  let save!: ReturnType<typeof useNotebookPracticeSaver>;
  function Probe() {
    thread = chat.hook({ accessToken: "fixture", refreshSession: async () => null, clearSession() {}, authSessionMessage: "auth", applyUsageResult() {},
      makeSessionId: () => "chat-a", notebookStudyEnabled: true, getNotebookContext: () => ({ notebookId: book.id, studyMode: "practice", l1: "Current notebook" }),
      notebookAuth: { ownerId: "owner", currentOwnerId: () => "owner" },
      persistChatHistory: async () => true });
    const deps: WrongBookActionsDeps = { ...shared, entries, customChaptersBySubject: {}, persistCustomChapters: () => true, chaptersFor: () => [], subject: "physics", localWrongBookImagesEnabled: false,
      solve: { getActiveSessionId: () => "", linkActiveSessionToEntry: async () => {}, lastSavedEntryId: null, setSavedMsg() {} }, explain: { problem: "", images: [] },
      notebookPicker: { request: async () => null, markSaved() {} } };
    const actions = edit.hook(deps);
    save = practice.hook({ ownerId: "owner", ownerRef: { current: "owner" }, canStudy: true, notebooks: [book], entries,
      conversation: thread.conversation, sessionId: thread.sessionId, selection: thread.notebookStudy,
      picker: { request: async () => ({ notebookId: book.id, notebookName: book.name, sectionId: null, reason: "" }), markSaved() {} }, addEntry: actions.addEntry });
    return null;
  }
  const harness = await mount(() => React.createElement(Probe));
  try {
    const before = JSON.stringify(entries);
    await act(async () => { await thread.startNotebook({ notebookId: book.id, studyMode: "practice" }); });
    await act(async () => { await thread.send("Give me a question"); });
    assert.equal(writes, 0); assert.equal(JSON.stringify(entries), before);
    const candidate = notebookPracticeCandidates(thread.conversation).at(-1)!;
    await act(async () => { await save({ ...saveInput, messageId: candidate.id }); });
    const saved = entries.find(entry => entry.source === "generated_practice")!;
    assert.equal(writes, 1); assert.equal(saved.subject, "physics"); assert.equal(saved.notebookId, book.id);
    assert.equal(saved.problem, saveInput.problem); assert.equal(saved.historySessionId, "chat-a");
    assert.equal(saved.repetition, 0); assert.equal(saved.interval, 0); assert.equal(saved.reviewCount, 0); assert.equal(saved.status, "active");
    assert.equal(saved.nextReview, addDays(todayISO(), 1));
    assert.equal(JSON.stringify(entries.filter(entry => entry.id === old.id || entry.id === other.id)), before);
    const reviewing: WrongBookReviewActionsDeps = { ...shared, entries, solve: { setLastSavedEntryId() {} } };
    assert.equal(review.hook(reviewing).updateReview(old.id, 4), true);
    const rated = entries.find(entry => entry.id === old.id)!;
    const expected = sm2Update({ easiness: 2.5, repetition: 2, interval: 7 }, 4);
    assert.deepEqual({ easiness: rated.easiness, repetition: rated.repetition, interval: rated.interval }, expected);
    assert.equal(rated.nextReview, addDays(todayISO(), expected.interval)); assert.equal(rated.reviewCount, 5);
    assert.equal(entries.find(entry => entry.id === other.id), other);
    assert.equal(entries.find(entry => entry.id === saved.id), saved);
    assert.equal(writes, 2);
  } finally { harness.unmount(); await Promise.all([edit.close(), review.close(), practice.close(), chat.close()]); }
});
