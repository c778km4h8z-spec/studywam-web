import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HOME_SINGLE_COLUMN_QUERY, PAGE_SINGLE_COLUMN_QUERY } from "../src/teammates/paneHistory.ts";

const paneHistory = readFileSync(new URL("../src/teammates/paneHistory.ts", import.meta.url), "utf8");
const teammates = readFileSync(new URL("../src/teammates/teammatesPage.css", import.meta.url), "utf8");
const desktop = readFileSync(new URL("../src/desktop-shell.css", import.meta.url), "utf8");
const phone = readFileSync(new URL("../src/app/phoneSlim.css", import.meta.url), "utf8");

test("单栏 media query 与 paneHistory 常量一致", () => {
  assert.equal(HOME_SINGLE_COLUMN_QUERY, "(max-width: 1023px)");
  assert.equal(PAGE_SINGLE_COLUMN_QUERY, "(max-width: 767px)");
  assert.match(paneHistory, /HOME_SINGLE_COLUMN_QUERY = "\(max-width: 1023px\)"/);
  assert.match(paneHistory, /PAGE_SINGLE_COLUMN_QUERY = "\(max-width: 767px\)"/);
  assert.match(teammates, /PAGE_SINGLE_COLUMN_QUERY/);
  assert.match(teammates, /@media \(max-width: 767px\)/);
  assert.match(desktop, /HOME_SINGLE_COLUMN_QUERY/);
  assert.match(desktop, /@media \(min-width: 768px\) and \(max-width: 1023px\)/);
  assert.match(phone, /@media \(max-width: 1023px\)/);
});
