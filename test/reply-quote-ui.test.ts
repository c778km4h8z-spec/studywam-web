import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import { selectedReplyEnabled } from "../shared/runtimeFlags.ts";
import type { useReplyQuote as UseReplyQuote } from "../src/replyQuote/useReplyQuote.ts";

const previousFlag = process.env.VITE_SELECTED_REPLY_ENABLED;
process.env.VITE_SELECTED_REPLY_ENABLED = "true";
const enabledVite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
delete process.env.VITE_SELECTED_REPLY_ENABLED;
const disabledVite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
if (previousFlag !== undefined) process.env.VITE_SELECTED_REPLY_ENABLED = previousFlag;
const enabledHook = await enabledVite.ssrLoadModule("/src/replyQuote/useReplyQuote.ts");
const enabledUI = await enabledVite.ssrLoadModule("/src/replyQuote/ReplyQuote.tsx");
const disabledHook = await disabledVite.ssrLoadModule("/src/replyQuote/useReplyQuote.ts");
const disabledUI = await disabledVite.ssrLoadModule("/src/replyQuote/ReplyQuote.tsx");
test.after(async () => { await enabledVite.close(); await disabledVite.close(); });

type QuoteApi = ReturnType<typeof UseReplyQuote>;

async function harness(enabled = true, grouped = false) {
  const hook = enabled ? enabledHook : disabledHook;
  const ui = enabled ? enabledUI : disabledUI;
  const state = {
    ownerId: "account-a", sessionId: "session-a", busy: false, prepared: 0, showSecond: true, reversed: false,
    messages: [{ id: "user-1", role: "user", displayText: "Question" }, { id: "answer-1", role: "assistant", displayText: "Pick this sentence. Other sentence!" }] as unknown[],
  };
  if (grouped) state.messages.push({ id: "answer-2", role: "assistant", displayText: "Other reply should stay separate." });
  let api: QuoteApi;
  function Harness() {
    api = hook.useReplyQuote({ ...state, onPrepare: () => { state.prepared++; } });
    const regions = [
      { id: "first", content: React.createElement("p", null, "First region without punctuation") },
      ...(state.showSecond ? [{ id: "second", content: React.createElement("p", null, "Second region ends here.") }] : []),
      { id: "formula", content: React.createElement("p", null, "Before ", React.createElement("span", { className: "katex" }, "fake math"), " after formula.") },
    ];
    if (state.reversed) regions.reverse();
    return React.createElement(ui.ReplyQuoteProvider, { value: api.context },
      grouped ? React.createElement(React.Fragment, null,
        React.createElement(ui.ReplyQuoteActions, { messageId: "answer-1" }),
        ...regions.map(region => React.createElement(ui.ReplyQuoteBody, { key: region.id, messageId: "answer-1", showMenu: false }, region.content)),
        React.createElement(ui.ReplyQuoteBody, { messageId: "answer-2", showMenu: false }, React.createElement("p", null, "Other reply should stay separate.")),
      ) : React.createElement(ui.ReplyQuoteBody, { messageId: "answer-1" },
        React.createElement("p", null, "Pick ", React.createElement("strong", null, "this sentence"), ". Other sentence!")),
      React.createElement(ui.ReplyQuotePreview, { quote: api.quote, onRemove: api.remove, status: api.status }),
    );
  }
  const view = await mount(() => React.createElement(Harness));
  return { state, view, get api() { return api!; } };
}

async function selectText(body: Element, textNode: Node, start: number, end: number) {
  const range = document.createRange();
  range.setStart(textNode, start); range.setEnd(textNode, end);
  await act(async () => {
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    document.dispatchEvent(new window.Event("selectionchange"));
  });
  assert.ok(body.contains(textNode));
}

test("selected reply opt-in accepts only the exact configured string", () => {
  for (const flag of [undefined, false, true, "TRUE", " true", "false", 1]) assert.equal(selectedReplyEnabled({ VITE_SELECTED_REPLY_ENABLED: flag }), false);
  assert.equal(selectedReplyEnabled({ VITE_SELECTED_REPLY_ENABLED: "true" }), true);
});

test("disabled reply quoting preserves children and does not react to native selection", async () => {
  const h = await harness(false);
  try {
    assert.equal(h.api.enabled, false);
    assert.equal(h.view.findAll("[data-reply-quote-body]").length, 0);
    assert.equal(h.view.findAll("button").length, 0);
    const paragraph = h.view.find("p");
    await selectText(paragraph, paragraph.firstChild!, 0, 4);
    assert.equal(h.api.context.candidate, null);
    assert.equal(h.api.quote, null);
    assert.equal(h.state.prepared, 0);
  } finally { h.view.unmount(); }
});

