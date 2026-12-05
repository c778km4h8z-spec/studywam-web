import test from "node:test";
import assert from "node:assert/strict";
import React, { act, useState } from "react";
import { mount } from "./support-dom.ts";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import type useHistoryActions from "../src/history/useHistoryActions.ts";
import type { HistoryActionsDeps } from "../src/history/useHistoryActions.ts";
import type useSolveSession from "../src/solve/useSolveSession.ts";
import type { SolveSessionDeps } from "../src/solve/useSolveSession.ts";
import type { StoredHistorySession } from "../src/history/runtimeTypes.ts";
import type { RestoredHistoryMessage } from "../src/history/historyRestoration.ts";
import { historyCopy } from "../src/copy/history.ts";
import { cloudCopy } from "../src/copy/cloud.ts";

const noop = () => {};
const image = { dataUrl: "data:image/png;base64,AQID", base64: "AQID", mediaType: "image/png" };
const loadedSolve = await loadRuntimeHook<typeof useSolveSession>("src/solve/useSolveSession.ts", {});
test.after(() => loadedSolve.close());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function session(id: string): StoredHistorySession {
  return {
    id, historyType: "solve", subject: "math", title: id, problem: `Question ${id}`,
    createdAt: "2026-10-07T12:00:00.000Z", hadImage: true,
    messages: [{ id: `${id}-question`, role: "user", displayText: `Question ${id}`, imageIds: ["image-1"] }],
  };
}

function restored(session: StoredHistorySession): RestoredHistoryMessage[] {
  return [
    { id: `${session.id}-question`, role: "user", displayText: String(session.problem),
      apiContent: String(session.problem), imageObjects: [image], imageDataUrls: [image.dataUrl] },
    { id: `${session.id}-answer`, role: "assistant", displayText: `Answer ${session.id}`,
      apiContent: `Answer ${session.id}`, imageObjects: [], imageDataUrls: [] },
  ];
}

