import test from "node:test";
import assert from "node:assert/strict";
import { createReviewChatSession, type ReviewChatCheckpoint, type ReviewChatDeps } from "../src/reviewChat/reviewChatSession.ts";
import type { ReviewItemView } from "../src/review/reviewQueue.ts";

const item = (id: string, reviewCount = 0): ReviewItemView => ({ kind: "card", id, reviewCount, status: "active", dueAt: "2026-10-28", title: id, subtitle: "", reviewAction: "card-recall", locked: false, createdAt: "2026-10-01" });
function harness(ids = ["a", "b"]) {
  const state = { owner: "owner", destination: "review", items: ids.map(id => item(id)), messages: [] as any[], grades: [] as string[], mode: "ok" as "ok" | "busy" | "false" | "throw", saved: null as ReviewChatCheckpoint | null, onGrade: () => {} };
  let serial = 0;
  const deps: ReviewChatDeps = {
    ownerId: () => state.owner, sessionId: () => state.destination,
    items: () => ({ available: state.items, due: state.items.filter(current => current.reviewCount === 0) }),
    content: current => ({ kind: "card", front: current.id, back: "back" }), canExecute: () => true,
    persistGrade: current => {
      state.grades.push(current.id);
      state.items = state.items.map(candidate => candidate.id === current.id ? { ...candidate, reviewCount: (candidate.reviewCount || 0) + 1 } : candidate);
      state.onGrade(); return true;
    },
    apply: async update => {
      if (state.mode === "busy") return false;
      state.messages = update(state.messages);
      if (state.mode === "throw") throw new Error("disk");
      return state.mode === "ok";
    },
    makeId: () => `m${++serial}`, title: () => "Review",
    store: { read: () => state.saved, write: checkpoint => { state.saved = structuredClone(checkpoint); }, clear: () => { state.saved = null; } },
  };
  let session = createReviewChatSession(deps);
  session.load();
  return { state, get session() { return session; }, reload() { session = createReviewChatSession(deps); session.load(); } };
}

for (const mode of ["busy", "false", "throw"] as const) {
  for (const final of [false, true]) {
    test(`${final ? "final summary" : "next item"}: ${mode} retries stable IDs after reload without scoring again`, async () => {
      const round = harness(final ? ["a"] : ["a", "b"]);
      await round.session.start();
      const original = round.state.messages[0].id;
      round.state.mode = mode;
      assert.equal(await round.session.grade(original, 5), true, "the rating itself saved");
      assert.deepEqual(round.state.grades, ["a"]);
      assert.ok(round.session.view().error);
      assert.ok(round.state.saved?.pending);
      assert.equal(round.state.saved?.results.length, 1);
      if (final) assert.equal(round.state.saved?.queue.phase, "complete");
      const stable = round.state.saved!.pending!.messageId;
      assert.equal(await round.session.retry(), false);
      round.reload();
      assert.ok(round.session.view().error);
      round.state.mode = "ok";
      assert.equal(await round.session.retry(), true);
      assert.equal(round.state.messages.filter(message => message.id === stable).length, 1);
      assert.equal(round.state.messages[0].review.grade, 5);
      assert.equal(round.state.messages.at(-1).review.kind, final ? "summary" : "card");
      assert.deepEqual(round.state.grades, ["a"]);
      assert.equal(await round.session.grade(original, 5), false);
      assert.equal(await round.session.retry(), false);
      if (final) assert.equal(round.state.saved, null);
      else assert.equal(round.session.isCurrent(stable), true);
    });
  }
}

for (const action of ["start", "stop"] as const) {
  test(`${action} with already visible messages preserves stable learner and page IDs across retries`, async () => {
    const round = harness();
    if (action === "stop") await round.session.start();
    round.state.mode = "false";
    assert.equal(await round.session[action]({ learnerLine: action }), false);
    const ids = round.state.messages.map(message => message.id);
    assert.ok(round.session.view().error);
    assert.equal(await round.session.retry(), false);
    assert.deepEqual(round.state.messages.map(message => message.id), ids);
    round.reload(); round.state.mode = "ok";
    assert.equal(await round.session.retry(), true);
    assert.deepEqual(round.state.messages.map(message => message.id), ids);
    assert.deepEqual(round.state.grades, []);
    assert.equal(round.session.view().active, action === "start");
  });
}

