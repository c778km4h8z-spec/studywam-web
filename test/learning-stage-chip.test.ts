import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/account/learning-stage.css", import.meta.url), "utf8");

test("学习阶段芯片选中态与按下反馈", () => {
  assert.match(css, /\.learning-stage-options label:has\(input:checked\)[\s\S]*?border-color:\s*var\(--zhu\)/);
  assert.match(css, /\.learning-stage-options label:active[\s\S]*?scale\(var\(--press-scale-soft\)\)/);
});
