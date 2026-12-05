import test from "node:test";
import assert from "node:assert/strict";
import { reviewCardFields, reviewCardQuality, reviewCardSwipe, selectReviewCardReason, transitionReviewCard } from "../shared/reviewCard.ts";

test("review card reveals before accepting a saved student choice", () => {
  assert.equal(transitionReviewCard("recalling", { type: "saved", choice: "know" }), "recalling");
  assert.equal(transitionReviewCard("recalling", { type: "reveal" }), "revealed");
  assert.equal(transitionReviewCard("revealed", { type: "reveal" }), "revealed");
  for (const choice of ["know", "again"] as const) {
    assert.equal(transitionReviewCard("revealed", { type: "saved", choice }), "scored");
    assert.equal(transitionReviewCard("scored", { type: "saved", choice }), "scored");
  }
  assert.equal(transitionReviewCard("scored", { type: "reveal" }), "scored");
});

test("recalling fields never disclose the back and only revealed cards can score", () => {
  const card = { front: "Full question", back: "Answer" };
  assert.deepEqual(reviewCardFields(card, "recalling"), { front: card.front, back: "", canReveal: true, canScore: false });
  assert.deepEqual(reviewCardFields(card, "revealed"), { ...card, canReveal: false, canScore: true });
  assert.deepEqual(reviewCardFields({}, "scored"), { front: "", back: "", canReveal: false, canScore: false });
  assert.equal(reviewCardQuality("know"), 3);
  assert.equal(reviewCardQuality("again"), 0);
});

test("reason priority uses grounded difficulty and falls back to honest scheduling", () => {
  const facts = { stuckText: "balance", interrupted: true, sourceTitle: "Equation", dueAt: "2026-10-01", today: "2026-10-13", reviewCount: 2, interval: 6 };
  assert.deepEqual(selectReviewCardReason(facts), { kind: "stuck", text: "balance" });
  assert.deepEqual(selectReviewCardReason({ ...facts, stuckText: " " }), { kind: "break" });
  assert.deepEqual(selectReviewCardReason({ ...facts, stuckText: "", interrupted: false }), { kind: "source", title: "Equation" });
  assert.deepEqual(selectReviewCardReason({ ...facts, stuckText: "", interrupted: false, sourceTitle: "" }), { kind: "overdue", days: 12 });
  assert.deepEqual(selectReviewCardReason({ dueAt: "2026-02-30", today: "2026-10-13", reviewCount: 1, interval: 6 }), { kind: "scheduled", interval: 6 });
  assert.deepEqual(selectReviewCardReason({ reviewCount: 1, interval: NaN }), { kind: "scheduled", interval: 0 });
  assert.deepEqual(selectReviewCardReason({}), { kind: "new" });
});

test("swipes require a deliberate horizontal gesture and reject scrolling or invalid data", () => {
  assert.equal(reviewCardSwipe(100, 5, 200), "know");
  assert.equal(reviewCardSwipe(-100, 5, 200), "again");
  for (const [x, y, ms] of [[30, 0, 200], [70, 90, 200], [100, 0, 1200], [NaN, 0, 10], [100, 0, -1]]) assert.equal(reviewCardSwipe(x, y, ms), null);
});
