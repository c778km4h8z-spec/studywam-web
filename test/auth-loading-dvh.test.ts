import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/auth/auth.css", import.meta.url), "utf8");

test("错误恢复页最小高度与 brand-loading 一样用 dvh", () => {
  assert.match(css, /\.auth-loading-page\s*\{[\s\S]*?min-height:\s*min\(620px,\s*calc\(100dvh - 48px\)\)/);
  assert.doesNotMatch(css, /\.auth-loading-page\s*\{[\s\S]*?100vh - 48px/);
});
