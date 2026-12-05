import test from "node:test";
import assert from "node:assert/strict";
import { createReviewChatSession, type ReviewChatCheckpoint, type ReviewChatStore } from "../src/reviewChat/reviewChatSession.ts";
import type { ReviewItemView } from "../src/review/reviewQueue.ts";
import type { ReviewChatContent, ReviewChatMessage } from "../src/reviewChat/reviewChatModel.ts";

const item = (kind: "card" | "wrong", id: string, reviewCount = 0): ReviewItemView => ({
  kind, id, reviewCount, status: "active", dueAt: "2026-10-28", title: `${kind} ${id}`, subtitle: "",
  reviewAction: kind === "card" ? "card-recall" : "wrong-practice", locked: false, createdAt: "2026-10-01",
});
const content = (current: ReviewItemView): ReviewChatContent => current.kind === "card"
  ? { kind: "card", front: `front ${current.id}`, back: `back ${current.id}` }
  : { kind: "wrong", problem: `problem ${current.id}`, images: [] };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function memoryStore() {
  const data = new Map<string, ReviewChatCheckpoint>();
  const store: ReviewChatStore = {
    read: owner => data.get(owner) ?? null,
    write: checkpoint => { data.set(checkpoint.ownerId, structuredClone(checkpoint)); },
    clear: owner => { data.delete(owner); },
  };
  return { ...store, data };
}

function harness(initial: ReviewItemView[], store = memoryStore()) {
  const state = {
    ownerId: "owner", sessionId: "", available: initial.slice(), persisted: [] as string[], failSave: false, blockApply: false, applyCalls: 0,
    readContent: (current: ReviewItemView): Promise<ReviewChatContent | null> | ReviewChatContent | null => content(current),
    saveGrade: async (_current: ReviewItemView) => true,
    beforeApply: async () => {},
  };
  const conversations = new Map<string, ReviewChatMessage[]>();
  const messages = () => conversations.get(state.sessionId) ?? [];
  let counter = 0;
  const session = createReviewChatSession({
    ownerId: () => state.ownerId,
    sessionId: () => state.sessionId,
    items: () => ({ available: state.available, due: state.available.filter(current => current.reviewCount === 0) }),
    content: current => state.readContent(current),
    persistGrade: async current => {
      if (state.failSave || !await state.saveGrade(current)) return false;
      state.persisted.push(`${current.kind}:${current.id}`);
      state.available = state.available.map(candidate => candidate.kind === current.kind && candidate.id === current.id
        ? { ...candidate, reviewCount: (candidate.reviewCount ?? 0) + 1 } : candidate);
      return true;
    },
    canExecute: () => true,
    apply: async (update, options) => {
      state.applyCalls += 1;
      await state.beforeApply();
      if (state.blockApply) return false;
      if (!state.sessionId) {
        if (!options?.createSession) return false;
        state.sessionId = "review";
      }
      conversations.set(state.sessionId, update(messages()));
      return true;
    },
    makeId: () => `msg-${++counter}`, store, title: () => "Review",
  });
  session.load();
  return { state, session, store, conversations, messages };
}

async function savedRound() {
  const round = harness([item("card", "a"), item("wrong", "b")]);
  assert.equal(await round.session.start(), true);
  return round;
}

for (const reason of ["deleted", "scored"] as const) {
  test(`load after the current item is ${reason} disables its old message and resumes the real next item`, async () => {
    const round = await savedRound();
    const oldMessage = round.messages()[0].id;
    round.state.available = reason === "deleted" ? [item("wrong", "b")] : [item("card", "a", 1), item("wrong", "b")];
    round.session.load();
    await round.session.restoreCurrent(round.messages());
    assert.equal(round.session.isCurrent(oldMessage), false);
    assert.equal(round.session.view().paused, true);
    assert.equal(await round.session.grade(oldMessage, 5), false);
    assert.deepEqual(round.state.persisted, []);
    assert.equal(await round.session.start(), true);
    assert.equal(round.messages().at(-1)?.review?.kind, "wrong");
    assert.equal(round.messages().at(-1)?.review?.id, "b");
  });
}

