import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/community/community.css", import.meta.url), "utf8");

test("社区卡片间距与按下态", () => {
  assert.match(css, /\.community-panel[\s\S]*?padding:\s*24px/);
  assert.match(css, /\.community-panel \.msc-btn:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
