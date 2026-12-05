import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { Blob as NodeBlob } from "node:buffer";
import { createServer } from "vite";
import { indexedDB } from "fake-indexeddb";
import { mount, window } from "./support-dom.ts";

Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });
// fake-indexeddb uses structuredClone: Node's Blob preserves the real bytes across that boundary.
Object.defineProperty(globalThis, "Blob", { value: NodeBlob, configurable: true });
const noop = () => {};

test("history collection owns its images and active chat rename survives later messages", async t => {
  const vite = await createServer({ root: process.cwd(), configFile: false, envFile: false,
    server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { default: useHistoryActions } = await vite.ssrLoadModule("/src/history/useHistoryActions.ts");
    const { default: useWrongBookActions } = await vite.ssrLoadModule("/src/wrongBook/useWrongBookActions.ts");
    const { default: useChatThread } = await vite.ssrLoadModule("/src/chat/useChatThread.ts");
    const { default: useHistoryPersistence } = await vite.ssrLoadModule("/src/history/useHistoryPersistence.ts");
    const { historyQuestionImages } = await vite.ssrLoadModule("/src/history/historyImages.ts");
    const storage = await vite.ssrLoadModule("/src/localStudyStorage.ts");
    const { redoImageIds } = await vite.ssrLoadModule("/src/solve/redoImageIds.ts");
    const owner = "audit-image-owner";
    let serial = 0;
    const photoSession = () => {
      const id = `source-${++serial}`;
      return { id, ownerId: owner, subject: "math", historyType: "solve", title: "photo question", problem: "", hadImage: true,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        messages: [{ id: "u", role: "user", displayText: "", hadImage: true, imageIds: [`history-img-${id}-0-0`] }] };
    };
    const storePhoto = async (session: ReturnType<typeof photoSession>, imageOwner = owner) => {
      await storage.saveWrongBookImages({ ownerId: imageOwner, images: [{ id: session.messages[0].imageIds[0], blob: new Blob(["original image"], { type: "image/png" }) }] });
      await storage.saveHistorySession(session, { prune: false });
    };
    async function collect(session: ReturnType<typeof photoSession>, options: { cancel?: boolean; failSave?: boolean } = {}) {
      let entries: any[] = [], proposed: any[] = [], histories: any[] = [session], actions: any;
      let error = "";
      function Probe() {
        const wrong = useWrongBookActions({ customChaptersBySubject: {}, persistCustomChapters: noop, historyOwnerId: owner,
          entries, refreshLocalStudyData: async () => {}, setLocalStorageError: (text: string) => { error = text; },
          persist: (change: any) => { proposed = typeof change === "function" ? change(entries) : change; if (options.failSave) return false; entries = proposed; return true; },
          accessToken: "", user: { id: owner }, refreshSession: async () => null, clearSession: noop, chaptersFor: () => [], subject: "math",
          localWrongBookImagesEnabled: true, setClassificationEditorEntryId: noop, setContentEditorEntryId: noop,
          solve: { getActiveSessionId: () => "", linkActiveSessionToEntry: async () => {}, setSavedMsg: noop }, explain: { problem: "", images: [] },
          notebookPicker: { request: async () => options.cancel ? null : { notebookId: "book", sectionId: null, reason: "" }, markSaved: noop } });
        actions = useHistoryActions({ entries, flashcards: [], historyOwnerId: owner, historySessions: histories,
          setHistorySessions: (value: any) => { histories = typeof value === "function" ? value(histories) : value; }, historyPruneAcknowledged: false,
          scheduleHistoryDeletionTombstones: noop, refreshLocalStudyData: async () => {}, setLocalStorageError: (text: string) => { error = text; },
          continuingHistoryId: "", setContinuingHistoryId: noop, addingHistoryId: null, setAddingHistoryId: noop,
          handleTabChange: noop, handleSubjectChange: noop, addEntry: wrong.addEntry,
          solve: { resumeHistorySession: noop, renameActiveSession: noop }, explain: { resume: noop, renameActiveSession: noop },
          chatThread: { resume: noop }, cloudRuntime: { schedule: noop } });
        return null;
      }
      const view = await mount(() => React.createElement(Probe));
      try { await act(async () => { await actions.handleAddHistoryToWrongBook(session); }); }
      finally { view.unmount(); }
      return { entries, histories, proposed, error };
    }

    await t.test("deleting source history retains independently copied question bytes", async () => {
      const session = photoSession(); await storePhoto(session);
      const result = await collect(session);
      assert.equal(result.error, ""); assert.equal(result.entries.length, 1);
      const ids = result.entries[0].imageIds;
      assert.equal(ids.length, 1); assert.notEqual(ids[0], session.messages[0].imageIds[0]);
      await storage.deleteHistorySession(owner, session.id);
      assert.equal(await storage.getWrongBookImage(owner, session.messages[0].imageIds[0]), null);
      const saved = await storage.getWrongBookImage(owner, ids[0]);
      assert.equal(await saved.blob.text(), "original image");
      assert.deepEqual(redoImageIds(result.entries[0], [], owner), ids);
    });
    await t.test("missing original image blocks collection without linking the history", async () => {
      const session = photoSession(); await storage.saveHistorySession(session, { prune: false });
      const result = await collect(session);
      assert.equal(result.entries.length, 0); assert.match(result.error, /图片/);
      assert.equal((await storage.readHistorySessionRaw(owner, session.id)).wrongBookEntryId, undefined);
    });
    await t.test("an image in another account cannot be used", async () => {
      const session = photoSession(); await storePhoto(session, "other-owner");
      const result = await collect(session);
      assert.equal(result.entries.length, 0); assert.ok(result.error);
      await assert.rejects(historyQuestionImages({ ...session, ownerId: "other-owner" }, owner));
    });
    await t.test("legacy image flags and incomplete image sets never silently become text-only", async () => {
      const session = photoSession(); await storePhoto(session);
      await assert.rejects(historyQuestionImages({ ...session, messages: [{ role: "user", displayText: "" }] }, owner));
      session.messages[0].imageIds.push("missing-second-image");
      await assert.rejects(historyQuestionImages(session, owner));
    });
    await t.test("cancelled notebook selection leaves original images and history intact", async () => {
      const session = photoSession(); await storePhoto(session);
      const result = await collect(session, { cancel: true });
      assert.equal(result.entries.length, 0); assert.equal(result.error, "");
      assert.ok(await storage.getWrongBookImage(owner, session.messages[0].imageIds[0]));
      assert.equal((await storage.readHistorySessionRaw(owner, session.id)).wrongBookEntryId, undefined);
    });
    await t.test("failed entry save removes copied images without deleting source images", async () => {
      const session = photoSession(); await storePhoto(session);
      const result = await collect(session, { failSave: true });
      assert.equal(result.entries.length, 0); assert.ok(result.error); assert.equal(result.proposed.length, 1);
      assert.equal(await storage.getWrongBookImage(owner, result.proposed[0].imageIds[0]), null);
      assert.ok(await storage.getWrongBookImage(owner, session.messages[0].imageIds[0]));
    });
    await t.test("later answer attachments are not copied into the question", async () => {
      const session = photoSession(); await storePhoto(session);
      (session.messages as any[]).push({ id: "answer", role: "user", hadImage: true, imageIds: ["unavailable-answer"] });
      assert.equal((await historyQuestionImages(session, owner)).length, 1);
      assert.deepEqual(await historyQuestionImages({ ...session, messages: [{ role: "user", displayText: "text only" }, ...session.messages] }, owner), []);
    });
    await t.test("renaming the active chat survives a subsequent reply; another id cannot rename it", async () => {
      const chatOwner = "audit-rename-owner";
      const chatSession = { id: "chat-source", ownerId: chatOwner, subject: "general", historyType: "chat", title: "Original title", problem: "hello", hadImage: false,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        messages: [{ id: "u1", role: "user", displayText: "hello", apiContent: "hello" }, { id: "a1", role: "assistant", displayText: "hello back", apiContent: "hello back" }] };
      await storage.saveHistorySession(chatSession, { prune: false });
      let chat: any, actions: any, histories: any[] = [chatSession];
      function ChatProbe() {
        const persistence = useHistoryPersistence({ historyOwnerId: chatOwner, historyPruneAcknowledged: false, scheduleHistoryDeletionTombstones: noop,
          entries: [], flashcards: [], refreshLocalStudyData: async () => {}, setLocalStorageError: noop, hasFeature: () => true,
          historyOwnerRef: { current: chatOwner }, explainRouteKeyRef: { current: "" }, cloudRuntime: { schedule: noop } });
        chat = useChatThread({ accessToken: "offline", historyOwnerId: chatOwner, refreshSession: async () => ({ access_token: "offline" }), clearSession: noop,
          authSessionMessage: "expired", applyUsageResult: noop, persistChatHistory: persistence.persistChatHistory, canPersistHistory: () => false, makeSessionId: () => "unused" });
        actions = useHistoryActions({ entries: [], flashcards: [], historyOwnerId: chatOwner, historySessions: histories,
          setHistorySessions: (value: any) => { histories = typeof value === "function" ? value(histories) : value; }, historyPruneAcknowledged: false, scheduleHistoryDeletionTombstones: noop,
          refreshLocalStudyData: async () => {}, setLocalStorageError: noop, continuingHistoryId: "", setContinuingHistoryId: noop,
          addingHistoryId: null, setAddingHistoryId: noop, handleTabChange: noop, handleSubjectChange: noop, addEntry: async () => null,
          solve: { resumeHistorySession: noop, renameActiveSession: noop }, explain: { resume: noop, renameActiveSession: noop },
          chatThread: chat, cloudRuntime: { schedule: noop } });
        return null;
      }
      const view = await mount(() => React.createElement(ChatProbe));
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async () => new Response('event: start\ndata: {"requestId":"audit"}\n\nevent: delta\ndata: {"text":"new reply"}\n\nevent: done\ndata: {"finishReason":"stop"}\n\n', { headers: { "Content-Type": "text/event-stream" } });
      try {
        await act(async () => { await chat.resume(chatSession, structuredClone(chatSession.messages)); });
        await act(async () => { await actions.handleRenameHistory(chatSession.id, "User renamed title"); });
        assert.equal((await storage.readHistorySessionRaw(chatOwner, chatSession.id)).title, "User renamed title");
        chat.renameActiveSession("different-session", "Wrong title");
        await act(async () => { await chat.send("next message"); });
        const after = await storage.readHistorySessionRaw(chatOwner, chatSession.id);
        assert.equal(after.title, "User renamed title"); assert.equal(after.messages.at(-1).displayText, "new reply");
      } finally { view.unmount(); globalThis.fetch = originalFetch; }
    });
  } finally { await vite.close(); }
});
