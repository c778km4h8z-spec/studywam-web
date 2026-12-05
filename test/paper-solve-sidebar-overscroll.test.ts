import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/paper-solve.css", import.meta.url), "utf8");

test("做题页宽屏侧栏滚动链不外传", () => {
  assert.match(css, /\.paper-solve-sidebar \{[^}]*overscroll-behavior: contain/);
});
