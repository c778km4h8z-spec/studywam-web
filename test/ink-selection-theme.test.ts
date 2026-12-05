import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");

test("选区用淡墨高亮而非系统蓝", () => {
  assert.match(theme, /::selection\s*\{[\s\S]*?background:\s*color-mix\(in srgb, var\(--ink\) 18%, var\(--vellum\) 82%\)/);
  assert.match(theme, /::selection\s*\{[\s\S]*?color:\s*var\(--ink\)/);
});
