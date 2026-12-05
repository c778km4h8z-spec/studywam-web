import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/solve/sessionEnd.css", import.meta.url), "utf8");

test("会话结束面板进入用 msc-surface-in，并尊重 reduced-motion", () => {
  assert.match(css, /\.msc-session-end\s*\{[\s\S]*?animation:\s*msc-surface-in/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.msc-session-end\s*\{\s*animation:\s*none/);
});
