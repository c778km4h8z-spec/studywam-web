import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammatesPage.css", import.meta.url), "utf8");

test("群聊多头像槽位固定宽度不撑高行", () => {
  const rule = css.match(/\.msc-mates-faces\s*\{([\s\S]*?)\}/)?.[1] ?? "";
  assert.match(rule, /height:\s*28px/);
  assert.match(rule, /max-width:\s*68px/);
  assert.match(rule, /overflow:\s*hidden/);
});
