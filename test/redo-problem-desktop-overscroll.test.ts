import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("宽屏重做题目区滚动链不外传", () => {
  assert.match(css, /\.msc-redo-problem-desktop \{[\s\S]*?overflow-y: auto;[\s\S]*?overscroll-behavior: contain/);
});
