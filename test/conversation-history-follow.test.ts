import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const scroll = readFileSync(new URL("../src/ui/ConversationScroll.tsx", import.meta.url), "utf8");

test("contentKey 变化时不把正在读历史的读者拽回底部", () => {
  assert.match(scroll, /新消息常伴随 contentKey 变化/);
  assert.match(
    scroll,
    /resolveConversationFollowAction\(followBottomRef\.current\) === "hold"\) \{[\s\S]*?syncScrollState\(\);[\s\S]*?return;/,
  );
});

test("contentKey 变化后不再重新测量“是否在底部”来关掉跟随", () => {
  assert.doesNotMatch(scroll, /if \(!isConversationAtBottom\(element\)\) \{[\s\S]*?followBottomRef\.current = false/);
});

test("sendKey 变化恢复跟随并滚到最新；ResizeObserver 同时观测滚动容器", () => {
  assert.match(scroll, /didStudentJustSend\(previous, sendKey, sameScope\)[\s\S]*?followBottomRef\.current = true;[\s\S]*?scrollToLatest\(element\)/);
  assert.match(scroll, /observer\.observe\(element\)/);
  assert.match(scroll, /element\.clientHeight === 0\) return/);
});
