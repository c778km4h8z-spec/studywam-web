import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/mateLookPicker.css", import.meta.url), "utf8");

test("队友形象选择间距与按下态", () => {
  assert.match(css, /队友形象选择：间距、按下态、空态/);
  assert.match(css, /\.msc-look-picker[\s\S]*?padding:\s*20px/);
  assert.match(css, /\.msc-look-step:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
