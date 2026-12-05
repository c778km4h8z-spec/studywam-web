import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammatesPage.css", import.meta.url), "utf8");

test("会话预览两行截断并预留固定高度", () => {
  const smallRule = css.match(/\.msc-mates-row-copy small\s*\{([\s\S]*?)\}/)?.[1] ?? "";
  assert.match(smallRule, /-webkit-line-clamp:\s*2/);
  assert.match(smallRule, /line-clamp:\s*2/);
  assert.match(smallRule, /min-height:\s*calc\(2 \* 1\.35 \* 13px\)/);
  assert.match(smallRule, /white-space:\s*normal/);
});
