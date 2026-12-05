import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");

test("已保存按钮不用 qing 前景，左侧青条表示已获得", () => {
  assert.match(theme, /\.msc-btn\.msc-btn-saved[\s\S]*?color:\s*var\(--ink-soft\)/);
  // 左侧 3px 青条改用背景渐变画：设计规范不许 box-shadow。
  assert.match(theme, /\.msc-btn\.msc-btn-saved[\s\S]*?background-image:\s*linear-gradient\(var\(--qing\), var\(--qing\)\)[\s\S]*?background-size:\s*3px 100%/);
  assert.doesNotMatch(theme, /\.msc-btn\.msc-btn-saved[\s\S]*?color:\s*var\(--qing\)/);
});
