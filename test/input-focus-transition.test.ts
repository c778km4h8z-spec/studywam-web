import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

function ruleBody(source: string, selector: string): string {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`${escapedSelector}\\s*\\{([\\s\\S]*?)\\}`));
  assert.ok(match, `缺少 ${selector} 基础规则`);
  return match[1];
}

test("输入框基础规则在边框和轮廓颜色变化时使用快速过渡", () => {
  const baseRule = ruleBody(css, ".msc-textarea, .msc-input");
  assert.match(baseRule, /transition:\s*border-color\s+var\(--dur-fast\)\s+var\(--ease\),\s*outline-color\s+var\(--dur-fast\)\s+var\(--ease\)\s*;/);

  const focusRule = ruleBody(css, ".msc-textarea:focus-visible, .msc-input:focus-visible");
  assert.match(focusRule, /outline:\s*var\(--focus\)\s*;/, "focus-visible 必须保留可见焦点轮廓");
  assert.doesNotMatch(baseRule, /#[0-9a-f]{3,8}\b/i, "过渡规则不得引入裸 hex");
  assert.doesNotMatch(focusRule, /#[0-9a-f]{3,8}\b/i, "焦点规则不得引入裸 hex");
});

test("输入框过渡不改手写字体约定", () => {
  const baseRule = ruleBody(css, ".msc-textarea, .msc-input");
  assert.doesNotMatch(baseRule, /Kalam|ZCOOL\s+KuaiLe/);
});
