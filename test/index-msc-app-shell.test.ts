import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const index = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");

test("已登录固定壳不受未登录 body padding 与 #root 窄宽限制", () => {
  assert.match(index, /:where\(html\)\[data-root-shell~="msc-app"\] body \{[\s\S]*display: block;/);
  assert.match(index, /:where\(html\)\[data-root-shell~="msc-app"\] body \{[\s\S]*padding: 0;/);
  assert.match(index, /:where\(html\)\[data-root-shell~="msc-app"\] body #root \{[\s\S]*max-width: none;/);
});
