import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ime = readFileSync(new URL("../src/ui/imeKeyboard.ts", import.meta.url), "utf8");
const parts = readFileSync(new URL("../src/solve/conversationParts.tsx", import.meta.url), "utf8");
const home = readFileSync(new URL("../src/solve/HomeComposer.tsx", import.meta.url), "utf8");
const msc = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("组字中 composer 显示淡墨底边提示，并挂 is-ime-composing 类", () => {
  assert.match(ime, /export const IME_COMPOSING_CLASS = "is-ime-composing"/);
  assert.match(parts, /IME_COMPOSING_CLASS/);
  assert.match(parts, /onCompositionStart=\{\(\) => setImeComposing\(true\)\}/);
  assert.match(home, /onCompositionEnd=\{\(\) => setImeComposing\(false\)\}/);
  assert.match(msc, /\.msc-composer-input\.is-ime-composing[\s\S]*?background-image:\s*linear-gradient\(color-mix\(in oklab, var\(--ink\) 26%[\s\S]*?background-size:\s*100% 2px/);
});
