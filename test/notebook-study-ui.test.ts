import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mount, window } from "./support-dom.ts";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import { notebookPageTab, notebookHistoryLabel, notebookConversations } from "../src/notebookStudy/notebookStudyView.ts";
import { notebookRequestContext } from "../src/notebookStudy/notebookStudyRuntime.ts";
import { notebookSettingsRequest } from "../src/notebookStudy/notebookStudyApi.ts";
import type useChatThread from "../src/chat/useChatThread.ts";
import type { NotebookStudyRequestContext, NotebookStudySelection } from "../src/notebookStudy/types.ts";
import type { Notebook } from "../src/notebooks/notebookModel.ts";
import type useHistoryPersistence from "../src/history/useHistoryPersistence.ts";
import type { HistoryPersistenceDeps } from "../src/history/useHistoryPersistence.ts";
import type { HistorySession } from "../src/history.ts";
import { persistFixtureHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";
import { readAllHistorySessionsRaw, saveHistorySession, type HistoryWriteTicket, type StudyRecord } from "../src/localStudyStorage.ts";

const book: Notebook = { id: "book-a", name: "Physics", cover: "ruled", sections: [{ id: "section-a", name: "Mechanics", sortOrder: 0 }], sortOrder: 0, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z" };

test("book tabs keep the old default when disabled and apply the entitled default only when enabled", () => {
  assert.equal(notebookPageTab(null, false, true), "wrong");
  assert.equal(notebookPageTab("conversations", false, true), "wrong");
  assert.equal(notebookPageTab("materials", false, true), "wrong");
  assert.equal(notebookPageTab("cards", false, true), "cards");
  assert.equal(notebookPageTab(null, true, false), "wrong");
  assert.equal(notebookPageTab(null, true, true), "conversations");
  assert.equal(notebookPageTab("wrong", true, true), "wrong");
});

test("book history uses stable membership, preserves recent order and labels deleted books", () => {
  const sessions: HistorySession[] = [
    { id: "old", notebookId: book.id, studyMode: "review", updatedAt: "2026-10-01" },
    { id: "other", notebookId: "book-b", updatedAt: "2026-10-13" },
    { id: "new", notebookId: book.id, studyMode: "ask", updatedAt: "2026-10-12" },
  ];
  assert.deepEqual(notebookConversations(sessions, book.id).map(item => item.id), ["new", "old"]);
  assert.equal(notebookHistoryLabel(sessions[0], [book]), "Physics · 复习");
  assert.equal(notebookHistoryLabel(sessions[0], []), "书本已删除 · 复习");
  assert.equal(notebookHistoryLabel({ id: "unbooked" }, [book]), "");
  assert.equal(sessions[0].id, "old");
});

test("answer context is rebuilt from current membership and never writes review fields", () => {
  const entry = Object.freeze({ id: "wrong-a", notebookId: book.id, sectionId: "section-a", problem: "Resolve the force", status: "active", nextReview: "2026-10-01", interval: 3, repetition: 2, reviewCount: 4, easiness: 2.5 });
  const card = Object.freeze({ id: "card-a", notebookId: book.id, front: "Newton", back: "Force", status: "active", nextReview: "2026-10-01", interval: 3, repetition: 2 });
  const selected: NotebookStudySelection = { notebookId: book.id, studyMode: "review", entryIds: [entry.id] };
  const input = { enabled: true, canStudy: true, notebooks: [book], entries: [entry], cards: [card], locale: "en" as const, now: new Date("2026-10-13T12:00:00Z") };
  const before = JSON.stringify({ entry, card });
  const first = notebookRequestContext(selected, input)!;
  assert.equal(first.notebookId, book.id);
  assert.equal(first.studyMode, "review");
  assert.match(first.l2!, /Resolve the force/);
  assert.equal(notebookRequestContext(selected, { ...input, enabled: false }), undefined);
  assert.equal(notebookRequestContext(selected, { ...input, canStudy: false }), undefined);
  assert.equal(notebookRequestContext(selected, { ...input, notebooks: [] }), undefined);
  const changed = notebookRequestContext(selected, { ...input, entries: [{ ...entry, problem: "Updated question" }] })!;
  assert.match(changed.l2!, /Updated question/);
  assert.equal(JSON.stringify({ entry, card }), before);
});

test("settings 403 stays a business error and does not refresh authentication", async () => {
  const previous = globalThis.fetch;
  let refreshes = 0;
  try {
    globalThis.fetch = async () => Response.json({ reason: "notebook_study_locked", error: "Locked" }, { status: 403 });
    await assert.rejects(notebookSettingsRequest({ action: "get", notebookId: book.id }, {
      accessToken: "fixture", getSession: async () => { refreshes++; return { access_token: "new" }; },
      ownerId: "owner", currentOwnerId: () => "owner",
    }), (error: unknown) => (error as { status: number; reason: string }).status === 403 && (error as { reason: string }).reason === "notebook_study_locked");
    assert.equal(refreshes, 0);
  } finally { globalThis.fetch = previous; }
});

test("settings 401 refreshes once and validates that the response belongs to this book", async () => {
  const previous = globalThis.fetch;
  let calls = 0;
  let refreshes = 0;
  try {
    globalThis.fetch = async () => ++calls === 1 ? Response.json({}, { status: 401 }) : Response.json({ settings: { notebookId: book.id, brief: "Course goal", updatedAt: "2026-10-13" }, writable: true });
    const result = await notebookSettingsRequest({ action: "get", notebookId: book.id }, {
      accessToken: "old", getSession: async () => { refreshes++; return { access_token: "new", user: { id: "owner" } }; },
      ownerId: "owner", currentOwnerId: () => "owner",
    });
    assert.equal(refreshes, 1); assert.equal(calls, 2); assert.equal(result.settings?.brief, "Course goal");
    globalThis.fetch = async () => Response.json({ settings: { notebookId: "wrong-book", brief: "private", updatedAt: "2026-10-13" }, writable: true });
    await assert.rejects(notebookSettingsRequest({ action: "get", notebookId: book.id }, { accessToken: "fixture", ownerId: "owner", currentOwnerId: () => "owner" }), /返回内容不完整/);
  } finally { globalThis.fetch = previous; }
});

test("the actual chat thread sends fresh notebook context and preserves metadata through resume and save", async () => {
  const previousFetch = globalThis.fetch;
  const calls: Array<Record<string, unknown>> = [];
  const saves: Array<Record<string, unknown>> = [];
  let context: NotebookStudyRequestContext | undefined = { notebookId: book.id, studyMode: "learn", l1: "Latest learning state" };
  const transport = wrapDurableStudyFetch(async (_input, init) => {
    calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Response.json({ text: "Your next step" });
  }, { stream: false });
  globalThis.fetch = transport;
  const loaded = await loadRuntimeHook<typeof useChatThread>("src/chat/useChatThread.ts", {});
  let thread!: ReturnType<typeof useChatThread>;
  function Probe() {
    thread = loaded.hook({ accessToken: "fixture", historyOwnerId: "owner", refreshSession: async () => null, clearSession() {}, authSessionMessage: "auth", applyUsageResult() {}, makeSessionId: () => `new-chat-${crypto.randomUUID()}`, notebookStudyEnabled: true, notebookAuth: { ownerId: "owner", currentOwnerId: () => "owner" }, getNotebookContext: () => context, persistChatHistory: async (session, messages, belongs) => {
      if (!session || !belongs()) return false;
      saves.push({ ...session });
      await persistFixtureHistory("owner", { ...session, id: String(session.id) }, messages);
      return belongs();
    } });
    return null;
  }
  const harness = await mount(() => React.createElement(Probe));
  try {
    await act(async () => { assert.equal(await thread.startNotebook({ notebookId: book.id, studyMode: "learn", entryIds: ["wrong-a"] }), true); });
    await act(async () => { await thread.send("Help me learn"); });
    assert.deepEqual(calls[0].notebookContext, context);
    assert.equal(saves[0].notebookId, book.id); assert.equal(saves[0].studyMode, "learn");
    context = undefined;
    await act(async () => { await thread.send("Continue after downgrade"); });
    assert.equal(calls[1].notebookContext, undefined);
    await act(async () => { await thread.resume({ id: "restored", notebookId: book.id, studyMode: "review", problem: "saved" }, [{ id: "saved-user", role: "user", apiContent: "saved", displayText: "saved" }]); });
    assert.deepEqual(thread.notebookStudy, { notebookId: book.id, studyMode: "review" });
    await act(async () => { await thread.send("Read the old question"); });
    assert.equal(saves.at(-1)?.notebookId, book.id); assert.equal(saves.at(-1)?.studyMode, "review");
    context = { notebookId: book.id, studyMode: "review", l1: "Must not leak after reset" };
    await act(async () => { await thread.reset(); });
    assert.equal(thread.notebookStudy, null);
    await act(async () => { await thread.send("New ordinary conversation"); });
    assert.equal(calls.at(-1)!.notebookContext, undefined);
    assert.equal(Object.hasOwn(saves.at(-1)!, "notebookId"), false);
    assert.equal(Object.hasOwn(saves.at(-1)!, "studyMode"), false);
    assert.equal(transport.jobs.size, 4);
    assert.equal([...transport.jobs.values()].every(job => job.body.durable === true && job.providerCalls === 1), true);
  } finally { harness.unmount(); await loaded.close(); globalThis.fetch = previousFetch; }
});

test("disabled chat rejects new notebook starts and sends the old request shape", async () => {
  const previousFetch = globalThis.fetch;
  const calls: Array<Record<string, unknown>> = [];
  const transport = wrapDurableStudyFetch(async (_input, init) => {
    calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Response.json({ text: "ordinary" });
  }, { stream: false });
  globalThis.fetch = transport;
  const loaded = await loadRuntimeHook<typeof useChatThread>("src/chat/useChatThread.ts", {});
  let thread!: ReturnType<typeof useChatThread>;
  function Probe() {
    thread = loaded.hook({ accessToken: "fixture", historyOwnerId: "owner", refreshSession: async () => null, clearSession() {}, authSessionMessage: "auth", applyUsageResult() {}, makeSessionId: () => `plain-${crypto.randomUUID()}`, getNotebookContext: () => ({ notebookId: book.id, studyMode: "learn", l1: "ignored" }), persistChatHistory: async (session, messages, belongs) => {
      if (!session || !belongs()) return false;
      await persistFixtureHistory("owner", { ...session, id: String(session.id) }, messages);
      return belongs();
    } });
    return null;
  }
  const harness = await mount(() => React.createElement(Probe));
  try {
    await act(async () => { assert.equal(await thread.startNotebook({ notebookId: book.id, studyMode: "learn" }), false); await thread.send("Ordinary chat"); });
    assert.equal(thread.notebookStudy, null);
    assert.equal(calls[0].notebookContext, undefined);
    assert.equal(calls[0].durable, true);
    assert.equal([...transport.jobs.values()][0].providerCalls, 1);
  } finally { harness.unmount(); await loaded.close(); globalThis.fetch = previousFetch; }
});

test("real history persistence includes notebook metadata and leaves review fields out", async () => {
  const records: Array<Record<string, unknown>> = [];
  const loaded = await loadRuntimeHook<typeof useHistoryPersistence>("src/history/useHistoryPersistence.ts", {
    "src/history/historyImages.ts": { persistHistoryMessageImages: async () => {} },
    "src/localStudyStorage.ts": { saveHistorySession: async (record: StudyRecord, options: { prune?: boolean; writeTicket?: HistoryWriteTicket }) => {
      records.push(record); return saveHistorySession(record, options);
    } },
  });
  try {
    const deps: HistoryPersistenceDeps = { historyOwnerId: "owner", historyOwnerRef: { current: "owner" }, historyPruneAcknowledged: true, explainRouteKeyRef: { current: "context" }, entries: [], flashcards: [], hasFeature: () => true, scheduleHistoryDeletionTombstones() {}, refreshLocalStudyData: async () => [], setLocalStorageError() {}, cloudRuntime: { schedule() {} } };
    const actions = loaded.hook(deps);
    await actions.persistChatHistory({ id: "session", notebookId: book.id, studyMode: "practice", createdAt: "2026-10-13", problem: "Practice" }, [{ id: "message", role: "user", apiContent: "Practice", displayText: "Practice" }], () => true);
    assert.equal(records[0].notebookId, book.id); assert.equal(records[0].studyMode, "practice");
    for (const key of ["nextReview", "interval", "repetition", "status", "selfClaim"]) assert.equal(Object.hasOwn(records[0], key), false);
    const persisted = (await readAllHistorySessionsRaw("owner")).find(session => session.id === "session")!;
    assert.equal(persisted.notebookId, book.id); assert.equal(persisted.studyMode, "practice");
    for (const key of ["nextReview", "interval", "repetition", "status", "selfClaim", "writeTicket", "history_write_fence"]) assert.equal(Object.hasOwn(persisted, key), false);
  } finally { await loaded.close(); }
});

test("book mode dialog lets students explicitly choose a current-book item without starting a paid call", async () => {
  const mode = await loadRuntimeHook<React.ComponentType<Record<string, unknown>>>("src/notebookStudy/NotebookModeDialog.tsx", {});
  const chat = await loadRuntimeHook<React.ComponentType<Record<string, unknown>>>("src/chat/ChatPage.tsx", {});
  try {
    const ModeDialog = mode.hook;
    const selected: NotebookStudySelection[] = [];
    const harness = await mount(() => React.createElement(ModeDialog, { notebook: book, content: [{ kind: "wrong", id: "wrong-a", label: "Force", sectionId: "section-a" }], onStart: async (selection: NotebookStudySelection) => { selected.push(selection); return true; }, onClose() {}, onOpenBackup() {} }));
    try {
      const selectors = harness.findAll("select") as HTMLSelectElement[];
      act(() => { selectors[1].value = "wrong:wrong-a"; selectors[1].dispatchEvent(new window.Event("change", { bubbles: true })); });
      await harness.rerender();
      await harness.click(".msc-notebook-modal-actions .msc-btn-primary");
      assert.deepEqual(selected, [{ notebookId: book.id, studyMode: "learn", entryIds: ["wrong-a"] }]);
    } finally { harness.unmount(); }
    const ChatPage = chat.hook;
    const noop = () => {};
    const thread = { conversation: [{ id: "m", role: "user", apiContent: "original", displayText: "original" }], images: [], input: "", setInput: noop, send: noop, stop: noop, retry: noop, reset: noop };
    const rendered = renderToStaticMarkup(React.createElement(ChatPage, { thread, entitlement: {}, maxImagesThisTurn: 4, MathText: () => null, VoiceInputButton: () => null, UsageBlockedNotice: () => null, handleTabChange: noop, onSelectImages: noop, notebookStudy: { name: "书本已删除", selection: { notebookId: "deleted", studyMode: "ask" }, missing: true, writable: false, onOpenNotebook: noop, onSelectMode: noop } }));
    assert.match(rendered, /书本已删除/); assert.match(rendered, /不再读取书本上下文/);
    assert.doesNotMatch(rendered, /回到这本书/);
  } finally { await Promise.all([mode.close(), chat.close()]); }
});

test("cancel and Escape abort pending notebook admission and late completion cannot reopen the dialog", async () => {
  const mode = await loadRuntimeHook<React.ComponentType<Record<string, unknown>>>("src/notebookStudy/NotebookModeDialog.tsx", {});
  try {
    const ModeDialog = mode.hook;
    for (const action of ["cancel", "escape"]) {
      let closes = 0;
      let signal: AbortSignal | undefined;
      let complete!: (opened: boolean) => void;
      const pending = new Promise<boolean>(resolve => { complete = resolve; });
      const harness = await mount(() => React.createElement(ModeDialog, {
        notebook: book, onClose: () => { closes++; }, onOpenBackup() {},
        onStart: (_selection: NotebookStudySelection, incoming: AbortSignal) => { signal = incoming; return pending; },
      }));
      try {
        await harness.click(".msc-notebook-modal-actions .msc-btn-primary");
        assert.equal(signal?.aborted, false);
        if (action === "cancel") await harness.click(".msc-notebook-modal-actions .msc-btn-secondary");
        else { act(() => document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))); await harness.rerender(); }
        assert.equal(signal?.aborted, true, action);
        assert.equal(closes, 1, action);
        await act(async () => { complete(true); await pending; });
        await harness.rerender();
        assert.equal(closes, 1, "late completion must not perform a second close/start transition");
      } finally { harness.unmount(); }
    }
  } finally { await mode.close(); }
});

