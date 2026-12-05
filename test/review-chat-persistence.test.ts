import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import "./support-durable-study.ts";

Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });
const vite = await createServer({ cacheDir: "node_modules/.vite-review-chat-persistence", server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: useSolveSession } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts");
const { default: useReviewChat } = await vite.ssrLoadModule("/src/reviewChat/useReviewChat.ts");
const { default: ReviewChatBar } = await vite.ssrLoadModule("/src/reviewChat/ReviewChatBar.tsx");
test.after(() => vite.close());
const noop = () => {};
const item = (id: string, reviewCount = 0) => ({ kind: "card", id, reviewCount, status: "active", dueAt: "2026-10-28", title: id, subtitle: "", reviewAction: "card-recall", locked: false, createdAt: "2026-10-01" });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

async function harness() {
  window.localStorage.removeItem("studywam-review-chat-v1:persistence-owner");
  const state = { outcome: "true" as "true" | "false" | "throw" | "undefined", canPersist: true, wait: null as ReturnType<typeof deferred<boolean>> | null, items: [item("a"), item("b")], grades: [] as string[], writes: [] as any[] };
  let serial = 0;
  const deps: any = {
    accessToken: "offline", user: { id: "persistence-owner" }, refreshSession: async () => ({ access_token: "offline" }), clearSession: noop,
    allFreeMode: true, isAdmin: false, applyUsageResult: noop, setSubscriptionNotice: noop, maxImagesThisTurn: 4,
    subject: "math", defaultSolveSubject: "math", defaultSubject: "math", handleSubjectChange: noop, handleTabChange: noop, tab: "solve",
    problemText: "", setProblemText: noop, setChatInput: noop, setClassificationEditorEntryId: noop, setStopConfirmAction: noop,
    historyOwnerId: "persistence-owner", historySessions: [], canPersistHistory: () => state.canPersist,
    persistHistorySnapshot: async (payload: any) => {
      state.writes.push(payload);
      if (state.wait) return state.wait.promise;
      if (state.outcome === "throw") throw new Error("disk");
      return state.outcome === "undefined" ? undefined : state.outcome === "true";
    },
    makeSessionId: () => `persistence-${++serial}`,
    questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
  };
  let solve: any, review: any;
  function Probe() {
    const dueItems = React.useMemo(() => state.items.filter(current => current.reviewCount === 0), [state.items]);
    solve = useSolveSession(deps);
    review = useReviewChat({
      ownerId: deps.historyOwnerId, ready: true, entries: [], flashcards: state.items.map(current => ({ id: current.id, front: current.id, back: "back" })), historySessions: [],
      items: state.items, dueItems,
      updateCardReview: (id: string) => { state.grades.push(id); state.items = state.items.map(current => current.id === id ? { ...current, reviewCount: current.reviewCount + 1 } : current); return true; },
      updateWrongReview: () => true, canReviewCards: true, canReviewWrongBook: true, solve,
    });
    return review.view.error ? React.createElement(ReviewChatBar, { position: review.view.position, total: review.view.total, error: review.view.error, onRetry: () => { void review.retry(); } }) : null;
  }
  const view = await mount(() => React.createElement(Probe));
  return { state, deps, view, get solve() { return solve; }, get review() { return review; } };
}

for (const outcome of ["false", "throw", "undefined"] as const) {
  test(`real applyPageMessages rejects ${outcome} and safely persists the already visible message on retry`, async () => {
    const app = await harness();
    try {
      app.state.outcome = outcome;
      let ok: boolean;
      await act(async () => { ok = await app.solve.applyPageMessages(() => [{ id: "fixed", role: "assistant", displayText: "Review" }], { createSession: { title: "Review" } }); });
      assert.equal(ok!, false);
      assert.equal(app.solve.conversation[0].id, "fixed");
      app.state.outcome = "true";
      await act(async () => { ok = await app.solve.applyPageMessages((messages: any[]) => messages); });
      assert.equal(ok!, true);
      assert.equal(app.state.writes.at(-1).messages.length, 1);
    } finally { app.view.unmount(); }
  });
}

test("real applyPageMessages requires an actual permitted history write", async () => {
  const app = await harness();
  try {
    app.state.canPersist = false;
    let result: boolean;
    await act(async () => { result = await app.solve.applyPageMessages(() => [{ id: "m", role: "assistant" }], { createSession: { title: "Review" } }); });
    assert.equal(result!, false); assert.equal(app.state.writes.length, 0);
  } finally { app.view.unmount(); }
});

for (const change of ["owner", "conversation", "unmount"] as const) {
  test(`real applyPageMessages rejects a successful disk save after ${change} changes`, async () => {
    const app = await harness(); let unmounted = false;
    try {
      app.state.wait = deferred<boolean>();
      let pending!: Promise<boolean>;
      await act(async () => { pending = app.solve.applyPageMessages(() => [{ id: "m", role: "assistant" }], { createSession: { title: "Review" } }); });
      if (change === "owner") { app.deps.historyOwnerId = "other-owner"; app.deps.user = { id: "other-owner" }; await app.view.rerender(); }
      if (change === "conversation") await act(async () => { await app.solve.resumeHistorySession({ id: "other", createdAt: "2026-10-28", problem: "other", title: "Other", subject: "math" }, [], {}); });
      if (change === "unmount") { app.view.unmount(); unmounted = true; }
      assert.equal(app.state.writes[0].isCurrent(), false);
      let result: boolean;
      await act(async () => { app.state.wait!.resolve(true); result = await pending; });
      assert.equal(result!, false);
    } finally { if (!unmounted) app.view.unmount(); }
  });
}

test("real review hook recovers start, next item, pause and final summary saves with one grade per item", async () => {
  const app = await harness();
  try {
    app.state.outcome = "false";
    await act(async () => { assert.equal(await app.review.start(), false); });
    const first = app.solve.conversation[0].id;
    assert.ok(app.view.find('[role="status"][aria-live="polite"]'));
    app.state.outcome = "true"; await act(async () => { assert.equal(await app.review.retry(), true); });
    assert.equal(app.solve.conversation.length, 1);
    app.state.outcome = "false"; await act(async () => { assert.equal(await app.review.grade(first, 5), true); });
    assert.ok(app.view.find('[role="status"][aria-live="polite"]'), "error remains visible after old item is rated");
    const next = app.solve.conversation.at(-1).id;
    app.state.outcome = "true"; await act(async () => { assert.equal(await app.review.retry(), true); });
    assert.equal(app.solve.conversation.length, 2);
    app.state.outcome = "false"; await act(async () => { assert.equal(await app.review.stop({ learnerLine: "pause" }), false); });
    const count = app.solve.conversation.length;
    app.state.outcome = "true"; await act(async () => { assert.equal(await app.review.retry(), true); });
    assert.equal(app.solve.conversation.length, count);
    await act(async () => { await app.review.start(); });
    assert.equal(app.review.isCurrent(next), false);
    app.state.outcome = "false"; await act(async () => { await app.review.grade(app.solve.conversation.at(-1).id, 0); });
    assert.ok(app.view.find('[role="status"][aria-live="polite"]'), "final summary has a visible retry outside current rating buttons");
    const finalCount = app.solve.conversation.length;
    app.state.outcome = "true"; await act(async () => { assert.equal(await app.review.retry(), true); });
    assert.equal(app.solve.conversation.length, finalCount);
    assert.deepEqual(app.state.grades, ["a", "b"]);
    assert.equal(app.solve.conversation.at(-1).review.kind, "summary");
    assert.equal(app.review.view.error, "");
  } finally { app.view.unmount(); }
});

test("real review hook reconciles study-data effects and invalidates the old message", async () => {
  const app = await harness();
  try {
    await act(async () => { await app.review.start(); });
    const original = app.solve.conversation[0].id;
    app.state.items = [item("a", 1), item("b")]; await app.view.rerender();
    assert.equal(app.review.isCurrent(original), false);
    assert.equal(app.review.view.paused, true);
    await act(async () => { assert.equal(await app.review.grade(original, 5), false); });
    assert.deepEqual(app.state.grades, []);
  } finally { app.view.unmount(); }
});

test("deleting the sole remaining item shows recovery without an impossible progress count", async () => {
  const app = await harness();
  try {
    app.state.items = [item("a")]; await app.view.rerender();
    await act(async () => { await app.review.start(); });
    app.state.items = []; await app.view.rerender();
    assert.ok(app.view.find('[role="status"][aria-live="polite"]'));
    assert.doesNotMatch(app.view.html(), /1\/0|0\/0/);
    assert.equal(app.review.isCurrent(app.solve.conversation[0].id), false);
    assert.deepEqual(app.state.grades, []);
  } finally { app.view.unmount(); }
});


test("study data published while a page save is busy reconciles as soon as that save settles", async () => {
  const app = await harness();
  try {
    app.state.wait = deferred<boolean>();
    let starting!: Promise<boolean>;
    await act(async () => { starting = app.review.start(); });
    const original = app.solve.conversation[0].id;
    assert.equal(app.review.view.busy, true);
    app.state.items = [item("b")]; await app.view.rerender();
    assert.equal(app.review.view.busy, true, "the study-data effect runs while the operation remains in flight");
    await act(async () => { app.state.wait!.resolve(true); assert.equal(await starting, true); });
    assert.equal(app.review.view.busy, false);
    assert.equal(app.review.isCurrent(original), false, "settling the operation immediately reconciles the skipped data update");
    assert.equal(app.review.view.paused, true);
    assert.deepEqual(app.state.grades, []);
    assert.equal(app.review.view.currentMessageId, "");
  } finally { app.view.unmount(); }
});
