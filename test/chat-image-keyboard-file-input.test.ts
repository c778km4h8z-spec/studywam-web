import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/solve/conversationParts.tsx", import.meta.url), "utf8");

test("宽屏加图键盘走 activateHiddenFileInput", () => {
  assert.match(source, /activateHiddenFileInput/);
  assert.match(source, /msc-chat-file-input msc-visually-hidden/);
  assert.doesNotMatch(source, /fileInputRef\.current\.click\(\)/);
});
