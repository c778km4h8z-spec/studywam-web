import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/help/help.css", import.meta.url), "utf8");

test("侧栏帮助入口与主导航一致的点按与当前页样式", () => {
  assert.match(css, /\.help-sidebar-link:hover[\s\S]*?background: color-mix\(in oklab, var\(--ink\) 6%, transparent\)/);
  assert.match(css, /\.help-sidebar-link:active \{ transform: scale\(var\(--press-scale\)\); \}/);
  assert.match(css, /\.help-sidebar-link\[aria-current="page"\] \{ background: var\(--tab-active-bg\);/);
});
