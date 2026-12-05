import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const fonts = readFileSync(new URL("../src/fonts.css", import.meta.url), "utf8");
const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");

test("手写体回退面使用 metrics override", () => {
  assert.match(fonts, /font-family:\s*"Kalam Fallback"/);
  assert.match(fonts, /size-adjust:/);
  assert.match(fonts, /font-family:\s*"ZCOOL KuaiLe Fallback"/);
  assert.match(theme, /"Kalam Fallback"/);
  assert.match(theme, /"ZCOOL KuaiLe Fallback"/);
});
