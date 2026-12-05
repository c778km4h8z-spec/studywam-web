import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/auth/cover.css", import.meta.url), "utf8");

test("登录封面焦点用手写环并带快速过渡", () => {
  assert.match(css, /\.swam-cover :is\(button, input, select, textarea, summary\):focus-visible[\s\S]*?outline: var\(--focus\)/);
  assert.match(css, /transition: outline-color var\(--dur-fast\) var\(--ease\)/);
  assert.doesNotMatch(css, /\.swam-cover button:focus-visible[\s\S]*var\(--zhu\)/);
});
