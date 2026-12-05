import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import { readAllHistorySessionsRaw } from "../src/localStudyStorage.ts";
import type useHistoryPersistence from "../src/history/useHistoryPersistence.ts";
import type { HistoryPersistenceDeps } from "../src/history/useHistoryPersistence.ts";

Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }

for (const kind of ["chat", "solve", "explain"] as const) {
  test(`${kind}: image I/O late partial cannot overwrite full or schedule an old cloud snapshot`, async () => {
    const oldGate = deferred(); const newGate = deferred();
    const oldEntered = deferred(); const newEntered = deferred();
    let imageCall = 0; let cloudCount = 0;
    const owner = `ordered-${kind}`;
    const loaded = await loadRuntimeHook<typeof useHistoryPersistence>("src/history/useHistoryPersistence.ts", {
      "src/history/historyImages.ts": { persistHistoryMessageImages: async () => {
        if (++imageCall === 1) { oldEntered.resolve(); await oldGate.promise; }
        else { newEntered.resolve(); await newGate.promise; }
      } },
    });
    try {
      const deps: HistoryPersistenceDeps = {
        historyOwnerId: owner, historyOwnerRef: { current: owner }, historyPruneAcknowledged: false,
        explainRouteKeyRef: { current: "context" }, entries: [], flashcards: [], hasFeature: () => true,
        scheduleHistoryDeletionTombstones: () => {}, refreshLocalStudyData: async () => [],
        setLocalStorageError: value => { if (typeof value !== "function") throw new Error("Supersession is not a disk error"); },
        cloudRuntime: { schedule: () => { cloudCount++; } },
      };
      const actions = loaded.hook(deps);
      const session = { id: `session-${kind}`, createdAt: "2026-10-13T00:00:00Z", problem: "question", title: "title", baseMessageIds: ["user", "assistant"] as [string, string] };
      const persist = (text: string, incomplete: boolean) => {
        const messages = [{ id: "user", role: "user", displayText: "question", apiContent: "question" },
          { id: "assistant", role: "assistant", displayText: text, apiContent: text, ...(incomplete ? { generationStatus: "incomplete" as const } : {}) }];
        if (kind === "chat") return actions.persistChatHistory(session, messages, () => true);
        if (kind === "solve") return actions.persistHistorySnapshot({ session, messages, subjectKey: "math", ownerId: owner, isCurrent: () => true });
        return actions.persistExplainHistory({ session, question: "question", subjectKey: "math", explanation: "explanation", feedback: text, rawFeedback: text,
          contextKey: "context", hadImage: false, images: [], followUps: [], ...(incomplete ? { generationStatus: "incomplete" as const } : {}) });
      };
      const old = persist("partial", true);
      await oldEntered.promise;
      const full = persist("full", false);
      await newEntered.promise;
      newGate.resolve();
      assert.equal(await full, true);
      oldGate.resolve();
      assert.equal(await old, false);
      const stored = (await readAllHistorySessionsRaw(owner))[0];
      assert.equal(stored.messages!.at(-1)!.displayText, "full");
      assert.equal(stored.messages!.at(-1)!.generationStatus, undefined);
      assert.equal(cloudCount, 1);
    } finally { oldGate.resolve(); newGate.resolve(); await loaded.close(); }
  });
}