for (const mismatch of ["kind", "id", "missing", "graded"] as const) {
  test(`restored ${mismatch} message cannot acquire the queue item's identity`, async () => {
    const round = await savedRound();
    const oldMessage = round.messages()[0];
    round.session.load();
    assert.equal(round.session.isCurrent(oldMessage.id), false, "a checkpoint alone does not authenticate a message");
    const restored = mismatch === "missing" ? [] : [{ ...oldMessage, review: {
      kind: mismatch === "kind" ? "wrong" : "card", id: mismatch === "id" ? "other" : "a", position: 1, total: 2,
      ...(mismatch === "graded" ? { grade: 5 } : {}),
    } }];
    await round.session.restoreCurrent(restored);
    assert.equal(round.session.view().paused, true);
    assert.equal(await round.session.grade(oldMessage.id, 5), false);
    assert.deepEqual(round.state.persisted, []);
    assert.equal(await round.session.start(), true, "a mismatched/missing message still allows continuation");
    assert.equal(round.messages().at(-1)?.review?.id, "a");
    assert.equal(round.session.isCurrent(round.messages().at(-1)!.id), true);
  });
}

test("card and wrong question with the same id remain distinct when restoring and scoring", async () => {
  const round = harness([item("card", "shared"), item("wrong", "shared")]);
  await round.session.start();
  const oldId = round.messages()[0].id;
  round.state.available = [item("wrong", "shared")];
  round.session.load();
  await round.session.restoreCurrent(round.messages());
  assert.equal(await round.session.grade(oldId, 5), false);
  await round.session.start();
  assert.equal(await round.session.grade(round.messages().at(-1)!.id, 0), true);
  assert.deepEqual(round.state.persisted, ["wrong:shared"]);
});

test("normal reload validates the same message and restores its teacher context", async () => {
  const round = await savedRound();
  const originalId = round.messages()[0].id;
  round.session.load();
  await round.session.restoreCurrent(round.messages());
  assert.equal(round.session.isCurrent(originalId), true);
  assert.equal(round.session.requestContext().reviewItem?.kind, "card");
  assert.equal(await round.session.start(), true);
  assert.equal(round.messages().length, 1, "starting a validated running round adds no duplicate");
  assert.equal(await round.session.grade(originalId, 5), true);
  assert.deepEqual(round.state.persisted, ["card:a"]);
});

test("a saved grade survives switching conversations while reading the next item, then resumes exactly once", async () => {
  const round = await savedRound();
  const oldId = round.messages()[0].id;
  const waiting = deferred<ReviewChatContent | null>();
  const entered = deferred<void>();
  round.state.readContent = current => { entered.resolve(); return waiting.promise; };
  const grading = round.session.grade(oldId, 5);
  await entered.promise;
  const checkpoint = round.store.data.get("owner")!;
  assert.equal(checkpoint.queue.currentItem?.id, "b", "the advanced queue is saved before the slow read");
  assert.equal(checkpoint.currentMessageId, "");
  round.state.sessionId = "other";
  waiting.resolve(content(item("wrong", "b")));
  assert.equal(await grading, true, "the grade was saved successfully");
  assert.deepEqual(round.messages(), []);
  assert.equal(round.session.view().paused, true);
  round.state.sessionId = "review";
  assert.equal(round.session.isCurrent(oldId), false);
  round.state.readContent = content;
  await round.session.start();
  assert.equal(round.messages().at(-1)?.review?.id, "b");
  assert.equal(await round.session.grade(oldId, 5), false);
  assert.equal(await round.session.grade(round.messages().at(-1)!.id, 0), true);
  assert.deepEqual(round.state.persisted, ["card:a", "wrong:b"]);
});

test("switching while the grade itself saves keeps the successful advanced queue", async () => {
  const round = await savedRound();
  const waiting = deferred<boolean>();
  round.state.saveGrade = () => waiting.promise;
  const grading = round.session.grade(round.messages()[0].id, 5);
  round.state.sessionId = "other";
  waiting.resolve(true);
  assert.equal(await grading, true);
  assert.deepEqual(round.messages(), []);
  assert.equal(round.session.snapshot().currentItem?.id, "b");
  assert.equal(round.session.view().paused, true);
  assert.deepEqual(round.state.persisted, ["card:a"]);
});

test("start's slow content cannot append into a newly selected conversation", async () => {
  const round = harness([item("card", "a")]);
  const waiting = deferred<ReviewChatContent | null>();
  round.state.readContent = () => waiting.promise;
  const starting = round.session.start();
  round.state.sessionId = "other";
  waiting.resolve(content(item("card", "a")));
  assert.equal(await starting, false);
  assert.equal(round.state.applyCalls, 0, "a switched start never calls the latest conversation's apply");
  assert.deepEqual(round.messages(), []);
  assert.equal(round.session.view().paused, true);
  round.state.readContent = content;
  assert.equal(await round.session.start(), true);
  assert.equal(round.messages()[0].review?.id, "a");
});

