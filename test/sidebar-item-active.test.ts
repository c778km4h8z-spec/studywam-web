import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/desktop-shell.css", import.meta.url), "utf8");

test("桌面侧栏主导航按下缩放", () => {
  assert.match(css, /\.msc-sidebar-item:not\(:disabled\):active \{ transform: scale\(var\(--press-scale\)\); \}/);
});
