import test from "node:test";
import assert from "node:assert/strict";
import { isImeComposingKey, isSubmitEnter } from "../src/ui/imeKeyboard.ts";

const enter = (overrides: { shiftKey?: boolean; keyCode?: number; isComposing?: boolean } = {}) => ({
  key: "Enter",
  shiftKey: overrides.shiftKey ?? false,
  keyCode: overrides.keyCode ?? 13,
  nativeEvent: { isComposing: overrides.isComposing ?? false },
});

test("普通回车提交", () => {
  assert.equal(isSubmitEnter(enter()), true);
});

test("Shift+Enter 换行，不提交", () => {
  assert.equal(isSubmitEnter(enter({ shiftKey: true })), false);
});

test("输入法拼字中的回车不提交", () => {
  assert.equal(isSubmitEnter(enter({ isComposing: true, keyCode: 229 })), false);
});

test("Safari 选字上屏：isComposing 已为 false 但 keyCode 仍是 229，不提交", () => {
  const event = enter({ isComposing: false, keyCode: 229 });
  assert.equal(isImeComposingKey(event), true);
  assert.equal(isSubmitEnter(event), false);
});

test("非回车键不算提交", () => {
  assert.equal(isSubmitEnter({ key: "a", keyCode: 65, nativeEvent: { isComposing: false } }), false);
});

test("拼字中的 Escape 也视为输入法按键", () => {
  assert.equal(isImeComposingKey({ key: "Escape", keyCode: 229, nativeEvent: {} }), true);
  assert.equal(isImeComposingKey({ key: "Escape", keyCode: 27, nativeEvent: {} }), false);
});
