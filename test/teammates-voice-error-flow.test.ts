import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammates.css", import.meta.url), "utf8");

test("队友语音错误条走文档流、不上浮盖住对话", () => {
  const rule = css.match(/\.msc-teammates-composer \.msc-voice-input-error \{[^}]+\}/)![0];
  assert.match(rule, /position: static;/);
  assert.doesNotMatch(rule, /translateY\(-100%\)/);
});
