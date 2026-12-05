import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const nav = readFileSync(new URL("../src/app/runtime/useAppNavigation.ts", import.meta.url), "utf8");

test("历史等账号子页离开后再进入时恢复 scrollTop", () => {
  assert.match(nav, /accountChildScrollRef/);
  assert.match(nav, /ACCOUNT_CHILD_TABS\.includes\(tab\)[\s\S]*?accountChildScrollRef\.current\[tab\]/);
  assert.doesNotMatch(nav, /ACCOUNT_CHILD_TABS\.includes\(tab\) && pageRef\.current\) pageRef\.current\.scrollTop = 0/);
});
