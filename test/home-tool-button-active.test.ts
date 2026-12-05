import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("主页工具按钮按下缩小", () => {
  assert.match(css, /\.msc-home-tool-button:not\(:disabled\):active[\s\S]*?transform: scale\(var\(--press-scale\)\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.msc-home-tool-button:not\(:disabled\):active[\s\S]*?transform: none/);
});
