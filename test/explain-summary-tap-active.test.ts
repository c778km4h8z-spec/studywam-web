import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/explain/contextualExplain.css", import.meta.url), "utf8");

test("讲题折叠摘要至少 tap 高度并有按下态", () => {
  assert.match(css, /\.msc-explain-context-reference summary \{[\s\S]*?min-height: var\(--tap\)/);
  assert.match(css, /\.msc-explain-math-preview summary,[\s\S]*?min-height: var\(--tap\)/);
  assert.match(css, /\.msc-explain-context-reference summary:active[\s\S]*?transform: scale\(var\(--press-scale\)\)/);
});
