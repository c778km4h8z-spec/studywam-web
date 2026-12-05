import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammatesPage.css", import.meta.url), "utf8");

test("选中行不与 :hover 共用规则，避免 iPad 粘滞高亮", () => {
  assert.doesNotMatch(css, /\.msc-mates-row:hover,\s*\.msc-mates-row\.is-active/);
  assert.match(css, /\.msc-mates-row:hover:not\(\.is-active\)/);
  assert.match(css, /\.msc-mates-row\.is-active\s*\{[\s\S]*?background:\s*var\(--notebook\)/);
  assert.match(css, /\.msc-mates-row\.is-active:active\s*\{[\s\S]*?background:\s*var\(--notebook\)/);
});
