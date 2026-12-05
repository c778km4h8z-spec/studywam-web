import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const index = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");

test("未登录 body 最小高度用 dvh 与移动浏览器可视区对齐", () => {
  assert.match(index, /body\s*\{[\s\S]*?min-height:\s*100dvh;[\s\S]*?font-family: var\(--ui\)/);
  assert.doesNotMatch(index, /min-height:\s*100vh;/);
});
