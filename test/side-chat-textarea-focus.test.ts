import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/sideChat/sideChat.css", import.meta.url), "utf8");

test("侧聊输入框焦点环与全局输入一致", () => {
  assert.match(css, /\.msc-side-chat textarea:focus-visible \{[^}]*outline: var\(--focus\)/);
  assert.match(css, /\.msc-side-chat textarea:focus-visible \{[^}]*outline-offset: var\(--focus-offset\)/);
});
