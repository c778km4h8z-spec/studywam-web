import test from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import React, { useState } from "react";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mount, window } from "./support-dom.ts";
import type ExplainPageType from "../src/explain/ExplainPage.tsx";
import type MathTextType from "../src/ui/MathText.tsx";
import type { PlotSpec } from "../shared/diagramSpec.ts";
import { diagramCopy } from "../src/copy/diagram.ts";
import { paperExplainCopy as copy } from "../src/copy/paperExplain.ts";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)), configFile: false,
  plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null },
  appType: "custom", logLevel: "silent", optimizeDeps: { noDiscovery: true, include: [] },
});
const { default: ExplainPage } = await vite.ssrLoadModule("/src/explain/ExplainPage.tsx") as { default: typeof ExplainPageType };
const { default: MathText } = await vite.ssrLoadModule("/src/ui/MathText.tsx") as { default: typeof MathTextType };
test.after(() => vite.close());

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
const originalScrollIntoView = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "scrollIntoView");
Object.defineProperty(window, "matchMedia", { configurable: true,
  value: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) });
Object.defineProperty(window.HTMLElement.prototype, "scrollIntoView", { configurable: true, value: () => {} });
test.after(() => {
  if (originalMatchMedia) Object.defineProperty(window, "matchMedia", originalMatchMedia);
  else Reflect.deleteProperty(window, "matchMedia");
  if (originalScrollIntoView) Object.defineProperty(window.HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
  else Reflect.deleteProperty(window.HTMLElement.prototype, "scrollIntoView");
});

const noop = () => {};
const valid = `<diagram>${JSON.stringify({ schemaVersion: 1, type: "plot", title: "Compare the curves",
  alt: "The two curves have different heights.", x: [-1, 2],
  fns: [{ expr: "x^2", label: "Given curve", role: "given" }] })}</diagram>`;
const invalid = `<diagram>${JSON.stringify({ schemaVersion: 9, type: "plot", title: "Missing curve",
  alt: "Compare the heights at the same input.", x: [-1, 2],
  fns: [{ expr: "x^2", label: "Given curve", role: "given" }] })}</diagram>`;

async function fixture(initialFeedback: string, options: Partial<Pick<React.ComponentProps<typeof ExplainPageType>, "explainText" | "explainMessages" | "explainRevisionHistory">> = {}) {
  let feedback = initialFeedback;
  let busy = false;
  const requests: string[] = [];
  function Harness() {
    const [followUp, setFollowUp] = useState("");
    return React.createElement(ExplainPage, {
      SUBJECTS: { math: { label: "Mathematics" } }, subject: "math", entitlement: {}, handleTabChange: noop,
      explainProblem: "Compare two expressions", setExplainProblem: noop, explainBusy: busy,
      explainImages: [], maxImagesThisTurn: 4, handleExplainImageSelect: noop, setExplainImages: noop,
      explainText: "I completed the square", setExplainText: noop, handleCheckExplain: noop,
      explainFeedback: feedback, onToggleExplainSessionCompleted: noop,
      explainFollowUpInput: followUp, setExplainFollowUpInput: setFollowUp,
      handleExplainFollowUp: text => { requests.push(text); }, onStopExplain: noop,
      UsageBlockedNotice: () => null, VoiceInputButton: () => null, MathText, ...options,
    });
  }
  const view = await mount(() => React.createElement(Harness));
  return {
    view, requests,
    input: () => view.find(".msc-followup-composer input") as HTMLInputElement,
    setFeedback: async (next: string) => { feedback = next; await view.rerender(); },
    setBusy: async (next: boolean) => { busy = next; await view.rerender(); },
  };
}

test("initial feedback renders real diagrams and math without leaking the verdict protocol or nesting cards in paragraphs", async () => {
  const f = await fixture(JSON.stringify({ verdict: `Check both sides.${valid}`, score: [2, 4],
    correct: [`You kept $x^2$ unchanged.${valid}`], missed: [`Missing prose.${invalid}`], next: `Next prose.${valid}` }));
  try {
    const header = f.view.find(".msc-feedback-score");
    assert.equal(header.textContent, "2/4Check both sides.");
    assert.equal(header.querySelector("figure"), null, "the score line keeps prose only");
    assert.equal((f.view.container.textContent || "").split("Check both sides.").length - 1, 1);
    assert.equal(f.view.findAll(".msc-feedback-verdict-media figure.msc-diagram").length, 1);
    const body = f.view.find(".msc-feedback-grid");
    assert.equal(body.querySelectorAll("figure.msc-diagram").length, 3);
    assert.equal(f.view.container.querySelectorAll('[data-state="done"]').length, 3);
    assert.equal(f.view.container.querySelectorAll('[data-state="failed"]').length, 1);
    assert.ok(body.querySelector(".katex"), "the real MathText still renders formulas");
    assert.equal(body.querySelectorAll("p figure, p .msc-richtext").length, 0);
    assert.ok(body.textContent?.includes("Compare the heights at the same input."));
    assert.equal(f.view.container.textContent?.includes("schemaVersion"), false);
    assert.equal(f.view.container.textContent?.includes("<diagram>"), false);
    assert.equal(f.view.container.textContent?.includes("</diagram>"), false);
  } finally { f.view.unmount(); }
});

test("missed-point and next-step shortcuts prefill readable prose instead of diagram JSON", async () => {
  const f = await fixture(JSON.stringify({ verdict: `Verdict prose.${valid}`, missed: [`Missing prose.${invalid}`],
    next: `Next prose.${valid}` }));
  try {
    await f.view.click(".msc-missed-item-actions button:first-child");
    assert.equal(f.input().value, copy.askAbout("Missing prose."));
    assert.equal(f.input().value.includes("schemaVersion"), false);
    assert.equal(f.input().value.includes("<diagram"), false);
    assert.equal(f.view.findAll(".msc-feedback-next .msc-btn-primary").length, 0);
    assert.equal((f.view.container.textContent || "").split("Verdict prose.").length - 1, 1);
    assert.deepEqual(f.requests, [], "prefilling must not submit a model request");
  } finally { f.view.unmount(); }
});

test("diagram-only summaries and shortcuts use sensible existing-copy fallbacks after removing protocol", async () => {
  const f = await fixture(JSON.stringify({ verdict: `Verdict prose.${valid}`, missed: [invalid], next: valid }));
  try {
    await f.view.click(".msc-missed-item-actions button:first-child");
    assert.equal(f.input().value, copy.askAbout(copy.nextFallback));
    assert.equal(f.input().value.includes("schemaVersion"), false);
    assert.equal(f.input().value.includes("<diagram"), false);
    await f.setFeedback(JSON.stringify({ verdict: valid, missed: [invalid], next: valid }));
    assert.equal(f.view.find(".msc-feedback-score").textContent, `—${copy.feedbackReady}`);
    assert.equal(f.view.findAll(".msc-feedback-verdict-media figure.msc-diagram").length, 1);
  } finally { f.view.unmount(); }
});

test("a failed initial-feedback card redraws through the existing follow-up action only while idle", async () => {
  const f = await fixture(JSON.stringify({ verdict: `Compare this.${invalid}` }));
  try {
    const selector = ".msc-feedback-verdict-media .msc-diagram-failed button";
    assert.equal(f.view.find(selector).textContent, diagramCopy.redraw);
    await f.view.click(selector);
    assert.deepEqual(f.requests, [diagramCopy.redrawRequest]);
    await f.setBusy(true);
    assert.equal(f.view.findAll(".msc-feedback-grid .msc-diagram-failed button").length, 0);
    assert.deepEqual(f.requests, [diagramCopy.redrawRequest]);
    await f.setBusy(false);
    await f.view.click(selector);
    assert.deepEqual(f.requests, [diagramCopy.redrawRequest, diagramCopy.redrawRequest]);
  } finally { f.view.unmount(); }
});

test("structured feedback without a verdict never displays the outer response JSON", async () => {
  const f = await fixture(JSON.stringify({ correct: [`A useful detail.${valid}`], missed: ["Check the sign."], next: "Try the next step." }));
  try {
    assert.equal(f.view.find(".msc-feedback-score").textContent, `—${copy.feedbackReady}`);
    assert.equal((f.view.container.textContent || "").split(copy.feedbackReady).length - 1, 1);
    assert.equal(f.view.container.textContent?.includes("schemaVersion"), false);
    assert.equal(f.view.container.textContent?.includes('"correct"'), false);
    assert.equal(f.view.findAll(".msc-feedback-grid figure.msc-diagram").length, 1);
  } finally { f.view.unmount(); }
});

test("Explain follow-up diagrams keep original and completed-supplement student roles while demoting unsupported expressions", async () => {
  const spec: PlotSpec = { schemaVersion: 1, type: "plot", title: "Compare the work", alt: "Compare the four expressions.", x: [0, 1],
    fns: [
      { expr: "(x-1)^2+3", label: "Original", role: "student" },
      { expr: "x^3", label: "Completed", role: "student" },
      { expr: "x^4", label: "Missing", role: "student" },
      { expr: "x^5", label: "Interrupted", role: "student" },
    ] };
  const explanation = "I rewrote it as (x-1)^2+3.";
  const f = await fixture(JSON.stringify({ verdict: "Check the changes." }), {
    explainText: explanation,
    explainRevisionHistory: [
      { schemaVersion: 1, id: "complete", explanationMessageId: "original", text: explanation, feedback: "Check the changes.",
        annotations: [], createdAt: "2026-10-08T00:00:00Z", supplement: "I also compared x^3." },
      { schemaVersion: 1, id: "interrupted", explanationMessageId: "original", text: explanation, feedback: "", status: "incomplete",
        annotations: [], createdAt: "2026-10-08T00:01:00Z", supplement: "I might compare x^5." },
    ],
    explainMessages: [
      { id: "redraw", role: "user", displayText: "Please redraw the comparison." },
      { id: "live", role: "assistant", displayText: `Compare again.<diagram>${JSON.stringify(spec)}</diagram>` },
      { id: "restore", role: "user", displayText: "Keep the same comparison." },
      { id: "persisted", role: "assistant", displayText: "Compare again.", diagrams: [{ at: 14, spec }] },
    ],
  });
  try {
    const cards = f.view.findAll(".msc-explain-transcript figure.msc-diagram");
    assert.equal(cards.length, 2, "both live markers and persisted placements render");
    for (const card of cards) {
      const roles = Array.from(card.querySelectorAll(".msc-diagram-legend span"), item => [item.textContent, item.getAttribute("data-role")]);
      assert.deepEqual(roles, [["Original", "student"], ["Completed", "student"], ["Missing", "given"], ["Interrupted", "given"]]);
      assert.equal(card.querySelectorAll('path[stroke="var(--pen)"]').length, 2, "only supported student expressions render blue");
    }
  } finally { f.view.unmount(); }
});
