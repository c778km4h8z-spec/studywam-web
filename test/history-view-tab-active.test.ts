import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("历史视图切换标签按下缩小", () => {
  assert.match(css, /\.msc-history-view-tab:not\(:disabled\):active[\s\S]*?transform: scale\(var\(--press-scale\)\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.msc-history-view-tab:not\(:disabled\):active[\s\S]*?transform: none/);
  assert.match(css, /\.msc-history-view-tab\.active \{[\s\S]*?background: var\(--vellum\)/);
  assert.match(css, /\.msc-history-view-tab\.active \{[\s\S]*?color: var\(--ink\)/);
});
