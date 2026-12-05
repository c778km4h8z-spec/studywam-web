import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HOME_SINGLE_COLUMN_QUERY } from "../src/teammates/paneHistory.ts";

const slim = readFileSync(new URL("../src/app/phoneSlim.css", import.meta.url), "utf8");

test("iPad 竖屏主页单栏 CSS 与 HOME_SINGLE_COLUMN_QUERY 对齐", () => {
  assert.equal(HOME_SINGLE_COLUMN_QUERY, "(max-width: 1023px)");
  assert.match(slim, /@media \(min-width: 768px\) and \(max-width: 1023px\)[\s\S]*\.msc-home-page\[data-view="pane"\][\s\S]*\.msc-mates-back\.is-icon[\s\S]*?display:\s*inline-flex/);
});
