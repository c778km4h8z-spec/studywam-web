import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammates.css", import.meta.url), "utf8");

test("队友中继行按下缩放", () => {
  assert.match(css, /\.msc-teammates-relay:active \{ transform: scale\(var\(--press-scale\)\); \}/);
});
