import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const theme = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");
const solve = readFileSync(new URL("../src/paper-solve.css", import.meta.url), "utf8");

test("错误提示用纸面衬底并预留行高", () => {
  assert.match(theme, /\.msc-ai-error[\s\S]*?min-height:\s*4\.25rem/);
  assert.match(theme, /\.msc-session-global-error[\s\S]*?min-height:\s*2\.75rem/);
  assert.match(theme, /\.msc-error-msg[\s\S]*?background:\s*color-mix\(in srgb, var\(--zhu\) 5%, var\(--vellum\) 95%\)/);
  assert.match(solve, /grid-template-rows:\s*auto minmax\(2\.75rem, auto\) minmax\(0, 1fr\)/);
});
