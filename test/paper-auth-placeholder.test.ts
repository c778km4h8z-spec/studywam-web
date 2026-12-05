import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/auth/paperAuth.css", import.meta.url), "utf8");

test("纸面登录占位符比已输入文字更浅", () => {
  assert.match(css, /\.swam-field input \{[^}]*color:\s*var\(--pencil-text\)/);
  assert.match(css, /\.swam-field input::placeholder \{ color: var\(--ink-faint\); \}/);
});
