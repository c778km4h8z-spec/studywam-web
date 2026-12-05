import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/multiplayer/multiplayer.css", import.meta.url), "utf8");

test("房间成员面板滚动链不外传", () => {
  assert.match(css, /\.msc-room-panel \{[^}]*overscroll-behavior: contain/);
});
