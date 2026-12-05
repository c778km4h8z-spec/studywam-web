import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const viewport = readFileSync(new URL("../src/pwa/keyboardViewport.ts", import.meta.url), "utf8");
const theme = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("键盘弹出时缩短的是整个外壳，不再用 inset 单独托输入栏", () => {
  // 外壳保持 layout 高度、只把输入条上抬的做法（#417）在 iPad 上会和系统的页面平移叠加，输入条被推出屏幕。
  assert.doesNotMatch(viewport, /--msc-keyboard-inset-bottom/);
  assert.match(viewport, /const height = fullScreen \?\? \(overlayFocused && rest > 0 \? rest : visibleHeight\)/);
  assert.match(theme, /--msc-keyboard-inset-bottom:\s*0px/);
});
