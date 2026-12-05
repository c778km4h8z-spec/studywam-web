import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/app/navDrawer.css", import.meta.url), "utf8");

test("最近会话列表滚动链不外传", () => {
  assert.match(css, /\.msc-recent\.is-sidebar \{[^}]*overscroll-behavior: contain/);
  assert.match(css, /\.msc-recent\.is-drawer \{[^}]*overscroll-behavior: contain/);
});
