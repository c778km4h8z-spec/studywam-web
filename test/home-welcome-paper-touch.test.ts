import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/home/home.css", import.meta.url), "utf8");

test("主页欢迎纸间距与按下态", () => {
  assert.match(css, /\.msc-home-page \.paper-home-sheet[\s\S]*?gap:\s*16px/);
  assert.match(css, /\.paper-review-note[\s\S]*?:not\(:disabled\):active[\s\S]*?transform:\s*scale\(var\(--press-scale\)\)/);
});
