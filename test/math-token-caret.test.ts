import test from "node:test";
import assert from "node:assert/strict";
import { window } from "./support-dom.ts";
import { mathTokenAtCaret } from "../src/ui/mathTokenCaret.ts";

test("光标紧挨公式时能找到它，用于键盘按回车打开已有公式", () => {
  const editor = window.document.createElement("div");
  editor.innerHTML = 'a <span data-wam-math-source="$x$" data-wam-math-index="0" contenteditable="false">x</span> b';
  window.document.body.appendChild(editor);
  const selection = window.getSelection()!;
  const place = (node: Node, offset: number) => { const range = window.document.createRange(); range.setStart(node, offset); range.collapse(true); selection.removeAllRanges(); selection.addRange(range); };
  const [before, token, after] = [...editor.childNodes];
  place(before, before.textContent!.length);
  assert.equal(mathTokenAtCaret(editor), token, "Caret just before the formula");
  place(after, 0);
  assert.equal(mathTokenAtCaret(editor), token, "Caret just after the formula");
  place(editor, 2);
  assert.equal(mathTokenAtCaret(editor), token);
  place(before, 0);
  assert.equal(mathTokenAtCaret(editor), null, "Away from the formula");
  editor.remove();
});
