import test from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { buildReviewQueue } from "../src/review/reviewQueue.ts";
import { createReviewController } from "../src/review/reviewController.ts";
import { readReviewCheckpoint, writeReviewCheckpoint, clearReviewCheckpoint, type ReviewCheckpoint } from "../src/review/reviewCheckpoint.ts";
import { restoreReviewQueue } from "../src/review/restoreReviewQueue.ts";

const items = () => buildReviewQueue({ canReviewWrongBook: true, wrongEntries: ["a", "b", "c"].map(id => ({ id, problem: id, status: "active", nextReview: "2026-01-01", reviewCount: 0 })) }).items;

test("checkpoint stores image drafts in IndexedDB and isolates owners; clearing cancels queued writes", async () => {
  const controller = createReviewController(items()); controller.start();
  const checkpoint: ReviewCheckpoint = { version: 1, ownerId: "a", updatedAt: "now", queue: controller.getSnapshot(),
    solve: { ownerId: "a", entryId: "a", subject: "math", problem: "Question", recall: "Remembered", input: "Unsent", conversation: [], session: null, completed: false, wasBusy: false,
      images: [], attachments: [{ blob: new Blob(["working"], { type: "image/png" }), base64: "d29ya2luZw==", mediaType: "image/png", dataUrl: "data:image/png;base64,d29ya2luZw==" }] } };
  await writeReviewCheckpoint(checkpoint);
  assert.equal((await readReviewCheckpoint("a"))?.solve?.recall, "Remembered");
  assert.equal(await (await readReviewCheckpoint("a"))?.solve?.attachments[0].blob.text(), "working");
  assert.equal(await readReviewCheckpoint("b"), null);
  const writing = writeReviewCheckpoint(checkpoint); const clearing = clearReviewCheckpoint("a");
  await Promise.all([writing, clearing]);
  assert.equal(await readReviewCheckpoint("a"), null);
});

test("refresh resumes paused on the same item; permission changes survive and deleted current item advances forward", () => {
  const all = items(); const controller = createReviewController(all); controller.start(); controller.skipCurrent();
  const saved = controller.getSnapshot();
  const restored = restoreReviewQueue(saved, all.map(item => item.id === "b" ? { ...item, locked: true } : item))!;
  assert.equal(restored.phase, "paused"); assert.equal(restored.currentItem?.id, "b"); assert.equal(restored.currentItem?.locked, true);
  assert.equal(restored.skippedCount, 1);
  const deleted = restoreReviewQueue(saved, all.filter(item => item.id !== "b"))!;
  assert.equal(deleted.currentItem?.id, "c");
  controller.setAvailableItems(all.filter(item => item.id !== "b"));
  assert.equal(controller.getSnapshot().currentItem?.id, "c");
  controller.removeCurrent();
  assert.equal(controller.getSnapshot().phase, "complete");
  assert.equal(controller.getSnapshot().currentItem, null);
});

test("a durable score before a lost cursor write is reconciled exactly once, including mastery", async () => {
  const all = items(); const controller = createReviewController(all); controller.start();
  const updated = all.map(item => item.id === "a" ? { ...item, reviewCount: 1, status: "mastered" as const } : item);
  controller.setAvailableItems(updated);
  assert.equal(controller.getSnapshot().currentItem?.reviewCount, 0, "keep the unacknowledged baseline");
  const restored = restoreReviewQueue(controller.getSnapshot(), updated)!;
  assert.equal(restored.currentItem?.id, "b"); assert.equal(restored.completedCount, 1);
  assert.equal(restoreReviewQueue(restored, updated)?.completedCount, 1);
  let writes = 0;
  assert.equal((await controller.scoreCurrent(5, () => { writes++; return true; })).ok, true);
  assert.equal(writes, 0); assert.equal(controller.getSnapshot().completedCount, 1);
});

test("ending early retains unfinished count and does not turn later external reviews into this round's results", () => {
  const all = items(); const controller = createReviewController(all); controller.start(); controller.skipCurrent(); controller.finish();
  const result = restoreReviewQueue(controller.getSnapshot(), all.map(item => ({ ...item, reviewCount: 2 })))!;
  assert.equal(result.completedCount, 0); assert.equal(result.skippedCount, 1);
  assert.equal(result.queue.length - result.currentIndex, 2);
});

test("corrupt cursor and duplicate identities cannot restore a round", () => {
  const controller = createReviewController(items()); controller.start();
  const state = controller.getSnapshot();
  assert.equal(restoreReviewQueue({ ...state, currentIndex: 99 }, items()), null);
  assert.equal(restoreReviewQueue({ ...state, queue: [state.queue[0], state.queue[0]] }, items()), null);
  assert.equal(restoreReviewQueue({ ...state, completedCount: 5 }, items()), null);
});
