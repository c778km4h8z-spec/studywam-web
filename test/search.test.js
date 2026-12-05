import test from "node:test";
import assert from "node:assert/strict";
import { matchesSearchQuery, normalizeSearchText } from "../src/search.ts";

test("页面搜索忽略大小写和空白", () => {
  assert.equal(normalizeSearchText("  函数 单调性  "), "函数单调性");
  assert.equal(matchesSearchQuery(["函数 单调性"], "函数单调性"), true);
  assert.equal(matchesSearchQuery(["Physics"], "physics"), true);
  assert.equal(matchesSearchQuery(["二次函数"], "不存在"), false);
  assert.equal(matchesSearchQuery(["任意内容"], "   "), true);
});
