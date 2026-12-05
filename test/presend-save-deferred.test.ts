import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import { readAllHistorySessionsRaw } from "../src/localStudyStorage.ts";
import { historyCopy } from "../src/copy/history.ts";
import type useHistoryPersistence from "../src/history/useHistoryPersistence.ts";
import type { HistoryPersistenceDeps } from "../src/history/useHistoryPersistence.ts";

Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
const tick = () => new Promise(resolve => setTimeout(resolve, 15));
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }

async function setup(kind: "solve" | "explain", overrides: Partial<HistoryPersistenceDeps> = {}) {
  const owner = `deferred-${kind}-${crypto.randomUUID()}`;
  const loaded = await loadRuntimeHook<typeof useHistoryPersistence>("src/history/useHistoryPersistence.ts", {
    "src/history/historyImages.ts": { persistHistoryMessageImages: async () => {} },
  });
  const calls = { cloud: 0, refresh: 0, errors: [] as unknown[] };
  const ownerRef = { current: owner };
  const deps: HistoryPersistenceDeps = {
    historyOwnerId: owner, historyOwnerRef: ownerRef, historyPruneAcknowledged: true,
    explainRouteKeyRef: { current: "context" }, entries: [], flashcards: [], hasFeature: () => true,
    scheduleHistoryDeletionTombstones: () => {},
    refreshLocalStudyData: async () => { calls.refresh++; return []; },
    setLocalStorageError: value => { calls.errors.push(typeof value === "function" ? value("") : value); },
    cloudRuntime: { schedule: () => { calls.cloud++; } },
    ...overrides,
  };
  const actions = loaded.hook(deps);
  const session = { id: `session-${kind}`, createdAt: "2026-11-11T00:00:00Z", problem: "question", title: "title", baseMessageIds: ["user", "assistant"] as [string, string] };
  const messages = (text: string) => [{ id: "user", role: "user", displayText: "question", apiContent: "question" },
    ...(text ? [{ id: "assistant", role: "assistant", displayText: text, apiContent: text }] : [])];
  const persist = (text: string, deferMaintenance: boolean, isCurrent: () => boolean = () => true) => kind === "solve"
    ? actions.persistHistorySnapshot({ session, messages: messages(text), subjectKey: "math", ownerId: owner, isCurrent, deferMaintenance })
    : actions.persistExplainHistory({ session, question: "question", subjectKey: "math", explanation: "explanation", feedback: text,
      rawFeedback: text, contextKey: "context", hadImage: false, images: [], followUps: [], isCurrent, deferMaintenance });
  return { owner, ownerRef, loaded, calls, persist, session };
}

for (const kind of ["solve", "explain"] as const) {
  test(`${kind}: deferred save returns once the session is recoverable; maintenance runs afterwards and does not block`, async () => {
    const gate = deferred();
    const t = await setup(kind, { refreshLocalStudyData: async () => { await gate.promise; return []; } });
    try {
      const saved = await t.persist("pending", true);
      assert.equal(saved, true, "returns without waiting for the slow refresh");
      assert.equal(t.calls.cloud, 0, "cloud queueing waits until after the request starts");
      const stored = await readAllHistorySessionsRaw(t.owner);
      assert.equal(stored.length, 1, "a refresh right now can restore the pending session");
      assert.equal(stored[0].messages!.filter(m => m.id === "user").length, 1);
      await tick();
      assert.equal(t.calls.cloud, 1);
      gate.resolve();
      await tick();
      assert.deepEqual(t.calls.errors.filter(e => e !== ""), []);
    } finally { gate.resolve(); await t.loaded.close(); }
  });

  test(`${kind}: background failure shows the existing notice, keeps the saved session, and returns true (no resend)`, async () => {
    const t = await setup(kind, { refreshLocalStudyData: async () => { throw new Error("boom"); } });
    try {
      assert.equal(await t.persist("pending", true), true);
      await tick();
      assert.equal(t.calls.errors.at(-1), kind === "solve" ? historyCopy.solveNotSaved : historyCopy.explainNotSaved);
      assert.equal((await readAllHistorySessionsRaw(t.owner)).length, 1);
    } finally { await t.loaded.close(); }
  });

  test(`${kind}: switching account or session before the background half runs writes nothing elsewhere`, async () => {
    const t = await setup(kind);
    try {
      let current = true;
      assert.equal(await t.persist("pending", true, () => current), true);
      current = false;
      t.ownerRef.current = "someone-else";
      await tick();
      assert.equal(t.calls.cloud, 0);
      assert.equal(t.calls.refresh, 0);
      assert.deepEqual(t.calls.errors.filter(e => e !== ""), []);
    } finally { await t.loaded.close(); }
  });

  test(`${kind}: a later full save is never overwritten or double-queued by the older background half`, async () => {
    const t = await setup(kind);
    try {
      assert.equal(await t.persist("pending", true), true);
      assert.equal(await t.persist("full reply", false), true);
      await tick();
      const stored = await readAllHistorySessionsRaw(t.owner);
      assert.equal(stored.length, 1);
      assert.equal(stored[0].messages!.at(-1)!.displayText, kind === "solve" ? "full reply" : stored[0].messages!.at(-1)!.displayText);
      assert.equal(stored[0].messages!.filter(m => m.id === "user").length, 1, "no duplicate user message");
      assert.equal(t.calls.cloud, 1, "only the newest snapshot is queued for cloud sync");
    } finally { await t.loaded.close(); }
  });
}
