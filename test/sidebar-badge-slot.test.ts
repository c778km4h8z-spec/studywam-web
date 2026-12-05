import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const shell = readFileSync(new URL("../src/app/AppShell.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/paper-shell.css", import.meta.url), "utf8");

test("主导航角标预留固定槽位", () => {
  assert.match(shell, /msc-sidebar-badge-slot/);
  assert.match(css, /\.msc-sidebar-badge-slot\s*\{[\s\S]*?width:\s*24px/);
  assert.match(css, /\.msc-sidebar-badge-slot\s*\{[\s\S]*?margin-left:\s*auto/);
});
