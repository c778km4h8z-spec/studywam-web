import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const tsx = readFileSync(new URL("../src/community/FeedbackPanel.tsx", import.meta.url), "utf8");

test("反馈哈希定位不再对输入框 scrollIntoView", () => {
  assert.doesNotMatch(tsx, /scrollIntoView/);
  assert.match(tsx, /focus\(\{ preventScroll: true \}\)/);
});