test("native selection only opens an action; accepting preserves selection and prepares a draft", async () => {
  const h = await harness();
  try {
    const body = h.view.find("[data-reply-quote-body]");
    await selectText(body, body.querySelector("strong")!.firstChild!, 0, 13);
    assert.equal(h.api.quote, null);
    assert.equal(h.state.prepared, 0);
    const button = h.view.find(".msc-reply-quote-selection-button");
    await act(async () => {
      const down = new window.MouseEvent("mousedown", { bubbles: true, cancelable: true });
      button.dispatchEvent(down);
      assert.equal(down.defaultPrevented, true);
    });
    assert.equal(document.getSelection()!.toString(), "this sentence");
    await h.view.click(".msc-reply-quote-selection-button");
    assert.equal((h.api as QuoteApi).quote?.text, "this sentence");
    assert.equal(h.state.prepared, 1);
    assert.equal(h.view.find(".msc-reply-quote-text").textContent, "this sentence");
    await act(async () => { assert.equal(h.api.prepareSend("") , null); });
    const result: { prepared: ReturnType<QuoteApi["prepareSend"]> } = { prepared: null };
    await act(async () => { result.prepared = h.api.prepareSend("Why?"); });
    assert.deepEqual(result.prepared!.reference, { sessionId: "session-a", messageId: "answer-1", ordinal: 1, text: "this sentence" });
    assert.ok(result.prepared!.displayText.includes("Why?"));
    assert.equal((h.api as QuoteApi).quote?.text, "this sentence", "preparing does not clear or send the draft");
    await act(async () => h.api.didSend());
    assert.equal(h.api.quote, null);
  } finally { h.view.unmount(); }
});

test("copy and contextmenu keep native behavior and never confirm a quote", async () => {
  const h = await harness();
  try {
    const body = h.view.find("[data-reply-quote-body]");
    await selectText(body, body.querySelector("strong")!.firstChild!, 0, 4);
    for (const name of ["copy", "contextmenu", "touchstart"]) {
      const event = new window.Event(name, { bubbles: true, cancelable: true });
      await act(async () => body.dispatchEvent(event));
      assert.equal(event.defaultPrevented, false);
    }
    assert.equal(document.getSelection()!.toString(), "this");
    assert.equal(h.api.quote, null);
    assert.equal(h.state.prepared, 0);
  } finally { h.view.unmount(); }
});

test("selection action portals above the transcript and a normal click only creates its draft", async () => {
  const h = await harness();
  try {
    const body = h.view.find("[data-reply-quote-body]");
    await selectText(body, body.querySelector("strong")!.firstChild!, 0, 13);
    const action = h.view.find(".msc-reply-quote-selection-button");
    assert.equal(action.parentElement, document.body, "the action escapes transcript animation stacking contexts");
    assert.equal(h.view.container.contains(action), false);
    assert.equal(h.api.quote, null);
    assert.equal(h.state.prepared, 0);
    await h.view.click(".msc-reply-quote-selection-button");
    assert.equal((h.api as QuoteApi).quote?.text, "this sentence");
    assert.equal(h.state.prepared, 1);
    assert.equal(h.view.findAll(".msc-reply-quote-selection-button").length, 0);
    assert.equal(h.view.find(".msc-reply-quote-text").textContent, "this sentence");
  } finally { h.view.unmount(); }
});

test("remove then reselect keeps the status node stable until quote confirmation or send", async () => {
  const h = await harness();
  try {
    const body = h.view.find("[data-reply-quote-body]");
    const text = body.querySelector("strong")!.firstChild!;
    await selectText(body, text, 0, 4);
    await h.view.click(".msc-reply-quote-selection-button");
    const addedStatus = h.api.status;
    await h.view.click(".msc-reply-quote-remove");
    const removedStatus = h.api.status;
    assert.notEqual(removedStatus, addedStatus);
    const statusNode = h.view.find(".msc-reply-quote-status");
    await selectText(body, text, 0, 13);
    assert.equal(h.api.status, removedStatus, "selection does not remove the status row and change composer height");
    assert.equal(h.view.find(".msc-reply-quote-status"), statusNode);
    assert.equal(h.api.context.candidate?.text, "this sentence");
    assert.ok(h.view.find(".msc-reply-quote-selection-button"));
    await h.view.click(".msc-reply-quote-selection-button");
    assert.equal((h.api as QuoteApi).quote?.text, "this sentence");
    assert.equal(h.api.status, addedStatus);
    await act(async () => h.api.didSend());
    assert.equal(h.api.status, "");
    assert.equal(h.api.quote, null);
    assert.equal(h.view.findAll(".msc-reply-quote-status").length, 0);
  } finally { h.view.unmount(); }
});