async function fixture(options: { failRecoveryRedaction?: boolean; historySessions?: StoredHistorySession[]; hydrate?: (id: string) => Promise<StoredHistorySession | null> } = {}) {
  let errorState = "";
  const reads = new Map<string, ReturnType<typeof deferred<RestoredHistoryMessage[]>>>();
  const applying = new Map<string, ReturnType<typeof deferred<void>>>();
  const readIds: string[] = [];
  const events: string[] = [];
  const historyEffects: string[] = [];
  const loadedHistory = await loadRuntimeHook<typeof useHistoryActions>("src/history/useHistoryActions.ts", {
    "src/history/historyImages.ts": {
      restoreHistoryMessages: (record: StoredHistorySession) => {
        readIds.push(record.id);
        return reads.get(record.id)?.promise || Promise.resolve(restored(record));
      },
      persistedImageStateFromSession: () => ({ persistedMessageImageIds: { 0: ["image-1"] } }),
    },
    "src/localStudyStorage.ts": {
      deleteHistorySession: async (ownerId: string, id: string) => { historyEffects.push(`delete:${ownerId}:${id}`); return true; },
      clearHistorySessions: async (ownerId: string) => { historyEffects.push(`clear:${ownerId}`); return []; },
    },
    "src/ai/replyRecoveryStorage.ts": {
      redactTeammateRecoveriesForSessions: async (ownerId: string, ids?: readonly string[]) => {
        historyEffects.push(`redact:${ownerId}:${ids?.join(",") || "all"}`);
        if (options.failRecoveryRedaction) throw new Error("temporary recovery cleanup failed");
      },
    },
  });
  let owner = "history-fixture-owner";
  let solve!: ReturnType<typeof useSolveSession>;
  let actions!: ReturnType<typeof useHistoryActions>;
  let state = { problemText: "", continuingId: "" };
  function Probe() {
    const [problemText, setProblemText] = useState("Current draft");
    const [continuingHistoryId, setContinuingHistoryId] = useState("");
    const solveDeps: SolveSessionDeps = {
      accessToken: "fixture-token", user: { id: owner }, refreshSession: async () => null,
      clearSession: noop, allFreeMode: true, isAdmin: false, applyUsageResult: noop,
      setSubscriptionNotice: noop, maxImagesThisTurn: 4, subject: "math",
      defaultSolveSubject: "math", defaultSubject: "math", handleSubjectChange: noop,
      handleTabChange: noop, tab: "solve", problemText, setProblemText, setChatInput: noop,
      setClassificationEditorEntryId: noop, setStopConfirmAction: noop,
      historyOwnerId: owner, historySessions: [], canPersistHistory: () => true,
      persistHistorySnapshot: async () => true, makeSessionId: () => "new-fixture-session",
      restoreHistoryMessages: async (record: StoredHistorySession) => restored(record),
      persistedImageStateFromSession: () => ({ persistedMessageImageIds: {} }),
      // Only the local resume/reset methods run; no queue request is created.
      questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [],
        setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop } as unknown as SolveSessionDeps["questionQueue"],
    };
    solve = loadedSolve.hook(solveDeps);
    const historyDeps: HistoryActionsDeps = {
      entries: [], flashcards: [], historyOwnerId: owner, historySessions: options.historySessions || [],
      setHistorySessions: noop, historyPruneAcknowledged: true,
      scheduleHistoryDeletionTombstones: noop, refreshLocalStudyData: async () => { historyEffects.push("refresh"); return []; },
      setLocalStorageError: (next: string | ((current: string) => string)) => {
        errorState = typeof next === "function" ? next(errorState) : next;
        historyEffects.push(`error:${errorState}`);
      }, continuingHistoryId, setContinuingHistoryId,
      addingHistoryId: null, setAddingHistoryId: noop, handleTabChange: noop,
      handleSubjectChange: noop, addEntry: async () => "fixture-entry",
      solve: {
        renameActiveSession: noop,
        resumeHistorySession: async (...args: Parameters<typeof solve.resumeHistorySession>) => {
          const record = args[0] as StoredHistorySession;
          events.push(`applying:${record.id}`);
          await applying.get(record.id)?.promise;
          await solve.resumeHistorySession(...args);
          events.push(`applied:${record.id}`);
        },
      },
      explain: { resume: async () => {}, renameActiveSession: noop },
      chatThread: { resume: async () => {} }, cloudRuntime: { schedule: () => { historyEffects.push("schedule"); }, restoreConversation: options.hydrate as never },
    };
    actions = loadedHistory.hook(historyDeps);
    state = { problemText, continuingId: continuingHistoryId };
    return React.createElement("output", null, problemText);
  }
  const view = await mount(() => React.createElement(Probe));
  return {
    reads, applying, readIds, events, historyEffects,
    get error() { return errorState; },
    get actions() { return actions; }, get solve() { return solve; }, get state() { return state; },
    newProblem: () => actions.replaceHistoryContinuation(async () => {
      events.push("new-problem");
      assert.equal(await solve.resetSolve(), true);
    }),
    switchOwner: async () => { owner = "another-fixture-owner"; await view.rerender(); },
    close: async () => { view.unmount(); await loadedHistory.close(); },
  };
}

test("New problem invalidates delayed history images without repopulating the cleared solve session", async () => {
  const f = await fixture();
  const current = session("current");
  const old = session("old-image-record");
  const images = deferred<RestoredHistoryMessage[]>();
  f.reads.set(old.id, images);
  try {
    await act(async () => { await f.solve.resumeHistorySession(current, restored(current), {}); });
    let continuing!: Promise<void>;
    await act(async () => { continuing = f.actions.continueHistorySession(old); });
    assert.equal(f.state.continuingId, old.id);
    await act(async () => { await f.newProblem(); });
    assert.equal(f.solve.getActiveSessionId(), "");
    assert.equal(f.state.problemText, "");
    await act(async () => { images.resolve(restored(old)); await continuing; });
    assert.equal(f.solve.getActiveSessionId(), "");
    assert.equal(f.solve.conversation.length, 0);
    assert.equal(f.state.problemText, "");
    assert.equal(f.state.continuingId, "");
    assert.deepEqual(f.events, ["new-problem"]);
  } finally { await f.close(); }
});

