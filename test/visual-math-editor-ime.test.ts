import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: VisualMathEditor } = await vite.ssrLoadModule("/src/ui/VisualMathEditor.tsx");
test.after(() => vite.close());

function press(target: Element, init: { isComposing?: boolean; keyCode?: number }) {
  const event = new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

test("Enter during IME composition never opens the formula editor or is prevented; plain Enter beside a formula still opens it", async () => {
  const view = await mount(() => React.createElement(VisualMathEditor, { value: "前文 $x^2$ 后文", onChange() {} }));
  try {
    const editor = view.find(".msc-visual-math-editor");
    const token = editor.querySelector("[data-wam-math-source]");
    assert.ok(token, "formula token rendered");
    const place = () => {
      const selection = window.getSelection()!;
      const range = document.createRange();
      range.setStartAfter(token!);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    };
    place();
    for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
      let event!: Event;
      await act(async () => { event = press(editor, init); });
      assert.equal(event.defaultPrevented, false, JSON.stringify(init));
      assert.equal(view.findAll(".msc-visual-math-formula-editor").length, 0, JSON.stringify(init));
    }
    let plain!: Event;
    await act(async () => { plain = press(editor, {}); });
    assert.equal(plain.defaultPrevented, true);
    assert.equal(view.findAll(".msc-visual-math-formula-editor").length, 1);
  } finally { view.unmount(); }
});
