import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/multiplayer/RoomView.tsx", import.meta.url), "utf8");

test("联机房间输入框组字底边提示", () => {
  assert.match(source, /IME_COMPOSING_CLASS/);
  assert.match(source, /onCompositionStart=\{\(\) => setImeComposing\(true\)\}/);
  assert.match(source, /onCompositionEnd=\{\(\) => setImeComposing\(false\)\}/);
  assert.match(source, /imeComposing \? ` \$\{IME_COMPOSING_CLASS\}`/);
});
