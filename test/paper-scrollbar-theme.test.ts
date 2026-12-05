import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("应用内滚动条 thumb/track 贴合纸面 token", () => {
  assert.match(css, /--msc-scrollbar-thumb:\s*color-mix\(in srgb, var\(--ink\) 24%, var\(--paper\) 76%\)/);
  assert.match(css, /--msc-scrollbar-track:\s*var\(--paper\)/);
  assert.match(css, /::-webkit-scrollbar-thumb[\s\S]*?border-radius:\s*var\(--radius-own\)/);
});
