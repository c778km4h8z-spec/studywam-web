import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/explain/paperExplain.css", import.meta.url), "utf8");

test("讲题草稿区间距与按下态", () => {
  assert.match(css, /\.is-drafting \.msc-explain-draft-grid[\s\S]*?gap:\s*16px/);
  assert.match(css, /\.is-drafting[\s\S]*?:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
