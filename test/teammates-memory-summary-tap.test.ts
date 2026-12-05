import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammates.css", import.meta.url), "utf8");

test("队友记忆折叠摘要至少 tap 高度", () => {
  assert.match(css, /\.msc-teammates-memory summary \{ cursor: pointer; min-height: var\(--tap\); \}/);
  assert.doesNotMatch(css, /min-height: 32px;/);
});
