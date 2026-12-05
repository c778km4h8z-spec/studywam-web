import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/explain/paperExplain.css", import.meta.url), "utf8");

test("讲题历史抽屉计入底边安全区", () => {
  const base = css.match(/\.paper-explain-history \{[^}]+\}/)![0];
  assert.match(base, /inset: var\(--msc-safe-top, 0px\) 0 var\(--msc-safe-bottom, 0px\) auto/);
  assert.doesNotMatch(base, /height: 100dvh/);
  const mobile = css.match(/@media \(max-width: 719px\) \{[\s\S]*?\.paper-explain-history \{[^}]+\}/)![0];
  assert.match(mobile, /inset: auto 0 var\(--msc-safe-bottom, 0px\)/);
});
