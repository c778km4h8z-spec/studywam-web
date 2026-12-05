import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const mathText = readFileSync(new URL("../src/ui/MathText.tsx", import.meta.url), "utf8");
const msc = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("含公式富文本预留行高", () => {
  assert.match(mathText, /has-math/);
  assert.match(msc, /\.msc-richtext\.has-math\s*\{[\s\S]*?min-height:\s*1\.35em/);
  assert.match(msc, /\.msc-richtext\.has-math \.katex-display\s*\{[\s\S]*?min-height:\s*2\.4em/);
});
