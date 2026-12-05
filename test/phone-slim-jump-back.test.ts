import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const slim = readFileSync(new URL("../src/app/phoneSlim.css", import.meta.url), "utf8");

test("单栏主页对话「回到最新」改为占行布局，避免与返回箭头重叠", () => {
  const block = slim.match(/@media \(max-width: 1023px\)\s*\{[\s\S]*?:root\[data-home-view="pane"\] \.msc-app \.msc-conversation-viewport > \.msc-jump-to-latest\s*\{[^}]+\}/)?.[0];
  assert.ok(block, "缺少单栏 jump-to-latest 规则");
  assert.match(block!, /position:\s*static/);
  assert.match(block!, /flex-direction:\s*column/);
});
