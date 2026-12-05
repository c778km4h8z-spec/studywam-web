import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/desktop-shell.css", import.meta.url), "utf8");

test("桌面主列在 1024–1279 用 clamp 过渡左右内边距", () => {
  const block = css.match(
    /@media \(min-width: 1024px\) and \(max-width: 1279px\)\s*\{[\s\S]*?\.msc-page-session[\s\S]*?\}\s*\}/,
  )?.[0];
  assert.ok(block, "缺少 1024–1279 主列内边距过渡块");
  assert.match(block!, /clamp\(20px, calc\(20px \+ \(100vw - 1024px\) \* 12 \/ 256\), 32px\)/);
  assert.match(block!, /\.msc-header[\s\S]*?padding-left:/);
  assert.match(block!, /\.msc-page[\s\S]*?padding-left:/);
  assert.match(block!, /\.msc-page-session[\s\S]*?padding-left:/);
});
