import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/layout-refresh.css", import.meta.url), "utf8");

test("我的设置返回按钮按下缩放", () => {
  assert.match(css, /\.my-settings-back:not\(:disabled\):active \{ transform: scale\(var\(--press-scale\)\); \}/);
});
