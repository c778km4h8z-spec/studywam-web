import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const shell = readFileSync(new URL("../src/app/AppShell.tsx", import.meta.url), "utf8");

test("侧栏拖宽分隔线忽略 Apple Pencil 指针", () => {
  assert.match(shell, /msc-workspace-resize[\s\S]*?onPointerDown=\{event => \{[\s\S]*?event\.pointerType === "pen"\) return/);
});
