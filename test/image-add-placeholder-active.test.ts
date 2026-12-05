import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("加图占位条按下缩小", () => {
  assert.match(css, /\.msc-image-add-placeholder:active[\s\S]*?transform: scale\(var\(--press-scale\)\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.msc-image-add-placeholder:active[\s\S]*?transform: none/);
});
