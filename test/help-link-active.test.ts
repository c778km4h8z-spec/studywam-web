import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/help/help.css", import.meta.url), "utf8");

test("帮助目录、正文链接和 FAQ 摘要有按下缩放", () => {
  assert.match(css, /\.help-contents a:not\(:disabled\):active,[\s\S]*\.help-sections summary:active \{ transform: scale\(var\(--press-scale\)\); \}/);
});
