import test from "node:test";
import assert from "node:assert/strict";
import React, { act, useState } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

const vite = await createServer({ cacheDir: "node_modules/.vite-review-source", server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: SourceDialog } = await vite.ssrLoadModule("/src/review/ReviewCardSourceDialog.tsx");
const { resolveReviewCardSource } = await vite.ssrLoadModule("/src/review/reviewCardSource.ts");
const { reviewCardSourceCopy: copy } = await vite.ssrLoadModule("/src/copy/reviewCardSource.ts");
test.after(() => vite.close());
Object.defineProperty(window.HTMLElement.prototype, "scrollTo", { configurable: true, value() {} });

const messages: Record<string, unknown>[] = [{ id: "msg-100-question", role: "user", displayText: "Original question" }];
for (let index = 1; index <= 30; index += 1) {
  messages.push({ id: `msg-100-prompt-${index}`, role: "assistant", displayText: `Prompt ${index}` });
  messages.push({ id: `msg-100-answer-${index}`, role: "user", displayText: `My complete answer ${index}` });
}
const session = { id: "session-1", ownerId: "owner-a", historyType: "solve", createdAt: "2026-10-12T00:00:00.000Z", messages };

test("source dialog unfolds and highlights the exact old student message, then returns focus on Escape", async () => {
  const source = resolveReviewCardSource({ historySessionId: session.id, sourceMessageId: "msg-100-answer-25" }, [], [session]);
  function Harness() {
    const [open, setOpen] = useState(false);
    return React.createElement("div", { className: "msc-app" },
      React.createElement("button", { id: "source-trigger", onClick: () => setOpen(true) }, "Open original"),
      open && React.createElement(SourceDialog, { source, ownerId: "owner-a", onClose: () => setOpen(false) }));
  }
  const h = await mount(() => React.createElement(Harness));
  try {
    (h.find("#source-trigger") as HTMLElement).focus();
    await h.click("#source-trigger");
    await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 40)); });
    const target = h.find('[data-review-source-message-id="msg-100-answer-25"]');
    assert.equal(target.textContent, "My complete answer 25");
    assert.ok(target.classList.contains("msc-review-source-target"));
    assert.ok(h.find('[role="dialog"]').contains(window.document.activeElement));
    assert.equal(h.findAll(".msc-review-score-actions").length, 0);
    await act(async () => { window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    assert.equal(window.document.querySelector('.msc-review-source-dialog'), null);
    assert.equal(window.document.activeElement?.id, "source-trigger");
  } finally { h.unmount(); }
});

test("switching accounts removes source content and closes it without showing the previous owner's data", async () => {
  const source = resolveReviewCardSource({ historySessionId: session.id }, [], [session]);
  let ownerId = "owner-a";
  let closes = 0;
  const h = await mount(() => React.createElement(SourceDialog, { source, ownerId, onClose: () => { closes += 1; } }));
  try {
    assert.match(window.document.body.textContent || "", /Original question/);
    ownerId = "owner-b";
    await h.rerender();
    assert.equal(window.document.querySelector('.msc-review-source-dialog'), null);
    assert.equal(closes, 1);
  } finally { h.unmount(); }
});

test("missing, summary and missing-message states give distinct truthful explanations", async () => {
  for (const [source, expected] of [
    [{ status: "unlinked" }, copy.unlinked],
    [{ status: "missing" }, copy.missing],
    [{ status: "summary", session }, copy.summary],
    [{ status: "available", session, targetMissing: true }, copy.targetMissing],
  ] as const) {
    const h = await mount(() => React.createElement(SourceDialog, { source, ownerId: "owner-a", onClose() {} }));
    try { assert.equal(h.find('.msc-review-source-status').textContent, expected); }
    finally { h.unmount(); }
  }
});

test("reduced motion keeps source positioning instant and the exact message available", async () => {
  const previous = window.matchMedia;
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
  const source = resolveReviewCardSource({ historySessionId: session.id, sourceMessageId: "msg-100-prompt-25" }, [], [session]);
  const h = await mount(() => React.createElement(SourceDialog, { source, ownerId: "owner-a", onClose() {} }));
  try {
    await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 40)); });
    assert.equal(h.find('[data-review-source-message-id="msg-100-prompt-25"]').textContent, "Prompt 25");
    assert.equal(h.findAll('.msc-student-enter, .msc-answer-enter').length, 0);
  } finally {
    h.unmount();
    Object.defineProperty(window, "matchMedia", { configurable: true, value: previous });
  }
});

test("legacy internal reply blocks and malformed messages do not leak or crash the read-only source", async () => {
  const historical = { ...session, messages: [null, 42, { invalid: true }, messages[0],
    { id: "msg-100-old", role: "assistant", displayText: 'Visible old reply\n<node-evaluation>{"secret":"internal-only"}</node-evaluation>' }] };
  const source = resolveReviewCardSource({ historySessionId: session.id }, [], [historical]);
  const h = await mount(() => React.createElement(SourceDialog, { source, ownerId: "owner-a", onClose() {} }));
  try {
    assert.match(h.find('.msc-review-source-scroll').textContent || "", /Visible old reply/);
    assert.doesNotMatch(h.find('.msc-review-source-scroll').textContent || "", /secret|internal-only|node-evaluation/);
  } finally { h.unmount(); }
});
