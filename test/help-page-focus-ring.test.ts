import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/help/help.css", import.meta.url), "utf8");

test("帮助正文链接与 FAQ 用手写焦点环", () => {
  assert.match(css, /\.help-page :is\(a, summary\):focus-visible \{ outline: var\(--focus\); outline-offset: var\(--focus-offset\); \}/);
  assert.doesNotMatch(css, /\.help-page :is\(a, summary\):focus-visible \{ outline: 2px solid var\(--ink\)/);
});
