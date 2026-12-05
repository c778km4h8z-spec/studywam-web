import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/explain/contextualExplain.css", import.meta.url), "utf8");

test("讲题批注卡片有按下缩放", () => {
  assert.match(css, /\.msc-explain-annotation-card:active \{ transform: scale\(var\(--press-scale\)\); \}/);
});
