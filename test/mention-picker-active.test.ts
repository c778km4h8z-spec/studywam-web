import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammates.css", import.meta.url), "utf8");

test("@ 选人列表项按下缩放", () => {
  assert.match(css, /\.msc-mention-picker button:active \{ transform: scale\(var\(--press-scale\)\); \}/);
});
