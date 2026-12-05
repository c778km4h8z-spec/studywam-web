import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammates.css", import.meta.url), "utf8");

test("队友输入框聚焦描边带 dur-fast 过渡", () => {
  assert.match(css, /\.msc-teammates-composer \{[\s\S]*transition: border-color var\(--dur-fast\) var\(--ease\)/);
  assert.match(css, /\.msc-teammates-composer:focus-within \{ border-color: var\(--ink\); \}/);
});
