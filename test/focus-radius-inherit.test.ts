import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/focus.css", import.meta.url), "utf8");

test("焦点环跟随控件自己的圆角：focus-visible 规则不改 border-radius", () => {
  // outline 在现代浏览器里本来就沿控件自己的 border-radius 走；
  // 原先的 `border-radius: inherit` 取的是父元素的圆角，既改变控件形状又违反 design-tokens 的圆角规则（只许 --radius 系 token）。
  const rule = css.match(/\):focus-visible\s*\{[^}]*\}/)![0];
  assert.match(rule, /outline:\s*var\(--focus\)/);
  assert.doesNotMatch(rule, /border-radius/);
});
