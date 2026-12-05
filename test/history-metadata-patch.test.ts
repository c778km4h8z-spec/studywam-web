import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { indexedDB } from "fake-indexeddb";
import { mount, window } from "./support-dom.ts";
import type useHistoryActions from "../src/history/useHistoryActions.ts";
import type { HistoryActionsDeps } from "../src/history/useHistoryActions.ts";
import type { StoredHistorySession } from "../src/history/runtimeTypes.ts";
import type { StudyRecord } from "../src/localStudyStorage.ts";
import type { CloudRecord } from "../src/cloudStudySync.ts";

Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });
const noop = () => {};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
function history(id: string, ownerId = "metadata-owner"): StoredHistorySession & StudyRecord {
  return { id, ownerId, subject: "math", historyType: "solve", title: "Original", problem: "Question", hadImage: false,
    createdAt: "2026-11-04T00:00:00.000Z", updatedAt: "2026-11-04T00:00:00.000Z",
    messages: [{ id: "u1", role: "user", displayText: "Question" }] };
}

test("history metadata patches preserve concurrent history writes", async t => {
  const vite = await createServer({ root: process.cwd(), configFile: false, envFile: false,
    server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const hook = (await vite.ssrLoadModule("/src/history/useHistoryActions.ts")).default as typeof useHistoryActions;
    const storage = await vite.ssrLoadModule("/src/localStudyStorage.ts") as typeof import("../src/localStudyStorage.ts");
    const { notebooksCopy } = await vite.ssrLoadModule("/src/copy/notebooks.ts");
    async function fixture(initial: StoredHistorySession, restoreConversation?: HistoryActionsDeps["cloudRuntime"]["restoreConversation"]) {
      let owner = String(initial.ownerId), histories = [initial], actions!: ReturnType<typeof hook>;
      let error = "";
      const picker = deferred<string>(), entered = deferred<void>();
      const events: string[] = [], queued: CloudRecord[] = [];
      function Probe() {
        actions = hook({ entries: [], flashcards: [], historyOwnerId: owner, historySessions: histories,
          setHistorySessions: next => { events.push("histories"); histories = typeof next === "function" ? next(histories) : next; },
          historyPruneAcknowledged: false, scheduleHistoryDeletionTombstones: noop,
          refreshLocalStudyData: async () => { events.push("refresh"); return []; },
          setLocalStorageError: next => { events.push("error"); error = typeof next === "function" ? next(error) : next; },
          continuingHistoryId: "", setContinuingHistoryId: noop, addingHistoryId: null,
          setAddingHistoryId: () => { events.push("adding"); }, handleTabChange: noop, handleSubjectChange: noop,
          addEntry: async () => { entered.resolve(); return picker.promise; },
          solve: { resumeHistorySession: async () => {}, renameActiveSession: () => { events.push("rename"); } },
          explain: { resume: async () => {}, renameActiveSession: noop }, chatThread: { resume: async () => {} },
          cloudRuntime: { restoreConversation, schedule: (records: CloudRecord[]) => { events.push("cloud"); queued.push(...records); } } });
        return null;
      }
      const view = await mount(() => React.createElement(Probe));
      return { view, picker, entered, queued, events,
        get actions() { return actions; }, get histories() { return histories; }, get error() { return error; },
        setHistories: (next: StoredHistorySession[]) => { histories = next; },
        switchOwner: async () => { owner = "metadata-other-owner"; histories = []; await view.rerender(); } };
    }

    await t.test("collection waits for notebook selection without overwriting messages, title, placement or classroom", async () => {
      const original = history("collect-concurrent"); await storage.saveHistorySession(original);
      const f = await fixture(original);
      try {
        const pending = f.actions.handleAddHistoryToWrongBook(original); await f.entered.promise;
        const latest = { ...original, title: "Latest title", notebookId: "changed-book", studyMode: "review" as const,
          teammates: { version: 1, epoch: "room", revision: 4, calls: 2, messages: [] }, localMarker: "keep",
          messages: [...original.messages!, { id: "a1", role: "assistant", displayText: "Saved new answer" }, { id: "u2", role: "user", displayText: "Follow-up" }] };
        const writeTicket = await storage.reserveHistoryWrite(original.ownerId, original.id);
        await storage.saveHistorySession(latest, { writeTicket });
        const other = history("another-history"); f.setHistories([latest, other]); await f.view.rerender();
        await act(async () => { f.picker.resolve("wrong-book-entry"); await pending; });
        const saved = await storage.readHistorySessionRaw(original.ownerId, original.id);
        assert.equal(f.error, ""); assert.equal(saved?.wrongBookEntryId, "wrong-book-entry");
        for (const key of ["title", "messages", "notebookId", "studyMode", "teammates", "localMarker"]) assert.deepEqual(saved?.[key], latest[key as keyof typeof latest]);
        assert.deepEqual(f.histories.map(item => item.id), [original.id, other.id]);
        assert.deepEqual(f.histories[0], saved);
        assert.equal(f.queued.length, 1); assert.equal(f.queued[0].localId, original.id);
        assert.equal(f.queued[0].payload.title, "Latest title");
        assert.equal(f.queued[0].payload.conclusion, "Saved new answer");
      } finally { f.view.unmount(); }
    });

    await t.test("metadata edits keep an already reserved reply ticket valid and survive later stale replies", async () => {
      const original = history("reserved-reply"); await storage.saveHistorySession(original);
      const writeTicket = await storage.reserveHistoryWrite(original.ownerId, original.id);
      await Promise.all([
        storage.patchHistorySessionMetadata(original.ownerId, original.id, { wrongBookEntryId: "entry" }),
        storage.patchHistorySessionMetadata(original.ownerId, original.id, { title: "Manual title" }),
      ]);
      const patched = await storage.readHistorySessionRaw(original.ownerId, original.id);
      const reply = { ...original, title: "Stale automatic title", wrongBookEntryId: null,
        messages: [...original.messages!, { id: "a1", role: "assistant", displayText: "Reply" }] };
      await storage.saveHistorySession(reply, { writeTicket });
      let saved = await storage.readHistorySessionRaw(original.ownerId, original.id);
      assert.equal(saved?.messages?.length, 2); assert.equal(saved?.title, "Manual title"); assert.equal(saved?.wrongBookEntryId, "entry");
      assert.equal(saved?.updatedAt, patched?.updatedAt);
      const nextTicket = await storage.reserveHistoryWrite(original.ownerId, original.id);
      await storage.saveHistorySession({ ...reply, messages: [...reply.messages, { id: "u2", role: "user", displayText: "Next" }] }, { writeTicket: nextTicket });
      saved = await storage.readHistorySessionRaw(original.ownerId, original.id);
      assert.equal(saved?.messages?.length, 3); assert.equal(saved?.title, "Manual title"); assert.equal(saved?.wrongBookEntryId, "entry");
      assert.equal(Object.hasOwn(saved!, "metadata"), false);
    });

    await t.test("linking alone preserves automatic title generation and image writes under the reserved ticket", async () => {
      const original = history("automatic-title"); await storage.saveHistorySession(original);
      const writeTicket = await storage.reserveHistoryWrite(original.ownerId, original.id);
      await storage.patchHistorySessionMetadata(original.ownerId, original.id, { wrongBookEntryId: "entry" });
      await storage.saveWrongBookImages({ ownerId: original.ownerId, images: [{ id: "reply-image", blob: new Blob(["bytes"]) }], writeTicket });
      await storage.saveHistorySession({ ...original, title: "AI generated title", wrongBookEntryId: null }, { writeTicket });
      const saved = await storage.readHistorySessionRaw(original.ownerId, original.id);
      assert.equal(saved?.title, "AI generated title"); assert.equal(saved?.wrongBookEntryId, "entry");
      assert.ok(await storage.getWrongBookImage(original.ownerId, "reply-image"));
    });

    await t.test("deleted or missing histories cannot be recreated by a metadata patch", async () => {
      const original = history("deleted-patch"); await storage.saveHistorySession(original);
      const writeTicket = await storage.reserveHistoryWrite(original.ownerId, original.id);
      await storage.deleteHistorySession(original.ownerId, original.id);
      await assert.rejects(storage.patchHistorySessionMetadata(original.ownerId, original.id, { wrongBookEntryId: "entry" }), { code: "history_deleted" });
      await assert.rejects(storage.saveHistorySession(original, { writeTicket }), { code: "history_deleted" });
      await assert.rejects(storage.patchHistorySessionMetadata(original.ownerId, "never-existed", { title: "Title" }), { code: "history_deleted" });
      assert.equal(await storage.readHistorySessionRaw(original.ownerId, original.id), null);
    });

    await t.test("deletion during notebook selection reports the saved entry but never restores the parent history", async () => {
      const original = history("collect-delete"); await storage.saveHistorySession(original);
      const f = await fixture(original);
      try {
        const pending = f.actions.handleAddHistoryToWrongBook(original); await f.entered.promise;
        await storage.deleteHistorySession(original.ownerId, original.id); f.setHistories([]);
        await act(async () => { f.picker.resolve("saved-entry"); await pending; });
        assert.equal(f.error, notebooksCopy.saveActions.historyLinkFailed); assert.deepEqual(f.histories, []); assert.deepEqual(f.queued, []);
        assert.equal(await storage.readHistorySessionRaw(original.ownerId, original.id), null);
      } finally { f.view.unmount(); }
    });

    await t.test("rename after cloud hydration patches the latest messages rather than the restored snapshot", async () => {
      const original = history("rename-hydrate"); await storage.saveHistorySession(original);
      const restored = deferred<StoredHistorySession>(), entered = deferred<void>();
      const f = await fixture({ ...original, summaryOnly: true }, async () => { entered.resolve(); return restored.promise; });
      try {
        const pending = f.actions.handleRenameHistory(original.id, "Manual title"); await entered.promise;
        const latest = { ...original, notebookId: "latest-book", messages: [...original.messages!, { role: "assistant", displayText: "Latest answer" }] };
        await storage.saveHistorySession(latest);
        await act(async () => { restored.resolve(original); await pending; });
        const saved = await storage.readHistorySessionRaw(original.ownerId, original.id);
        assert.equal(saved?.title, "Manual title"); assert.deepEqual(saved?.messages, latest.messages); assert.equal(saved?.notebookId, "latest-book");
        assert.deepEqual(f.histories[0], saved); assert.equal(f.queued[0].payload.conclusion, "Latest answer");
      } finally { f.view.unmount(); }
    });

    await t.test("account changes and deletion while rename hydrates never save or publish a stale history", async () => {
      for (const leave of ["switch", "switch-reject", "delete"] as const) {
        const original = history(`rename-${leave}`); await storage.saveHistorySession(original);
        const restored = deferred<StoredHistorySession>(), entered = deferred<void>();
        const f = await fixture({ ...original, summaryOnly: true }, async () => { entered.resolve(); return restored.promise; });
        try {
          const pending = f.actions.handleRenameHistory(original.id, "Manual title"); await entered.promise;
          if (leave !== "delete") await f.switchOwner();
          else await storage.deleteHistorySession(original.ownerId, original.id);
          f.events.length = 0;
          const result = pending.then(() => null, error => error as { code?: string });
          await act(async () => {
            if (leave === "switch-reject") restored.reject(new Error("old account restore failed"));
            else restored.resolve(original);
            await result;
          });
          assert.equal((await result)?.code, leave === "delete" ? "history_deleted" : undefined);
          assert.deepEqual(f.events, []); assert.deepEqual(f.queued, []);
          assert.equal((await storage.readHistorySessionRaw(original.ownerId, original.id))?.title, leave === "delete" ? undefined : "Original");
        } finally { f.view.unmount(); }
      }
    });

    for (const leave of ["switch account", "unmount"] as const) {
      await t.test(`${leave} during notebook selection discards old page, error and cloud updates`, async () => {
        const original = history(`collect-${leave}`); await storage.saveHistorySession(original);
        const f = await fixture(original);
        let unmounted = false;
        try {
          const pending = f.actions.handleAddHistoryToWrongBook(original); await f.entered.promise;
          if (leave === "switch account") await f.switchOwner();
          else { f.view.unmount(); unmounted = true; }
          f.events.length = 0;
          await act(async () => { f.picker.resolve("saved-entry"); await pending; });
          assert.deepEqual(f.events, []); assert.deepEqual(f.queued, []);
          assert.equal((await storage.readHistorySessionRaw(original.ownerId, original.id))?.wrongBookEntryId, undefined);
        } finally { if (!unmounted) f.view.unmount(); }
      });
    }
  } finally { await vite.close(); }
});
