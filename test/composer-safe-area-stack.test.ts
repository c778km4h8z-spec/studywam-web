import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");
const msc = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("输入条底边距合并键盘 inset 与安全区", () => {
  assert.match(theme, /--msc-composer-bottom-pad:\s*calc\(var\(--msc-keyboard-inset-bottom/);
  assert.match(msc, /\.msc-app[\s\S]*?--msc-composer-bottom-pad:\s*calc\(var\(--msc-keyboard-inset-bottom/);
});