test("two history clicks before a state render acquire only one restore, then unlock after completion", async () => {
  const f = await fixture();
  const first = session("first"), second = session("second");
  const images = deferred<RestoredHistoryMessage[]>();
  f.reads.set(first.id, images);
  try {
    let firstTask!: Promise<void>, secondTask!: Promise<void>;
    await act(async () => {
      const sameRenderActions = f.actions;
      firstTask = sameRenderActions.continueHistorySession(first);
      secondTask = sameRenderActions.continueHistorySession(second);
      await secondTask;
    });
    assert.deepEqual(f.readIds, [first.id]);
    assert.equal(f.state.continuingId, first.id);
    await act(async () => { images.resolve(restored(first)); await firstTask; });
    assert.equal(f.solve.getActiveSessionId(), first.id);
    assert.equal(f.state.continuingId, "");
    await act(async () => { await f.actions.continueHistorySession(second); });
    assert.equal(f.solve.getActiveSessionId(), second.id);
    assert.deepEqual(f.readIds, [first.id, second.id]);
  } finally { await f.close(); }
});

test("an invalidated restore cannot clear the busy ID or lock of a later history request", async () => {
  const f = await fixture();
  const old = session("old"), fresh = session("fresh"), blocked = session("blocked");
  const oldImages = deferred<RestoredHistoryMessage[]>(), freshImages = deferred<RestoredHistoryMessage[]>();
  f.reads.set(old.id, oldImages); f.reads.set(fresh.id, freshImages);
  try {
    let oldTask!: Promise<void>, freshTask!: Promise<void>;
    await act(async () => { oldTask = f.actions.continueHistorySession(old); });
    await act(async () => { await f.newProblem(); });
    await act(async () => { freshTask = f.actions.continueHistorySession(fresh); });
    await act(async () => { oldImages.resolve(restored(old)); await oldTask; });
    assert.equal(f.state.continuingId, fresh.id);
    await act(async () => { await f.actions.continueHistorySession(blocked); });
    assert.deepEqual(f.readIds, [old.id, fresh.id]);
    await act(async () => { freshImages.resolve(restored(fresh)); await freshTask; });
    assert.equal(f.solve.getActiveSessionId(), fresh.id);
    assert.equal(f.state.continuingId, "");
    assert.deepEqual(f.events, ["new-problem", `applying:${fresh.id}`, `applied:${fresh.id}`]);
  } finally { await f.close(); }
});

test("New problem waits for an applying resume and blocks history clicks throughout replacement", async () => {
  const f = await fixture();
  const old = session("applying"), blocked = session("blocked");
  const application = deferred<void>();
  f.applying.set(old.id, application);
  try {
    let continuing!: Promise<void>, replacing!: Promise<void>;
    await act(async () => { continuing = f.actions.continueHistorySession(old); });
    assert.deepEqual(f.events, [`applying:${old.id}`]);
    await act(async () => { replacing = f.newProblem(); });
    assert.equal(f.state.continuingId, "");
    assert.deepEqual(f.events, [`applying:${old.id}`], "reset must wait for the earlier resume");
    await act(async () => { await f.actions.continueHistorySession(blocked); });
    assert.deepEqual(f.readIds, [old.id]);
    await act(async () => { application.resolve(); await Promise.all([continuing, replacing]); });
    assert.deepEqual(f.events, [`applying:${old.id}`, `applied:${old.id}`, "new-problem"]);
    assert.equal(f.solve.getActiveSessionId(), "");
    assert.equal(f.solve.conversation.length, 0);
    assert.equal(f.state.problemText, "");
    await act(async () => { await f.actions.continueHistorySession(blocked); });
    assert.equal(f.solve.getActiveSessionId(), blocked.id, "replacement must release the lock");
  } finally { await f.close(); }
});

