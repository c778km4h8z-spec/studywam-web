import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const chat = readFileSync(new URL("../src/teammates/TeammateChat.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/teammates/teammates.css", import.meta.url), "utf8");

test("队友输入框组字时挂 is-ime-composing 并显示淡墨底边", () => {
  assert.match(chat, /IME_COMPOSING_CLASS/);
  assert.match(chat, /onCompositionStart=\{\(\) => setImeComposing\(true\)\}/);
  assert.match(chat, /onCompositionEnd=\{\(\) => setImeComposing\(false\)\}/);
  assert.match(css, /\.msc-teammates-composer textarea\.msc-textarea\.is-ime-composing[\s\S]*?background-image:\s*linear-gradient\(color-mix\(in oklab, var\(--ink\) 26%[\s\S]*?background-size:\s*100% 2px/);
});
