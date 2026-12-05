import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import React from "react";

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
const { default: Page } = await vite.ssrLoadModule("/src/review/ReviewQueuePage.tsx");
const { default: useController } = await vite.ssrLoadModule("/src/review/useReviewQueueController.ts");
const { buildReviewQueue } = await vite.ssrLoadModule("/src/review/reviewQueue.ts");
test.after(() => vite.close());

const front = "First line\n" + "Full question detail. ".repeat(20) + "END OF QUESTION";
const wrong = { id: "w", problem: "Original question", nextReview: "2026-01-01", status: "active" };
const card = { id: "c", front, back: "HIDDEN ANSWER", nextReview: "2026-01-01", status: "active" };
async function setup(wrongFirst: boolean, open: () => Promise<void> | void = () => {}) {
  const model = buildReviewQueue({ wrongEntries: wrongFirst ? [wrong] : [], flashcards: [card], canReviewWrongBook: true, canReviewCards: true });
  function App() {
    const controller = useController({ ownerId: "test-owner", availableItems: model.items, startItems: model.executableDueItems, onScore: () => true });
    return React.createElement(Page, { model, controller, cardsById: { c: card }, onStartWrongReview: open, onDeleteItem: () => true, onOpenWrongBook: () => {}, onOpenCards: () => {}, onOpenSubscription: () => {} });
  }
  return mount(() => React.createElement(App));
}

test("starting a round opens the first wrong question once without a second start click; skipping does not reveal the card", async () => {
  let opened = 0;
  const h = await setup(true, () => { opened++; });
  try {
    await h.click(".msc-review-start button");
    assert.equal(opened, 1);
    await h.rerender();
    assert.equal(opened, 1);
    await h.click(".msc-review-player-actions button");
    assert.match(h.find(".msc-review-card-front").textContent || "", /END OF QUESTION/);
    assert.ok(!h.html().includes("HIDDEN ANSWER"));
    await h.click(".msc-review-score-actions button");
    assert.match(h.html(), /HIDDEN ANSWER/);
  } finally { h.unmount(); }
});

test("failed automatic opening stays on the item and offers an explicit retry", async () => {
  let tries = 0;
  const h = await setup(true, async () => { tries++; throw new Error("unavailable"); });
  try {
    await h.click(".msc-review-start button");
    assert.equal(tries, 1);
    assert.match(h.html(), /原题未打开/);
    await h.click(".msc-review-current-actions button");
    assert.equal(tries, 2);
    assert.match(h.html(), /原题未打开/);
  } finally { h.unmount(); }
});

test("card review displays every line rather than the truncated list title", async () => {
  const h = await setup(false);
  try {
    await h.click(".msc-review-start button");
    assert.equal(h.find(".msc-review-card-front").textContent?.replace(/\s/g, ""), front.replace(/\s/g, ""));
    assert.ok(!h.html().includes("HIDDEN ANSWER"));
  } finally { h.unmount(); }
});
