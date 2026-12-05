import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { createLazyVisualMathEditor } = await vite.ssrLoadModule("/src/ui/LazyVisualMathEditor.tsx");
test.after(() => vite.close());

type Props = { value: string; autoFocus?: boolean };
const Ready = ({ value, autoFocus }: Props) => React.createElement("div", { "data-ready": true, "data-autofocus": String(autoFocus) }, value);
function deferred() {
  let resolve!: (module: { default: typeof Ready }) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<{ default: typeof Ready }>((ok, no) => { resolve = ok; reject = no; });
  return { promise, resolve, reject };
}

test("loading remains editable; focused selection survives load; blur upgrades latest value without focus theft", async () => {
  const pending = deferred();
  const Editor = createLazyVisualMathEditor(() => pending.promise);
  function Probe() {
    const [value, onChange] = React.useState("原题 abc");
    return React.createElement(Editor, { id: "question", ariaLabel: "题目", value, onChange, autoFocus: true });
  }
  const view = await mount(() => React.createElement(Probe));
  try {
    const input = view.find("textarea") as HTMLTextAreaElement;
    assert.equal(document.activeElement, input);
    assert.equal(input.id, "question");
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(input, "中文题 xyz");
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
      input.setSelectionRange(2, 4);
      pending.resolve({ default: Ready });
    });
    assert.equal(view.find("textarea"), input);
    assert.equal(input.value, "中文题 xyz");
    assert.equal(input.selectionStart, 2);
    assert.equal(input.selectionEnd, 4);
    await act(async () => input.blur());
    assert.equal(view.find("[data-ready]").textContent, "中文题 xyz");
    assert.equal(view.find("[data-ready]").getAttribute("data-autofocus"), "false");
    assert.notEqual(document.activeElement, view.find("[data-ready]"));
  } finally { view.unmount(); }
});

test("composition spanning blur is never replaced until compositionend", async () => {
  const pending = deferred();
  const Editor = createLazyVisualMathEditor(() => pending.promise);
  const view = await mount(() => React.createElement(Editor, { value: "中文", onChange() {}, autoFocus: true }));
  try {
    const input = view.find("textarea") as HTMLTextAreaElement;
    await act(async () => {
      input.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true }));
      pending.resolve({ default: Ready });
    });
    await act(async () => input.blur());
    assert.equal(view.find("textarea"), input);
    await act(async () => input.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true })));
    assert.equal(view.find("[data-ready]").textContent, "中文");
  } finally { view.unmount(); }
});

test("an unfocused fallback upgrades when ready", async () => {
  const pending = deferred();
  const Editor = createLazyVisualMathEditor(() => pending.promise);
  const view = await mount(() => React.createElement(Editor, { value: "x²", onChange() {} }));
  try {
    await act(async () => pending.resolve({ default: Ready }));
    assert.equal(view.find("[data-ready]").textContent, "x²");
  } finally { view.unmount(); }
});

test("failed loading retains the same textarea and live controlled contents", async () => {
  const pending = deferred();
  const Editor = createLazyVisualMathEditor(() => pending.promise);
  let value = "原题";
  const view = await mount(() => React.createElement(Editor, { value, onChange() {}, disabled: true, placeholder: "提示", ariaLabel: "题目" }));
  const original = console.error;
  const errors: unknown[][] = [];
  try {
    const input = view.find("textarea") as HTMLTextAreaElement;
    console.error = (...args: unknown[]) => { errors.push(args); };
    await act(async () => pending.reject(new Error("offline")));
    value = "更新后的题目";
    await view.rerender();
    assert.equal(view.find("textarea"), input);
    assert.equal(input.value, value);
    assert.equal(input.disabled, true);
    assert.equal(input.placeholder, "提示");
    assert.equal(errors.length, 1);
  } finally { console.error = original; view.unmount(); }
});

test("unmounted load does not update a later editor instance", async () => {
  const pending = deferred();
  const Editor = createLazyVisualMathEditor(() => pending.promise);
  const view = await mount(() => React.createElement(Editor, { value: "旧题", onChange() {} }));
  view.unmount();
  await act(async () => pending.resolve({ default: Ready }));
  assert.equal(document.querySelector("[data-ready]"), null);
});
