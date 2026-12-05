import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/explain/explainCheckedMessage.css", import.meta.url), "utf8");

test("消息批注卡片有悬停与按下反馈", () => {
  assert.match(css, /\.msc-explain-checked \.msc-explain-annotation-card:hover/);
  assert.match(css, /\.msc-explain-checked \.msc-explain-annotation-card:active \{ transform: scale\(var\(--press-scale\)\); \}/);
  assert.match(css, /\.msc-explain-checked \.msc-explain-annotation-card\.is-active \.msc-annotation-index/);
});
