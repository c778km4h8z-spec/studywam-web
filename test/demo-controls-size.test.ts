import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/demo/demo.css", import.meta.url), "utf8");

test("演示页底栏控件在窄屏满足触控高度与最小宽度", () => {
  const block = css.match(/@media \(max-width: 1023px\)\s*\{[\s\S]*?\.demo-controls > button[\s\S]*?\}/)?.[0];
  assert.ok(block, "缺少窄屏 demo-controls 规则");
  assert.match(block!, /min-height:\s*var\(--tap\)/);
  assert.match(block!, /min-width:\s*5\.5rem/);
});
