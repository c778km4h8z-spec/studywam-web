import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/app/phoneSlim.css", import.meta.url), "utf8");

test("手机加图工具项按下缩小", () => {
  assert.match(css, /\.msc-composer-tools-sheet > \.msc-chat-add-image-item:not\(:disabled\):active[\s\S]*?transform: scale\(var\(--press-scale\)\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.msc-composer-tools-sheet > \.msc-chat-add-image-item:not\(:disabled\):active[\s\S]*?transform: none/);
});
