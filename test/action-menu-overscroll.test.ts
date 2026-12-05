import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/ui/actionMenu.css", import.meta.url), "utf8");

test("操作菜单滚动链不外传", () => {
  assert.match(css, /\.msc-action-menu \{[\s\S]*?overscroll-behavior: contain;/);
});
