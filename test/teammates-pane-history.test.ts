import test from "node:test";
import assert from "node:assert/strict";
import { backAction, isMatesPaneState, isPrimaryNavState, locationReaction, openNavigation, primaryNavOptions } from "../src/teammates/paneHistory.ts";

const MARK = { matesPane: true };

test("openNavigation：只有手机列表里点进窗格才 push 并带标记", () => {
  assert.deepEqual(openNavigation({ narrow: true, listOpen: true, opensPane: true, state: null }), { replace: false, state: MARK });
  // 已经在窗格里互相切换：replace，保留原来的标记
  assert.deepEqual(openNavigation({ narrow: true, listOpen: false, opensPane: true, state: MARK }), { replace: true, state: MARK });
  assert.deepEqual(openNavigation({ narrow: true, listOpen: false, opensPane: true, state: null }), { replace: true, state: null });
  // 宽屏永远 replace
  assert.deepEqual(openNavigation({ narrow: false, listOpen: true, opensPane: true, state: null }), { replace: true, state: null });
  // 空状态不是窗格，不 push
  assert.equal(openNavigation({ narrow: true, listOpen: true, opensPane: false, state: null }).replace, true);
  // 记录已经带标记时不重复 push
  assert.equal(openNavigation({ narrow: true, listOpen: true, opensPane: true, state: MARK }).replace, true);
});

test("openNavigation：replace 清除主导航戳并保留窗格标记，push 仍只写窗格标记", () => {
  const primaryNav = { primaryNav: 9 };
  assert.deepEqual(openNavigation({ narrow: false, listOpen: true, opensPane: true, state: primaryNav }), { replace: true, state: null });
  assert.deepEqual(primaryNav, { primaryNav: 9 }, "不能修改输入 state");

  assert.deepEqual(openNavigation({ narrow: true, listOpen: false, opensPane: true, state: { primaryNav: 9, matesPane: true } }), {
    replace: true,
    state: { matesPane: true },
  });
  assert.deepEqual(openNavigation({ narrow: true, listOpen: true, opensPane: true, state: { primaryNav: 9 } }), {
    replace: false,
    state: MARK,
  });
});

test("backAction：带标记后退一格，否则显示列表", () => {
  assert.equal(backAction(MARK), "history");
  for (const state of [null, undefined, {}, { matesPane: false }, "x", { primaryNav: 1 }]) assert.equal(backAction(state), "list");
});

test("状态识别：标记与主导航戳", () => {
  assert.equal(isMatesPaneState(MARK), true);
  assert.equal(isMatesPaneState({ matesPane: "yes" }), false);
  assert.equal(isPrimaryNavState({ primaryNav: 5 }), true);
  assert.equal(isPrimaryNavState({ primaryNav: "5" }), false);
  assert.equal(isPrimaryNavState(null), false);
  const first = primaryNavOptions(1), second = primaryNavOptions(2);
  assert.equal(first.search, "");
  assert.notDeepEqual(first.state, second.state);
});

test("locationReaction：后退 / 前进按标记恢复，主导航重选回默认视图，其余不管", () => {
  // 后退到没有标记的记录：手机显示列表，宽屏不动列表状态
  assert.deepEqual(locationReaction({ navType: "POP", state: null, home: true, narrow: true }), { kind: "restore", list: true });
  assert.deepEqual(locationReaction({ navType: "POP", state: null, home: true, narrow: false }), { kind: "restore", list: undefined });
  // 前进到带标记的记录：重新打开窗格
  assert.deepEqual(locationReaction({ navType: "POP", state: MARK, home: true, narrow: true }), { kind: "restore", list: false });
  assert.deepEqual(locationReaction({ navType: "POP", state: MARK, home: false, narrow: false }), { kind: "restore", list: false });
  // 主导航重选（push 或 replace）
  for (const navType of ["PUSH", "REPLACE"] as const) {
    assert.deepEqual(locationReaction({ navType, state: { primaryNav: 9 }, home: true, narrow: true }), { kind: "reset", list: true, teacher: true });
    assert.deepEqual(locationReaction({ navType, state: { primaryNav: 9 }, home: true, narrow: false }), { kind: "reset", list: undefined, teacher: true });
    assert.deepEqual(locationReaction({ navType, state: { primaryNav: 9 }, home: false, narrow: true }), { kind: "reset", list: true, teacher: false });
  }
  // 页面自己的 push / replace（带标记或不带）不触发
  assert.equal(locationReaction({ navType: "PUSH", state: MARK, home: true, narrow: true }).kind, "none");
  assert.equal(locationReaction({ navType: "REPLACE", state: null, home: true, narrow: true }).kind, "none");
  // 后退到主导航那条记录也只是恢复，不是重选
  assert.equal(locationReaction({ navType: "POP", state: { primaryNav: 9 }, home: true, narrow: true }).kind, "restore");
});
