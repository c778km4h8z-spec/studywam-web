import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const shell = readFileSync(new URL("../src/app/AppShell.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/desktop-shell.css", import.meta.url), "utf8");

test("侧栏拖拽时关闭文字选中", () => {
  assert.match(shell, /data-workspace-resizing/);
  assert.match(shell, /setWorkspaceResizing\(true\)/);
  assert.match(shell, /setWorkspaceResizing\(false\)/);
  assert.match(css, /\.msc-app\[data-workspace-resizing="true"\][\s\S]*?user-select:\s*none/);
});
