import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");

test("夜间 ink-faint 提亮且纸色 token 不变", () => {
  const nightSelectors = [
    ":root[data-root-theme=\"night\"][data-root-shell]",
    ".msc-app[data-theme=\"night\"]",
  ];
  for (const selector of nightSelectors) {
    const block = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?--ink-faint:\\s*(#[0-9A-Fa-f]+)`).exec(theme);
    assert.ok(block, selector);
    assert.equal(block![1], "#B8AEA2");
  }
  assert.match(theme, /--paper:\s*#1A1815/);
  assert.doesNotMatch(theme, /:root\[data-root-theme="night"\]\[data-root-shell\][\s\S]*?--ink-faint:\s*#A0968A/);
});
