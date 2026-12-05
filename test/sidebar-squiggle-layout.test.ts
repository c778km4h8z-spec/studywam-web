import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const shell = readFileSync(new URL("../src/paper-shell.css", import.meta.url), "utf8");
const squiggle = readFileSync(new URL("../src/ui/Squiggle.tsx", import.meta.url), "utf8");
const appShell = readFileSync(new URL("../src/app/AppShell.tsx", import.meta.url), "utf8");

test("主导航 Squiggle 绝对定位且标签预留下沿槽位", () => {
  assert.match(shell, /\.msc-sidebar-label > \.paper-squiggle[\s\S]*?position:\s*absolute/);
  assert.match(shell, /\.msc-sidebar-item > \.msc-sidebar-label:first-of-type[\s\S]*?padding-bottom:\s*8px/);
  assert.match(squiggle, /display="block"/);
  assert.match(appShell, /msc-sidebar-label.*Squiggle/);
});
