import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const desktop = readFileSync(new URL("../src/desktop-shell.css", import.meta.url), "utf8");
const block = desktop.slice(desktop.indexOf("@media (min-width: 1024px)"));

test("桌面侧栏滚动条预留 gutter 避免挤占文字宽度", () => {
  const sidebar = block.match(/\.msc-desktop-sidebar\s*\{([\s\S]*?)\n  \}/)?.[1] ?? "";
  assert.match(sidebar, /overflow-y:\s*auto/);
  assert.match(sidebar, /scrollbar-gutter:\s*stable/);
});
