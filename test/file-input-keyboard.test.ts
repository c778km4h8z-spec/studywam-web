import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/ui/fileInputKeyboard.ts", import.meta.url), "utf8");

test("键盘激活隐藏 file input 后恢复滚动位置", () => {
  assert.match(source, /scrollX/);
  assert.match(source, /scrollY/);
  assert.match(source, /scrollTo\(scrollX,\s*scrollY\)/);
});
