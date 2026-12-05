import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const desktop = readFileSync(new URL("../src/desktop-shell.css", import.meta.url), "utf8");

test("矮视口桌面侧栏收紧品牌与导航间距", () => {
  assert.match(
    desktop,
    /@media \(min-width: 1024px\)[\s\S]*@media \(max-height: 900px\)[\s\S]*?\.msc-desktop-sidebar\s*\{[\s\S]*?gap:\s*12px/,
  );
  assert.match(desktop, /\.msc-sidebar-brand svg[\s\S]*?width:\s*118px/);
});
