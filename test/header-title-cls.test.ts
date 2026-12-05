import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const desktop = readFileSync(new URL("../src/desktop-shell.css", import.meta.url), "utf8");
const home = readFileSync(new URL("../src/home/home.css", import.meta.url), "utf8");

test("顶栏标题行与桌面页标题预留高度", () => {
  const block = desktop.slice(desktop.indexOf("@media (min-width: 1024px)"));
  assert.match(block, /\.msc-title-row\s*\{[\s\S]*?min-height:\s*44px/);
  assert.match(block, /\.msc-desktop-page-title\s*\{[\s\S]*?min-height:\s*calc\(22px \* 1\.2\)/);
  assert.match(home, /\.msc-header-pane-slot\s*\{[\s\S]*?min-height:\s*44px/);
});
