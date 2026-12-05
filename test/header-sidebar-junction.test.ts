import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/desktop-shell.css", import.meta.url), "utf8");
const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");

test("顶栏底边与侧栏右边线共用 shell 分隔色", () => {
  // token 只能在 theme.css 定义（design-tokens.test.ts），desktop-shell.css 只消费。
  assert.doesNotMatch(css, /--msc-shell-divider\s*:/);
  assert.match(theme, /\.msc-app \{ --msc-shell-divider: color-mix\(in srgb, var\(--ink\) 20%, var\(--paper\) 80%\)/);
  assert.match(css, /\.msc-header[\s\S]*?border-bottom:\s*1px solid var\(--msc-shell-divider\)/);
  assert.match(css, /\.msc-desktop-sidebar[\s\S]*?border-right:\s*1px solid var\(--msc-shell-divider\)/);
});
