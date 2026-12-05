import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/community/community.css", import.meta.url), "utf8");

test("受限社区页高度跟随应用视口变量", () => {
  assert.match(css, /\.restricted-shell \{[\s\S]*?min-height: var\(--msc-app-height, 100dvh\)/);
  assert.doesNotMatch(css, /\.restricted-shell \{[^}]*min-height:\s*100svh/);
});
