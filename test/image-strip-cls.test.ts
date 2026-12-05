import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");
const msc = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("图片条行高在加载前后由 --strip 占位", () => {
  assert.match(theme, /--strip-row-min-height:\s*calc\(var\(--strip\) \+ 11px\)/);
  assert.match(msc, /\.msc-image-preview-row\s*\{[\s\S]*?min-height:\s*var\(--strip-row-min-height\)/);
  assert.match(msc, /\.msc-image-preview-row\.is-compact\s*\{[\s\S]*?min-height:\s*var\(--strip-compact-row-min-height\)/);
});