test("restoreCurrent's slow content pauses after a conversation switch", async () => {
  const round = await savedRound();
  round.session.load();
  const waiting = deferred<ReviewChatContent | null>();
  round.state.readContent = () => waiting.promise;
  const restoring = round.session.restoreCurrent(round.messages());
  round.state.sessionId = "other";
  waiting.resolve(content(item("card", "a")));
  await restoring;
  assert.deepEqual(round.messages(), []);
  assert.equal(round.session.view().paused, true);
  round.state.sessionId = "review";
  round.state.readContent = content;
  assert.equal(await round.session.start(), true);
});

for (const stage of ["start", "restore", "next"] as const) {
  test(`load invalidates an old ${stage} content read without overwriting the new operation`, async () => {
    const round = stage === "start" ? harness([item("card", "a"), item("wrong", "b")]) : await savedRound();
    if (stage === "restore") round.session.load();
    const waiting = deferred<ReviewChatContent | null>();
    const entered = deferred<void>();
    round.state.readContent = () => { entered.resolve(); return waiting.promise; };
    const old = stage === "start" ? round.session.start()
      : stage === "restore" ? round.session.restoreCurrent(round.messages())
        : round.session.grade(round.messages()[0].id, 5);
    await entered.promise;
    round.session.load();
    round.state.readContent = content;
    assert.equal(await round.session.start(), true, "load releases an obsolete operation's busy state");
    const before = structuredClone(round.messages());
    const checkpoint = structuredClone(round.store.data.get("owner"));
    waiting.resolve(content(item(stage === "next" ? "wrong" : "card", stage === "next" ? "b" : "a")));
    await old;
    assert.deepEqual(round.messages(), before);
    assert.deepEqual(round.store.data.get("owner"), checkpoint);
    assert.equal(round.session.isCurrent(round.messages().at(-1)!.id), true);
    assert.deepEqual(round.state.persisted, stage === "next" ? ["card:a"] : []);
  });
}

test("load during a pending grade cannot add its result to the newly loaded owner", async () => {
  const round = await savedRound();
  const waiting = deferred<boolean>();
  round.state.saveGrade = () => waiting.promise;
  const old = round.session.grade(round.messages()[0].id, 5);
  round.state.ownerId = "another-owner";
  round.state.sessionId = "other";
  round.session.load();
  round.state.saveGrade = async () => true;
  await round.session.start();
  const checkpoint = structuredClone(round.store.data.get("another-owner"));
  waiting.resolve(true);
  assert.equal(await old, false);
  assert.deepEqual(round.store.data.get("another-owner"), checkpoint);
  assert.equal(round.session.snapshot().currentItem?.id, "a");
});

test("a delayed apply updater also checks the grade's conversation", async () => {
  const round = await savedRound();
  const waiting = deferred<void>();
  const entered = deferred<void>();
  round.state.beforeApply = () => { entered.resolve(); return waiting.promise; };
  const grading = round.session.grade(round.messages()[0].id, 5);
  await entered.promise;
  round.state.sessionId = "other";
  waiting.resolve();
  assert.equal(await grading, true);
  assert.deepEqual(round.messages(), []);
  assert.equal(round.session.view().paused, true);
});

test("an unavailable next-message apply leaves the saved grade resumable", async () => {
  const round = await savedRound();
  round.state.blockApply = true;
  assert.equal(await round.session.grade(round.messages()[0].id, 5), true);
  assert.equal(round.session.view().paused, true);
  round.state.blockApply = false;
  await round.session.start();
  assert.equal(round.messages().at(-1)?.review?.id, "b");
  assert.deepEqual(round.state.persisted, ["card:a"]);
});

test("normal scoring, save retry, pause/resume and completion keep exactly-once scores", async () => {
  const round = harness([item("card", "a"), item("card", "b"), item("wrong", "c")]);
  await round.session.start();
  const first = round.messages()[0].id;
  round.state.failSave = true;
  assert.equal(await round.session.grade(first, 5), false);
  assert.equal(round.session.isCurrent(first), true);
  round.state.failSave = false;
  assert.equal(await round.session.retry(), true);
  assert.equal(await round.session.grade(first, 5), false);
  assert.equal(await round.session.stop(), true);
  assert.equal(await round.session.start(), true);
  await round.session.grade(round.messages().at(-1)!.id, 3);
  await round.session.grade(round.messages().at(-1)!.id, 0);
  assert.deepEqual(round.state.persisted, ["card:a", "card:b", "wrong:c"]);
  assert.equal(round.messages().at(-1)?.review?.kind, "summary");
  assert.equal(round.store.data.size, 0);
});