test("ordinary history continuation restores the original identity, messages and images", async () => {
  const f = await fixture();
  const record = session("ordinary");
  try {
    await act(async () => { await f.actions.continueHistorySession(record); });
    assert.equal(f.solve.getActiveSessionId(), record.id);
    assert.equal(f.state.problemText, record.problem);
    assert.deepEqual(f.solve.conversation.map(message => message.id), [`${record.id}-question`, `${record.id}-answer`]);
    assert.deepEqual(f.solve.problemImages, [image]);
    assert.equal(f.state.continuingId, "");
  } finally { await f.close(); }
});

test("History single-delete and clear paths redact teammate recovery data after deleting the parent", async () => {
  const f = await fixture();
  const originalConfirm = window.confirm;
  window.confirm = () => true;
  try {
    await act(async () => { await f.actions.handleDeleteHistory("classroom-history-delete"); });
    await act(async () => { await f.actions.handleClearHistory(); });
    assert.deepEqual(f.historyEffects, [
      "delete:history-fixture-owner:classroom-history-delete",
      "redact:history-fixture-owner:classroom-history-delete",
      "schedule",
      "refresh",
      "clear:history-fixture-owner",
      "redact:history-fixture-owner:all",
      "refresh",
    ]);
  } finally {
    window.confirm = originalConfirm;
    await f.close();
  }
});

test("History deletion still syncs and refreshes when temporary cleanup fails, then reports it", async () => {
  const record = session("history-cleanup-warning");
  const f = await fixture({ failRecoveryRedaction: true, historySessions: [record] });
  const descriptor = Object.getOwnPropertyDescriptor(window, "confirm");
  Object.defineProperty(window, "confirm", { configurable: true, value: () => true });
  try {
    await act(async () => { await f.actions.handleDeleteHistory(record.id); });
    assert.deepEqual(f.historyEffects.slice(0, 5), [
      `delete:history-fixture-owner:${record.id}`,
      `redact:history-fixture-owner:${record.id}`,
      "schedule",
      "refresh",
      `error:${historyCopy.recoveryCleanupFailedAfterDelete}`,
    ]);
    f.historyEffects.length = 0;
    await act(async () => { await f.actions.handleClearHistory(); });
    assert.deepEqual(f.historyEffects.slice(0, 5), [
      "clear:history-fixture-owner",
      "redact:history-fixture-owner:all",
      "schedule",
      "refresh",
      `error:${historyCopy.recoveryCleanupFailedAfterClear}`,
    ]);
  } finally {
    if (descriptor) Object.defineProperty(window, "confirm", descriptor);
    else Reflect.deleteProperty(window, "confirm");
    await f.close();
  }
});

test("an owner change invalidates a pending image restore before it reaches the solve session", async () => {
  const f = await fixture();
  const old = session("old-owner-record");
  const images = deferred<RestoredHistoryMessage[]>();
  f.reads.set(old.id, images);
  try {
    let continuing!: Promise<void>;
    await act(async () => { continuing = f.actions.continueHistorySession(old); });
    await f.switchOwner();
    await act(async () => { images.resolve(restored(old)); await continuing; });
    assert.equal(f.solve.getActiveSessionId(), "");
    assert.equal(f.solve.conversation.length, 0);
    assert.deepEqual(f.events, []);
  } finally { await f.close(); }
});


test("opening an old cloud-only history awaits hydration before resuming the full transcript", async () => {
  const full = session("cloud-only");
  const summary = { ...full, summaryOnly: true, cloudBody: true, messages: [] };
  const download = deferred<StoredHistorySession>();
  const requested: string[] = [];
  const f = await fixture({ historySessions: [summary], hydrate: id => { requested.push(id); return download.promise; } });
  try {
    let opening!: Promise<void>;
    await act(async () => { opening = f.actions.continueHistorySession(summary); });
    assert.deepEqual(requested, ["cloud-only"]);
    assert.equal(f.state.continuingId, "cloud-only");
    assert.deepEqual(f.readIds, [], "no empty summary is resumed while downloading");
    await act(async () => { download.resolve(full); await opening; });
    assert.deepEqual(f.readIds, ["cloud-only"]);
    assert.equal(f.state.problemText, full.problem);
    assert.deepEqual(f.events, ["applying:cloud-only", "applied:cloud-only"]);
  } finally { await f.close(); }
});

