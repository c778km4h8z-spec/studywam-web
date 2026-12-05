import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import type { ReviewRecallCardProps } from "../src/review/ReviewRecallCard.tsx";
import type { ReviewScoreResult } from "../src/review/reviewController.ts";

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
const { default: Card } = await vite.ssrLoadModule("/src/review/ReviewRecallCard.tsx");
test.after(() => vite.close());
const props: ReviewRecallCardProps = {
  card: { front: "Full question\nSecond line", back: "HIDDEN ANSWER" },
  reason: { kind: "new" }, contextText: "My book", pending: false,
  hasSource: false, onOpenSource: () => {}, onScore: async () => ({ ok: true }),
};

test("binary card conceals the answer and all grading controls until explicit reveal", async () => {
  const scores: number[] = [];
  const h = await mount(() => React.createElement(Card, { ...props, onScore: async (score: number) => { scores.push(score); return { ok: true }; } }));
  try {
    assert.ok(!h.html().includes("HIDDEN ANSWER"));
    assert.equal(h.findAll("[data-review-choice]").length, 0);
    await h.click(".msc-review-card-reveal");
    assert.match(h.html(), /HIDDEN ANSWER/);
    assert.equal(h.findAll("[data-review-choice]").length, 2);
    assert.equal(document.activeElement, h.find("[data-review-choice=again]"));
    await h.click("[data-review-choice=know]");
    assert.deepEqual(scores, [3]);
    assert.equal(h.findAll("[data-review-choice]").length, 0);
  } finally { h.unmount(); }
});

test("a diagnostic that contains an answer stays hidden until the student reveals the card", async () => {
  const h = await mount(() => React.createElement(Card, { ...props, reason: { kind: "stuck", text: "DIAGNOSTIC SPOILER" } }));
  try {
    assert.ok(!h.html().includes("DIAGNOSTIC SPOILER"));
    await h.click(".msc-review-card-reveal");
    assert.match(h.html(), /DIAGNOSTIC SPOILER/);
  } finally { h.unmount(); }
});

test("failed and rejected saves keep the card revealed and permit another student attempt", async () => {
  let calls = 0;
  const h = await mount(() => React.createElement(Card, { ...props, onScore: async () => {
    calls++;
    if (calls === 1) return { ok: false, reason: "persist-failed" };
    if (calls === 2) throw new Error("offline");
    return { ok: true };
  } }));
  try {
    await h.click(".msc-review-card-reveal");
    for (const expected of [1, 2]) {
      await h.click("[data-review-choice=again]");
      assert.equal(calls, expected);
      assert.match(h.html(), /HIDDEN ANSWER/);
      assert.equal(h.findAll("[role=status][aria-live=polite]").length, 1);
      assert.equal(h.findAll("[data-review-choice]").length, 2);
    }
    await h.click("[data-review-choice=again]");
    assert.equal(calls, 3);
    assert.equal(h.findAll("[role=status][aria-live=polite]").length, 0);
  } finally { h.unmount(); }
});

test("rapid binary clicks cannot duplicate a save even before parent pending props update", async () => {
  let saved!: (value: ReviewScoreResult) => void;
  let calls = 0;
  const pending = new Promise<ReviewScoreResult>(resolve => { saved = resolve; });
  const h = await mount(() => React.createElement(Card, { ...props, onScore: () => { calls++; return pending; } }));
  try {
    await h.click(".msc-review-card-reveal");
    await h.click("[data-review-choice=know]");
    await h.click("[data-review-choice=again]");
    assert.equal(calls, 1);
    await act(async () => saved({ ok: true }));
    assert.equal(h.findAll("[data-review-choice]").length, 0);
  } finally { h.unmount(); }
});

test("empty backs can still be revealed and graded; a new identity starts hidden", async () => {
  let key = "first";
  const h = await mount(() => React.createElement(Card, { ...props, key, card: { front: "Question", back: "" } }));
  try {
    await h.click(".msc-review-card-reveal");
    assert.equal(h.findAll("[data-review-choice]").length, 2);
    key = "next";
    await h.rerender();
    assert.equal(h.findAll(".msc-review-card-back").length, 0);
    assert.equal(h.findAll("[data-review-choice]").length, 0);
  } finally { h.unmount(); }
});
