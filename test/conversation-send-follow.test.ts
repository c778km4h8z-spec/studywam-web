import test from "node:test";
import assert from "node:assert/strict";
import {
  countStudentMessages,
  conversationFollowTop,
  didStudentJustSend,
  resolveConversationFollowAction,
} from "../src/ui/conversationScroll.ts";

test("学生消息条数只数 role 为 user 的消息", () => {
  assert.equal(countStudentMessages([]), 0);
  assert.equal(countStudentMessages([{ role: "user" }, { role: "assistant" }, null, { role: "user" }]), 2);
});

test("发送计数增加才算发送，首次挂载不算", () => {
  assert.equal(didStudentJustSend(undefined, 1), false);
  assert.equal(didStudentJustSend(1, 1), false);
  assert.equal(didStudentJustSend(1, 2), true);
  assert.equal(didStudentJustSend(2, undefined), false);
});

test("换会话或条数减少不算发送", () => {
  assert.equal(didStudentJustSend(1, 4, false), false);
  assert.equal(didStudentJustSend(4, 1), false);
  assert.equal(didStudentJustSend(3, 4, true), true);
});

// 模拟：followBottom 只由用户滚动决定；发送恢复跟随；其余内容变化遵循 followBottom。
function simulate(startFollowing: boolean, events: Array<"send" | "reply" | "shrink">) {
  let following = startFollowing;
  const actions: string[] = [];
  for (const event of events) {
    if (event === "send") following = true;
    actions.push(resolveConversationFollowAction(following));
  }
  return actions;
}

test("在底部发送后跟随", () => assert.deepEqual(simulate(true, ["send", "reply"]), ["follow", "follow"]));
test("停在长回复开头（仍视为跟随）发送后跟随", () => {
  assert.deepEqual(simulate(true, ["send"]), ["follow"]);
  assert.equal(conversationFollowTop(2000, 500), 492);
});
test("读历史时发送也跟到最新", () => assert.deepEqual(simulate(false, ["send", "reply"]), ["follow", "follow"]));
test("读历史时来了老师的新回复不动", () => assert.deepEqual(simulate(false, ["reply", "reply"]), ["hold", "hold"]));
test("容器变矮：跟随中的贴住最新，读历史的保持", () => {
  assert.deepEqual(simulate(true, ["shrink"]), ["follow"]);
  assert.deepEqual(simulate(false, ["shrink"]), ["hold"]);
});

test("本组件自己设置的滚动位置不改变跟随状态；回复开头下方还有内容时按钮不闪", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../src/ui/ConversationScroll.tsx", import.meta.url), "utf8");
  // setScrollTop 记下自己放的位置；scroll 事件到达时位置没变就不重新判断是否在读历史。
  assert.match(source, /programmaticScrollTops\.set\(element, element\.scrollTop\)/);
  // 只有读者自己滚动（滚轮 / 触摸滑动 / 键盘 / 拖滚动条）且位置不是本组件放的，才重新判断是否在读历史。
  assert.match(source, /const userDriven = scrollbarHeldRef\.current \|\| now < userScrollUntilRef\.current;\s*if \(userDriven && !isOwnScrollPosition\(element\)\) \{[\s\S]*?syncScrollState\(\);/);
  assert.match(source, /onTouchMove=\{noteUserScrollIntent\}/);
  // 跟随分支不再把按钮硬设成隐藏（否则与 scroll 事件里的判断来回打架）。
  assert.doesNotMatch(source, /scrollToLatest\(element\);\s*setShowJumpToLatest\(false\)/);
});
