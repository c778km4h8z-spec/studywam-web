import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/explain/contextualExplain.css", import.meta.url), "utf8");

test("讲题原文批注编号不撑开行距", () => {
  const marker = css.match(/\.msc-explain-annotation-marker \{[\s\S]*?\}/)![0];
  assert.doesNotMatch(marker, /min-width: 46px/);
  assert.doesNotMatch(marker, /min-height: 46px/);
  assert.match(marker, /vertical-align: baseline/);
  assert.match(css, /\.msc-explain-annotation-marker::after \{[\s\S]*?inset: -14px -8px;/);
});
