import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/review/reviewCardSource.css", import.meta.url), "utf8");

test("复习来源弹层与对话框 max-height 基于 dvh（含安全区）", () => {
  assert.match(css, /\.msc-review-source-layer\s*\{[\s\S]*?max-height:\s*100dvh/);
  assert.match(css, /\.msc-review-source-dialog\s*\{[\s\S]*?max-height:[\s\S]*?100dvh/);
  assert.match(css, /\.msc-review-source-scroll\s*\{[\s\S]*?max-height:\s*calc\(100dvh/);
});
