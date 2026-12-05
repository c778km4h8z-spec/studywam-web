import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/notebooks/notebooks.css", import.meta.url), "utf8");

test("书架空态预留高度并在空时占位搜索条", () => {
  assert.match(css, /\.msc-shelf-empty[\s\S]*?min-height:\s*min\(360px,\s*46vh\)/);
  assert.match(css, /:has\(\.msc-shelf-empty\) \.msc-notebook-page-header::after[\s\S]*?min-height:\s*var\(--btn-h-touch\)/);
});
