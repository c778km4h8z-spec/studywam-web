import test from "node:test";
import assert from "node:assert/strict";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import type useFlashcardActions from "../src/flashcards/useFlashcardActions.ts";
import type { FlashcardActionsDeps } from "../src/flashcards/useFlashcardActions.ts";
import { reviewCardQuality } from "../shared/reviewCard.ts";
import { reviewCardsEnabled } from "../shared/runtimeFlags.ts";
import { captureCardReviewOrigin, withCardReviewOrigin } from "../src/flashcards/cardReviewOrigin.ts";

test("review feature accepts only the exact explicit opt-in", () => {
  for (const value of [undefined, null, false, true, "false", "TRUE", "1", 1]) assert.equal(reviewCardsEnabled({ VITE_REVIEW_CARDS_ENABLED: value }), false);
  assert.equal(reviewCardsEnabled({ VITE_REVIEW_CARDS_ENABLED: "true" }), true);
});

test("source provenance preserves real generation ingredients only while enabled, without mutating cards", () => {
  const card = { id: "card", interval: 6, repetition: 2, reviewCount: 3 };
  assert.equal(withCardReviewOrigin(card, { source_id: "entry" }, false), card);
  assert.equal(withCardReviewOrigin(card, { source_id: " " }, true), card);
  assert.deepEqual(withCardReviewOrigin(card, { source_id: " entry " }, true), { ...card, sourceEntryId: "entry" });
  assert.equal("sourceEntryId" in card, false);
});

test("new cards capture existing source identity at submission and never substitute later material", () => {
  const entry = { id: "entry", historySessionId: "old-session", stuckPoint: { text: "original sticking point", source: "student", confirmed: true, evidenceMessageId: "msg-100-student" } };
  const origin = captureCardReviewOrigin(entry);
  entry.historySessionId = "later-session";
  const card = withCardReviewOrigin({ id: "card" }, { source_id: "entry", created_at: "2026-10-13T00:00:00Z" }, true, origin);
  assert.equal(card.historySessionId, "old-session");
  assert.equal(card.sourceMessageId, "msg-100-student");
  assert.equal(card.sourceMessageRevision, "msg-100-student");
  assert.equal(card.sourceCreatedAt, "2026-10-13T00:00:00Z");
  assert.equal(card.sourceContextCaptured, true);
  assert.equal(withCardReviewOrigin({ id: "card" }, { source_id: "other" }, true, origin).historySessionId, undefined);
  assert.deepEqual(captureCardReviewOrigin({ id: "manual" }), { entryId: "manual", sourceContextCaptured: true });
});

test("a whole binary round stores exactly the same fields as the old grades 3/0", async () => {
  const loaded = await loadRuntimeHook<typeof useFlashcardActions>("src/flashcards/useFlashcardActions.ts", {});
  const nativeDate = Date;
  class FixedDate extends nativeDate {
    constructor(...args: [] | [string | number]) { super(args.length ? args[0]! : "2026-10-13T12:00:00Z"); }
    static now() { return nativeDate.parse("2026-10-13T12:00:00Z"); }
  }
  globalThis.Date = FixedDate as DateConstructor;
  try {
    const run = (binary: boolean) => {
      let cards: FlashcardActionsDeps["flashcards"] = [
        { id: "a", easiness: 2.5, repetition: 0, interval: 0, reviewCount: 0, selfClaim: { claimed: true } },
        { id: "b", easiness: 2.0, repetition: 4, interval: 55, reviewCount: 5, sourceEntryId: "entry" },
        { id: "c", easiness: 1.3, repetition: 2, interval: 6, reviewCount: 3 },
      ];
      const choices = ["know", "know", "again"] as const;
      for (const [index, id] of ["a", "b", "c"].entries()) {
        const actions = loaded.hook({ flashcards: cards,
          persistFlashcards: next => { cards = typeof next === "function" ? next(cards) : next; return true; }, setLocalStorageError: () => {},
          cardFront: "", cardBack: "", cardSubject: "", cardChapter: "", clearCardDraft: () => {}, hideRevealed: () => {}, revealCard: () => {},
        });
        assert.equal(actions.updateCardReview(id, binary ? reviewCardQuality(choices[index]) : [3, 3, 0][index]), true);
      }
      return cards;
    };
    const binary = run(true), legacy = run(false);
    assert.deepEqual(binary, legacy);
    assert.deepEqual(binary.map(card => card.reviewCount), [1, 6, 4]);
    assert.deepEqual(binary[0].selfClaim, { claimed: true });
    assert.equal(binary[1].sourceEntryId, "entry");
  } finally { globalThis.Date = nativeDate; await loaded.close(); }
});
