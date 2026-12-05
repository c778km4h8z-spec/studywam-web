import test from "node:test";
import assert from "node:assert/strict";
import {
  CONVERSATION_BOTTOM_THRESHOLD,
  conversationBottomDistance,
  captureConversationResizeAnchor,
  hasConversationOverflow,
  isConversationAtBottom,
  resolveConversationBottomThreshold,
  restoreConversationResizeScrollTop,
} from "../src/ui/conversationScroll.ts";

function metrics(scrollTop, scrollHeight = 1000, clientHeight = 600) {
  return { scrollTop, scrollHeight, clientHeight };
}

test("对话滚动区域在接近底部时视为仍在底部", () => {
  const element = metrics(1000 - 600 - CONVERSATION_BOTTOM_THRESHOLD);
  assert.equal(conversationBottomDistance(element), CONVERSATION_BOTTOM_THRESHOLD);
  assert.equal(isConversationAtBottom(element), true);
  assert.equal(isConversationAtBottom(metrics(1000 - 600 - CONVERSATION_BOTTOM_THRESHOLD - 1)), false);
});

test("对话滚动区域能区分有无溢出内容", () => {
  assert.equal(hasConversationOverflow(metrics(0)), true);
  assert.equal(hasConversationOverflow(metrics(0, 600, 600)), false);
});

function anchorContainer(scrollTop, scrollHeight, clientHeight, rows = []) {
  return {
    scrollTop,
    scrollHeight,
    clientHeight,
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => rows.map(({ id, top }) => ({
      getAttribute: (name) => (name === "data-anchor-id" ? id : null),
      getBoundingClientRect: () => ({ top }),
    })),
  };
}

test("键盘压低可视区后滚底阈值随之放大", () => {
  const short = resolveConversationBottomThreshold(280);
  assert.ok(short > CONVERSATION_BOTTOM_THRESHOLD);
  assert.equal(resolveConversationBottomThreshold(640), CONVERSATION_BOTTOM_THRESHOLD);
  const snug = metrics(1000 - 280 - short, 1000, 280);
  assert.equal(isConversationAtBottom(snug), true);
  assert.equal(isConversationAtBottom(metrics(1000 - 280 - short - 1, 1000, 280)), false);
});

test("键盘调整时，接近底部的对话恢复到新的底部", () => {
  const anchor = captureConversationResizeAnchor(anchorContainer(376, 1000, 600));
  assert.equal(anchor.wasAtBottom, true);
  assert.equal(restoreConversationResizeScrollTop(anchor, 1000, 400), 600);
});

test("键盘调整时，阅读历史的对话保留可见行，不强制跳到底部", () => {
  const anchor = captureConversationResizeAnchor(
    anchorContainer(200, 1600, 600, [{ id: "turn:history", top: 36 }]),
  );
  assert.equal(anchor.wasAtBottom, false);
  assert.equal(
    restoreConversationResizeScrollTop(anchor, 1800, 400, () => 36),
    200,
  );
});