test("selection disappearance, Escape, resize, scroll and background clear only candidates", async () => {
  const h = await harness();
  const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
  try {
    const body = h.view.find("[data-reply-quote-body]");
    const text = body.querySelector("strong")!.firstChild!;
    for (const event of ["Escape", "resize", "scroll", "background", "empty"]) {
      await selectText(body, text, 0, 4);
      assert.ok(h.api.context.candidate);
      await act(async () => {
        if (event === "Escape") document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        else if (event === "background") {
          Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
          document.dispatchEvent(new window.Event("visibilitychange"));
        } else if (event === "empty") { document.getSelection()!.removeAllRanges(); document.dispatchEvent(new window.Event("selectionchange")); }
        else window.dispatchEvent(new window.Event(event));
      });
      assert.equal(h.api.context.candidate, null);
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    }
    await act(async () => h.api.context.accept("answer-1", "this sentence"));
    await act(async () => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new window.Event("visibilitychange"));
    });
    assert.equal(h.api.quote?.text, "this sentence");
    await h.view.click(".msc-reply-quote-remove");
    assert.equal(h.api.quote, null);
  } finally {
    if (visibility) Object.defineProperty(document, "visibilityState", visibility);
    else Reflect.deleteProperty(document, "visibilityState");
    h.view.unmount();
  }
});

test("account, session and source changes invalidate drafts even if source IDs are reused", async () => {
  for (const change of ["owner", "session", "text", "diagram", "duplicate", "deleted"] as const) {
    const h = await harness();
    try {
      await act(async () => h.api.context.accept("answer-1", "this sentence"));
      assert.ok(h.api.quote);
      if (change === "owner") h.state.ownerId = "account-b";
      if (change === "session") h.state.sessionId = "session-b";
      if (change === "text") h.state.messages[1] = { id: "answer-1", role: "assistant", displayText: "Changed reply" };
      if (change === "diagram") h.state.messages[1] = { ...(h.state.messages[1] as object), diagrams: [{ id: "new-diagram" }] };
      if (change === "duplicate") h.state.messages.push({ id: "answer-1", role: "user", displayText: "Duplicate" });
      if (change === "deleted") h.state.messages = h.state.messages.slice(0, 1);
      await h.view.rerender();
      assert.equal(h.api.quote, null, change);
      await act(async () => { assert.equal(h.api.prepareSend("Why?"), null); });
      assert.equal(h.view.findAll(".msc-reply-quote-preview").length, 0);
    } finally { h.view.unmount(); }
  }
});

test("new array identity preserves candidates and old account callbacks cannot quote into the new account", async () => {
  const h = await harness();
  try {
    const body = h.view.find("[data-reply-quote-body]");
    await selectText(body, body.querySelector("strong")!.firstChild!, 0, 4);
    const candidate = h.api.context.candidate!;
    const oldAccept = h.api.context.accept;
    h.state.messages = [...h.state.messages];
    await h.view.rerender();
    assert.equal(h.api.context.candidate?.text, "this");
    h.state.ownerId = "account-b";
    await h.view.rerender();
    let accepted = true;
    await act(async () => { accepted = oldAccept(candidate.messageId, candidate.text, candidate.sourceVersion, JSON.stringify([candidate.ownerId, candidate.sessionId])); });
    assert.equal(accepted, false);
    assert.equal(h.api.quote, null);
    assert.equal(h.state.prepared, 0);
  } finally { h.view.unmount(); }
});

test("busy replies reject actions and preparing a quoted send without changing the saved source", async () => {
  const h = await harness();
  try {
    const original = structuredClone(h.state.messages);
    await act(async () => h.api.context.accept("answer-1", "this sentence"));
    h.state.busy = true;
    await h.view.rerender();
    await act(async () => {
      assert.equal(h.api.context.accept("answer-1", "Other sentence!"), false);
      assert.equal(h.api.prepareSend("Why?"), null);
    });
    assert.equal(h.api.quote?.text, "this sentence");
    assert.deepEqual(h.state.messages, original);
    await h.view.click(".msc-reply-quote-menu-trigger");
    assert.equal((h.view.find('[role="menuitem"]') as HTMLButtonElement).disabled, true);
  } finally { h.view.unmount(); }
});

