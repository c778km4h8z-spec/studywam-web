import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammates.css", import.meta.url), "utf8");

test("队友开场建议按下缩放", () => {
  assert.match(css, /\.msc-teammates-starter:not\(:disabled\):active \{ transform: scale\(var\(--press-scale\)\); \}/);
});