test("runtime notebook due counts use the same local calendar day as the existing review queue", () => {
  const selection: NotebookStudySelection = { notebookId: book.id, studyMode: "review" };
  for (const example of [
    { timeZone: "America/Los_Angeles", now: "2026-10-13T00:30:00Z", nextReview: "2026-10-13T06:30:00Z", due: 1 },
    { timeZone: "Asia/Tokyo", now: "2026-10-12T16:30:00Z", nextReview: "2026-10-13T16:30:00Z", due: 0 },
  ]) {
    const context = notebookRequestContext(selection, { enabled: true, canStudy: true, notebooks: [book], cards: [],
      entries: [{ id: "timed", notebookId: book.id, problem: "Question", status: "active", nextReview: example.nextReview }],
      locale: "en", now: new Date(example.now), timeZone: example.timeZone,
    })!;
    assert.equal(JSON.parse(context.l1).counts.dueReviews, example.due, example.timeZone);
  }
});

test("preview-only shelf and book expose reading and brief actions while F9 editing controls stay hidden", async () => {
  const shelfPage = await loadRuntimeHook<React.ComponentType<Record<string, unknown>>>("src/notebooks/NotebookShelfPage.tsx", {});
  const bookPage = await loadRuntimeHook<React.ComponentType<Record<string, unknown>>>("src/notebooks/NotebookPage.tsx", {});
  const noop = () => {};
  try {
    const Shelf = shelfPage.hook;
    const shelf = await mount(() => React.createElement(Shelf, { notebooks: [book], entries: [], cards: [], daysUntil: () => 0,
      canManage: false, onOpenNotebook: noop, onOpenReview: noop, onCreate: noop, onRename: noop, onChangeCover: noop, onReorder: noop, onDelete: noop }));
    try {
      assert.ok(shelf.find(".msc-notebook-cover-open"));
      assert.equal(shelf.findAll(".msc-notebook-header-actions, .msc-action-menu-trigger, .msc-common-books").length, 0);
      assert.doesNotMatch(shelf.html(), /新书本|管理章节|删除书本/);
    } finally { shelf.unmount(); }
    const BookPage = bookPage.hook;
    const page = await mount(() => React.createElement(BookPage, {
      notebook: book, canManage: false, pending: false, tab: "conversations", entries: [], cards: [], wrongBookProps: {}, cardsProps: {},
      canUseWrongBook: false, canUseCards: false, daysUntil: () => 0, onBack: noop, onSelectTab: noop, onOpenReview: noop,
      onRename: noop, onChangeCover: noop, onManageSections: noop, onDelete: noop, onEditBrief: noop,
      study: { ownerId: "owner", canStudy: false, requestOptions: { accessToken: "fixture" }, historySessions: [], onContinue: noop,
        onStart: async () => false, onOpenSubscription: noop, onOpenBackup: noop },
      conversations: React.createElement("p", null, "Read-only history"),
    }));
    try {
      assert.equal(page.findAll(".msc-inline-rename").length, 0);
      await page.click(".msc-action-menu-trigger");
      const menu = page.find(".msc-action-menu").textContent || "";
      assert.match(menu, /查看或编辑书本说明/);
      assert.doesNotMatch(menu, /管理章节|更换封面|删除书本/);
    } finally { page.unmount(); }
  } finally { await Promise.all([shelfPage.close(), bookPage.close()]); }
});
