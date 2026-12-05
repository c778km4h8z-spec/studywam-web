import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ts = readFileSync(new URL("../src/ui/conversationScroll.ts", import.meta.url), "utf8");
const scroll = readFileSync(new URL("../src/ui/ConversationScroll.tsx", import.meta.url), "utf8");

test("对话滚底阈值随 clientHeight 缩放", () => {
  assert.match(ts, /export function resolveConversationBottomThreshold/);
  assert.match(scroll, /resolveConversationBottomThreshold\(element\.clientHeight\)/);
});
