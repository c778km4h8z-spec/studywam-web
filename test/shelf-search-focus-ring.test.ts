import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/notebooks/notebooks.css", import.meta.url), "utf8");

test("书架搜索聚焦不改下划线线宽", () => {
  const rule = css.match(/\.msc-shelf-search:focus-within \{[^}]+\}/)![0];
  assert.doesNotMatch(rule, /border-bottom-width: 2px/);
  // 设计规范不许 box-shadow，2px 墨线改用背景渐变画在底边。
  assert.match(rule, /background-image: linear-gradient\(var\(--ink\), var\(--ink\)\)/);
  assert.match(rule, /background-size: 100% 2px/);
});
