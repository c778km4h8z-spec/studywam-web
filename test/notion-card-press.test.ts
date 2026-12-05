import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/notion/notion.css", import.meta.url), "utf8");

test("Notion 连接卡片按钮与列表行有按下反馈", () => {
  assert.match(css, /\.notion-card \.msc-btn:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
  assert.match(css, /\.notion-row label:active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