test("whole-sentence menu supports keyboard focus, Escape and complete-sentence drafts", async () => {
  const h = await harness();
  try {
    await h.view.click(".msc-reply-quote-menu-trigger");
    assert.equal(document.activeElement, h.view.find('[role="menuitem"]'));
    await h.view.click('[role="menuitem"]');
    const dialog = h.view.find('[role="dialog"]');
    assert.equal(dialog.getAttribute("aria-modal"), "true");
    assert.deepEqual(h.view.findAll(".msc-reply-quote-sentence").map(node => node.textContent), ["Pick this sentence.", "Other sentence!"]);
    assert.equal(document.activeElement, h.view.find(".msc-reply-quote-sentence"));
    await act(async () => document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    assert.equal(h.view.findAll('[role="dialog"]').length, 0);
    assert.equal(document.activeElement, h.view.find(".msc-reply-quote-menu-trigger"));
    await h.view.click(".msc-reply-quote-menu-trigger");
    await h.view.click('[role="menuitem"]');
    await h.view.click(".msc-reply-quote-sentence");
    assert.equal(h.api.quote?.text, "Pick this sentence.");
    assert.equal(h.state.prepared, 1);
    assert.equal(h.view.findAll('[role="dialog"]').length, 0);
  } finally { h.view.unmount(); }
});

test("one shared reply menu lists each visible region separately in DOM order", async () => {
  const h = await harness(true, true);
  try {
    assert.equal(h.view.findAll("[data-reply-quote-body]").length, 4);
    assert.equal(h.view.findAll(".msc-reply-quote-menu-trigger").length, 1);
    assert.equal(h.api.context.getBodies("answer-1").length, 3);
    await h.view.click(".msc-reply-quote-menu-trigger");
    await h.view.click('[role="menuitem"]');
    assert.deepEqual(h.view.findAll(".msc-reply-quote-sentence").map(node => node.textContent), ["First region without punctuation", "Second region ends here."]);
    await h.view.click(".msc-reply-quote-sentence-cancel");
    h.state.reversed = true;
    await h.view.rerender();
    await h.view.click(".msc-reply-quote-menu-trigger");
    await h.view.click('[role="menuitem"]');
    assert.deepEqual(h.view.findAll(".msc-reply-quote-sentence").map(node => node.textContent), ["Second region ends here.", "First region without punctuation"]);
    await h.view.click(".msc-reply-quote-sentence");
    assert.equal(h.api.quote?.text, "Second region ends here.");
    assert.equal(h.api.quote?.ordinal, 1);
    assert.equal(h.state.prepared, 1);
  } finally { h.view.unmount(); }
});

test("selection-only regions still accept manual fragments and reject cross-region selections", async () => {
  const h = await harness(true, true);
  try {
    const bodies = h.api.context.getBodies("answer-1");
    const firstText = bodies[0].querySelector("p")!.firstChild!;
    const secondText = bodies[1].querySelector("p")!.firstChild!;
    const range = document.createRange();
    range.setStart(firstText, 0); range.setEnd(secondText, 6);
    await act(async () => {
      document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range);
      document.dispatchEvent(new window.Event("selectionchange"));
    });
    assert.equal(h.api.context.candidate, null);
    assert.equal(h.api.quote, null);
    await selectText(bodies[1], secondText, 0, 6);
    await h.view.click(".msc-reply-quote-selection-button");
    assert.equal((h.api as QuoteApi).quote?.text, "Second");
    assert.equal(h.state.prepared, 1);
    assert.equal(h.view.findAll(".msc-reply-quote-menu-trigger").length, 1);
  } finally { h.view.unmount(); }
});

test("shared sentence snapshots reject removed regions and close when the source changes", async () => {
  const h = await harness(true, true);
  try {
    await h.view.click(".msc-reply-quote-menu-trigger");
    await h.view.click('[role="menuitem"]');
    h.state.showSecond = false;
    await h.view.rerender();
    const removedSentence = h.view.findAll(".msc-reply-quote-sentence")[1];
    await act(async () => removedSentence.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true })));
    assert.equal(h.api.quote, null);
    assert.equal(h.state.prepared, 0);
    assert.ok(h.api.status);
    await h.view.click(".msc-reply-quote-menu-trigger");
    await h.view.click('[role="menuitem"]');
    assert.equal(h.view.findAll(".msc-reply-quote-sentence").length, 1);
    h.state.messages[1] = { id: "answer-1", role: "assistant", displayText: "Changed result" };
    await h.view.rerender();
    assert.equal(h.view.findAll('[role="dialog"]').length, 0);
    assert.equal(h.api.quote, null);
    assert.equal(h.state.prepared, 0);
  } finally { h.view.unmount(); }
});
