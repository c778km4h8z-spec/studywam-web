import test from "node:test";
import assert from "node:assert/strict";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import type useFlashcardActions from "../src/flashcards/useFlashcardActions.ts";
import type { FlashcardActionsDeps } from "../src/flashcards/useFlashcardActions.ts";
import { sm2Update } from "../src/study/sm2.ts";

for (const saved of [true, false]) {
  test(`card review uses shared SM-2 and hides the answer only after persistence (${saved})`, async () => {
    const loaded = await loadRuntimeHook<typeof useFlashcardActions>("src/flashcards/useFlashcardActions.ts", {});
    try {
      const card = { id: "card", easiness: 2.5, repetition: 2, interval: 6, reviewCount: 3 };
      let written: FlashcardActionsDeps["flashcards"] = [];
      const hidden: string[] = [];
      const actions = loaded.hook({
        flashcards: [card],
        persistFlashcards: (next) => { written = typeof next === "function" ? next([card]) : next; return saved; },
        setLocalStorageError: () => {},
        cardFront: "", cardBack: "", cardSubject: "math", cardChapter: "",
        clearCardDraft: () => {}, hideRevealed: (id) => { hidden.push(id); }, revealCard: () => {},
      });
      assert.equal(actions.updateCardReview("card", 4), saved);
      const expected = sm2Update(card, 4);
      for (const field of ["easiness", "repetition", "interval"] as const) assert.equal(written[0][field], expected[field]);
      assert.equal(written[0].reviewCount, 4);
      assert.deepEqual(hidden, saved ? ["card"] : []);
      assert.equal(actions.updateCardReview("missing", 4), false);
    } finally { await loaded.close(); }
  });
}
