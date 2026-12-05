import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/appearance/appearance.css", import.meta.url), "utf8");

test("外观设置行间距与按下态", () => {
  assert.match(css, /外观设置行：间距、按下态、空态/);
  assert.match(css, /\.msc-appearance-row[\s\S]*?min-height:\s*68px/);
  assert.match(css, /button:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