for (const change of ["scored", "deleted", "mastered"] as const) {
  test(`latest ${change} current item is invalidated before grade even without an effect`, async () => {
    const round = harness(); await round.session.start();
    const original = round.state.messages[0].id;
    round.state.items = change === "deleted" ? [item("b")] : [change === "scored" ? item("a", 1) : { ...item("a"), status: "mastered" }, item("b")];
    assert.equal(await round.session.grade(original, 5), false);
    assert.deepEqual(round.state.grades, []);
    assert.equal(round.session.isCurrent(original), false);
    assert.equal(round.session.view().paused, true);
    await round.session.start();
    assert.equal(round.state.messages.at(-1).review.id, "b");
    assert.equal(await round.session.grade(original, 5), false);
  });
}

test("own-save data publication does not cancel or score the next item", async () => {
  const round = harness(); await round.session.start();
  round.state.onGrade = () => round.session.refresh();
  await round.session.grade(round.state.messages[0].id, 5);
  assert.deepEqual(round.state.grades, ["a"]);
  assert.equal(round.session.isCurrent(round.state.messages.at(-1).id), true);
  assert.equal(round.session.snapshot().currentItem?.id, "b");
});

test("pending writes stay in the original account and conversation", async () => {
  const round = harness(["a"]); await round.session.start();
  round.state.mode = "false"; await round.session.grade(round.state.messages[0].id, 5);
  const before = structuredClone(round.state.messages);
  round.state.destination = "other"; round.state.mode = "ok";
  assert.equal(await round.session.retry(), false);
  assert.deepEqual(round.state.messages, before);
  assert.equal(round.session.view().error, "");
  round.state.destination = "review"; round.state.owner = "other-owner";
  assert.equal(await round.session.retry(), false);
  assert.deepEqual(round.state.messages, before);
  round.state.owner = "owner";
  assert.equal(await round.session.retry(), true);
  assert.deepEqual(round.state.grades, ["a"]);
});

test("checkpoint contains only message descriptors, never restored image content", async () => {
  const round = harness(); await round.session.start();
  round.state.mode = "false"; await round.session.grade(round.state.messages[0].id, 5);
  assert.deepEqual(Object.keys(round.state.saved!.pending!).sort(), ["grade", "itemKey", "kind", "messageId"]);
});

for (const change of ["deleted", "scored"] as const) {
  for (const final of [false, true]) {
    test(`visible B with failed save then ${change} B reloads as ${final ? "summary" : "C"} with its own identity`, async () => {
      const round = harness(final ? ["a", "b"] : ["a", "b", "c"]); await round.session.start();
      round.state.mode = "false"; await round.session.grade(round.state.messages[0].id, 5);
      const b = round.state.messages.at(-1); assert.equal(b.review.id, "b");
      round.state.items = change === "deleted" ? round.state.items.filter(current => current.id !== "b") : round.state.items.map(current => current.id === "b" ? item("b", 1) : current);
      round.reload(); round.state.mode = "ok"; assert.equal(await round.session.retry(), true);
      const next = round.state.messages.at(-1);
      assert.notEqual(next.id, b.id);
      assert.equal(round.session.isCurrent(b.id), false);
      if (final) assert.equal(next.review.kind, "summary");
      else {
        assert.equal(next.review.id, "c"); assert.equal(next.displayText, "c");
        assert.equal(round.session.isCurrent(next.id), true);
        assert.equal(await round.session.grade(b.id, 5), false);
        assert.equal(await round.session.grade(next.id, 5), true);
      }
      assert.deepEqual(round.state.grades, final ? ["a"] : ["a", "c"]);
    });
  }
}

for (const pending of [{}, { kind: "advance", messageId: "bad", grade: { messageId: "a", quality: 99 } }, { kind: "start", messageId: 17, itemKey: "card:a" }]) {
  test(`corrupt pending ${JSON.stringify(pending)} cannot block a recoverable queue`, async () => {
    const round = harness(); await round.session.start();
    round.state.saved!.pending = pending as any; round.reload();
    await round.session.restoreCurrent(round.state.messages);
    assert.equal(await round.session.start(), true);
    assert.equal(round.session.isCurrent(round.state.messages.at(-1).id), true);
    assert.deepEqual(round.state.grades, []);
  });
}
