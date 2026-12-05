import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const shell = readFileSync(new URL("../src/paper-shell.css", import.meta.url), "utf8");

test("顶栏空控件不占位且标题行可伸缩", () => {
  assert.match(shell, /\.msc-header-controls:empty \{ display: none;/);
  assert.match(shell, /\.msc-title-row \{ flex: 1 1 auto; min-width: 0; \}/);
});