const cloudSummary = (id: string) => ({ ...session(id), summaryOnly: true, cloudBody: true, messages: [] });
async function withOnline(online: boolean, run: () => Promise<void>) {
  const nav = globalThis.navigator;
  const descriptor = Object.getOwnPropertyDescriptor(nav, "onLine");
  Object.defineProperty(nav, "onLine", { value: online, configurable: true });
  const warn = console.warn;
  console.warn = () => {};
  try { await run(); } finally {
    console.warn = warn;
    if (descriptor) Object.defineProperty(nav, "onLine", descriptor); else delete (nav as unknown as Record<string, unknown>).onLine;
  }
}

test("open failure: offline keeps the download-and-retry sentence", async () => {
  const f = await fixture({ historySessions: [cloudSummary("off")], hydrate: async () => { throw new Error("Failed to fetch"); } });
  try {
    await withOnline(false, async () => { await act(async () => { await f.actions.continueHistorySession(cloudSummary("off")); }); });
    assert.equal(f.error, historyCopy.cloudLoadFailed);
  } finally { await f.close(); }
});

test("open failure: no restore wired and online reports a retryable failure, not the offline sentence", async () => {
  const f = await fixture({ historySessions: [cloudSummary("unwired")] });
  try {
    await withOnline(true, async () => { await act(async () => { await f.actions.continueHistorySession(cloudSummary("unwired")); }); });
    assert.equal(f.error, historyCopy.cloudFetchFailed);
  } finally { await f.close(); }
});

test("open failure: the cloud has no full conversation says it only has a summary", async () => {
  const f = await fixture({ historySessions: [cloudSummary("gone")], hydrate: async () => { throw new Error(cloudCopy.cloudMissing); } });
  try {
    await withOnline(true, async () => { await act(async () => { await f.actions.continueHistorySession(cloudSummary("gone")); }); });
    assert.equal(f.error, historyCopy.cloudSummaryOnly);
  } finally { await f.close(); }
});

test("open failure: online but nothing came back warns a reason code without conversation text and says to retry", async () => {
  const warnings: unknown[][] = [];
  const f = await fixture({ historySessions: [cloudSummary("empty")], hydrate: async () => null });
  try {
    await withOnline(true, async () => {
      console.warn = (...args: unknown[]) => { warnings.push(args); };
      await act(async () => { await f.actions.continueHistorySession(cloudSummary("empty")); });
    });
    assert.equal(f.error, historyCopy.cloudFetchFailed);
    assert.ok(warnings.some(args => args.includes("restore_empty")));
    assert.ok(!JSON.stringify(warnings).includes("Question empty"));
  } finally { await f.close(); }
});

test("a leftover open-failure message is cleared by opening another conversation", async () => {
  const ok = session("fine");
  const f = await fixture({ historySessions: [cloudSummary("bad"), ok], hydrate: async () => null });
  try {
    await withOnline(true, async () => {
      await act(async () => { await f.actions.continueHistorySession(cloudSummary("bad")); });
      assert.equal(f.error, historyCopy.cloudFetchFailed);
      await act(async () => { await f.actions.continueHistorySession(ok); });
      assert.equal(f.error, "");
    });
  } finally { await f.close(); }
});

test("new conversation and start review clear only the open-failure error", async () => {
  const f = await fixture({ historySessions: [cloudSummary("bad")], hydrate: async () => null });
  try {
    await withOnline(true, async () => {
      await act(async () => { await f.actions.continueHistorySession(cloudSummary("bad")); });
      assert.equal(f.error, historyCopy.cloudFetchFailed);
      await act(async () => { await f.newProblem(); });
      assert.equal(f.error, "");
      await act(async () => { await f.actions.continueHistorySession(cloudSummary("bad")); });
      assert.equal(f.error, historyCopy.cloudFetchFailed);
      await act(async () => { f.actions.clearHistoryOpenError(); });
      assert.equal(f.error, "");
    });
  } finally { await f.close(); }
});
