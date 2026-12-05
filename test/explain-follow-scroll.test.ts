import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React, { act, useRef } from "react";
import { mount, window } from "./support-dom.ts";
import { useFollowScroll } from "../src/ui/useFollowScroll.ts";
import { createFollowScroll, type FollowScrollElement } from "../src/ui/followScroll.ts";

type MutableEl = { -readonly [K in keyof FollowScrollElement]: FollowScrollElement[K] };
function makeEl(scrollHeight = 1000, clientHeight = 400): MutableEl {
  return { scrollHeight, clientHeight, scrollTop: 0, style: { scrollBehavior: "smooth" } };
}
const msgs = (n: number) => ({ hasMessages: n > 0, studentCount: n });

/** 读者往上翻：先有滚轮意图，再改位置，再派发 scroll。 */
function readerScrollsUp(f: ReturnType<typeof createFollowScroll>, el: MutableEl, now: number) {
  f.noteUserIntent(now);
  el.scrollTop = 100;
  f.handleScroll(el, now + 10);
}

test("跟随中来新内容：滚到底并还原 scrollBehavior", () => {
  const f = createFollowScroll();
  const el = makeEl();
  f.update(el, msgs(1));
  el.scrollHeight = 1400;
  f.update(el, msgs(1));
  assert.equal(el.scrollTop, 1400);
  assert.equal(el.style.scrollBehavior, "smooth");
});

test("读历史时来新内容：不动", () => {
  const f = createFollowScroll();
  const el = makeEl();
  f.update(el, msgs(1));
  readerScrollsUp(f, el, 1000);
  assert.equal(f.isFollowing(), false);
  el.scrollHeight = 1800;
  f.update(el, msgs(1));
  assert.equal(el.scrollTop, 100);
});

test("读历史时自己发追问：恢复跟随并滚到底", () => {
  const f = createFollowScroll();
  const el = makeEl();
  f.update(el, msgs(1));
  readerScrollsUp(f, el, 1000);
  el.scrollHeight = 1500;
  f.update(el, msgs(2));
  assert.equal(f.isFollowing(), true);
  assert.equal(el.scrollTop, 1500);
});

test("程序自己设置位置引发的 scroll 事件不改变跟随状态", () => {
  const f = createFollowScroll();
  const el = makeEl();
  f.update(el, msgs(1));
  // 即使刚有过滚轮意图，位置等于程序放的那个就不算读者
  f.noteUserIntent(1000);
  el.scrollHeight = 2000; // 事件到达前内容又变高了
  f.handleScroll(el, 1005);
  assert.equal(f.isFollowing(), true);
  // 没有读者意图的 scroll（滚动锚定）也不算
  el.scrollTop = 50;
  f.handleScroll(el, 99999);
  assert.equal(f.isFollowing(), true);
});

test("读者滚回底部后恢复跟随", () => {
  const f = createFollowScroll();
  const el = makeEl();
  f.update(el, msgs(1));
  readerScrollsUp(f, el, 1000);
  f.noteUserIntent(2000);
  el.scrollTop = el.scrollHeight - el.clientHeight;
  f.handleScroll(el, 2010);
  assert.equal(f.isFollowing(), true);
  el.scrollHeight = 1300;
  f.update(el, msgs(1));
  assert.equal(el.scrollTop, 1300);
});

test("忙碌状态变化（无内容变化）不拽读历史的人；首次出现反馈滚到底", () => {
  const f = createFollowScroll();
  const el = makeEl();
  f.update(null, msgs(0));
  f.update(el, msgs(1));
  assert.equal(el.scrollTop, 1000);
  readerScrollsUp(f, el, 1000);
  f.update(el, msgs(1)); // explainBusy 变化时的同参数调用
  assert.equal(el.scrollTop, 100);
});

test("ExplainPage 接入 useFollowScroll，不再无条件滚到底", () => {
  const src = readFileSync(new URL("../src/explain/ExplainPage.tsx", import.meta.url), "utf8");
  assert.match(src, /useFollowScroll\(feedbackScrollRef/);
  assert.match(src, /msc-feedback-scroll" \{\.\.\.feedbackFollowHandlers\}/);
  assert.doesNotMatch(src, /scroll\.scrollTop = scroll\.scrollHeight/);
  assert.match(src, /<Presence>\{showJumpToLatest &&/);
  assert.match(src, /className="msc-jump-to-latest"\s+aria-label=\{uiCopy.jumpToLatest\}\s+title=\{uiCopy.jumpToLatest\}\s+onClick=\{jumpToLatest\}/);
  assert.match(src, /hasMessages: hasFeedback \|\| explainMessages.length > 0/);
});


test("上翻显示回到最新，点击跳底并恢复流式跟随，自己回到底部或发追问也隐藏按钮", async () => {
  let contentKey = 1;
  let studentCount = 0; // Initial feedback can exist before any follow-up messages.
  function Harness() {
    const ref = useRef<HTMLDivElement | null>(null);
    const { showJumpToLatest, jumpToLatest, ...handlers } = useFollowScroll(ref, {
      hasMessages: true, studentCount, contentKey,
    });
    return React.createElement("div", null,
      React.createElement("div", { ref, id: "feedback", ...handlers }),
      showJumpToLatest && React.createElement("button", { onClick: jumpToLatest }, "latest"));
  }
  const view = await mount(() => React.createElement(Harness));
  try {
    const el = view.find("#feedback") as HTMLElement;
    const metrics = { scrollHeight: 1000, clientHeight: 400, scrollTop: 600 };
    Object.defineProperties(el, {
      scrollHeight: { configurable: true, get: () => metrics.scrollHeight },
      clientHeight: { configurable: true, get: () => metrics.clientHeight },
      scrollTop: { configurable: true, get: () => metrics.scrollTop,
        set: (top: number) => { metrics.scrollTop = Math.min(top, metrics.scrollHeight - metrics.clientHeight); } },
    });
    const grow = async () => { metrics.scrollHeight += 200; contentKey += 1; await view.rerender(); };
    const scroll = async (top: number, reader = true) => {
      await act(async () => {
        if (reader) el.dispatchEvent(new window.WheelEvent("wheel", { bubbles: true }));
        metrics.scrollTop = top;
        el.dispatchEvent(new window.Event("scroll", { bubbles: true }));
      });
    };
    await grow();
    assert.equal(view.findAll("button").length, 0);
    await scroll(100, false); // No reader intent: keep the original following state.
    assert.equal(view.findAll("button").length, 0);
    await grow();
    await scroll(100);
    assert.equal(view.findAll("button").length, 1);
    await grow();
    assert.equal(metrics.scrollTop, 100);
    await view.click("button");
    assert.equal(metrics.scrollTop, metrics.scrollHeight - metrics.clientHeight);
    assert.equal(view.findAll("button").length, 0);
    await grow();
    assert.equal(metrics.scrollTop, metrics.scrollHeight - metrics.clientHeight);
    await scroll(100);
    await scroll(metrics.scrollHeight - metrics.clientHeight);
    assert.equal(view.findAll("button").length, 0);
    await scroll(100);
    studentCount += 1;
    await grow();
    assert.equal(metrics.scrollTop, metrics.scrollHeight - metrics.clientHeight);
    assert.equal(view.findAll("button").length, 0);
  } finally { view.unmount(); }
});
