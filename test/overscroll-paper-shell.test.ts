import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const index = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");

test("登录壳外层禁止橡皮筋并铺纸色背景", () => {
  assert.match(index, /html\[data-root-shell~="msc-app"\],[\s\S]*?overscroll-behavior-y:\s*none/);
  assert.match(index, /:where\(html\)\[data-root-shell~="msc-app"\] body #root[\s\S]*?overscroll-behavior:\s*none/);
  assert.match(index, /:where\(html\)\[data-root-shell~="msc-app"\] body #root[\s\S]*?background:\s*var\(--paper\)/);
});
