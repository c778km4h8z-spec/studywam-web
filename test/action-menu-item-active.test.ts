import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/ui/actionMenu.css", import.meta.url), "utf8");

test("操作菜单项按下缩小", () => {
  assert.match(css, /\.msc-action-menu-item:not\(:disabled\):active[\s\S]*?transform: scale\(var\(--press-scale-soft\)\)/);
  assert.match(css, /\.msc-action-menu-cancel:not\(:disabled\):active[\s\S]*?transform: scale\(var\(--press-scale-soft\)\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.msc-action-menu-cancel:not\(:disabled\):active[\s\S]*?transform: none/);
});
