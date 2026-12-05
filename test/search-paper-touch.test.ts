import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/search/search.css", import.meta.url), "utf8");

test("搜索面板间距与按下态", () => {
  assert.match(css, /\.msc-search-panel[\s\S]*?gap:\s*12px/);
  assert.match(css, /\.msc-search-toggle:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
