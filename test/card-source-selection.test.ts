import test from "node:test";
import assert from "node:assert/strict";
import {
  cardSourceReducer,
  INITIAL_CARD_SOURCE_STATE,
  type CardSourceState,
} from "../src/flashcards/useCardSourceSelection.ts";

const keepAll = () => true;

function state(overrides: Partial<CardSourceState> = {}): CardSourceState {
  return { ...INITIAL_CARD_SOURCE_STATE, ...overrides };
}

test("在错题本勾选、回到学习卡片确认：草稿成为正式来源", () => {
  let current = cardSourceReducer(state(), { type: "beginPick", keepId: keepAll });
  assert.equal(current.pickMode, true);

  current = cardSourceReducer(current, { type: "setDraft", ids: ["entry-1", "entry-2"] });
  assert.deepEqual(current.draftIds, ["entry-1", "entry-2"]);
  // 还没确认之前，学习卡片用的仍然是上一次的来源。
  assert.deepEqual(current.sourceIds, []);

  current = cardSourceReducer(current, { type: "commit" });
  assert.deepEqual(current.sourceIds, ["entry-1", "entry-2"]);
  assert.equal(current.pickMode, false);
});

test("取消选择不会丢掉上一次已经确认的来源", () => {
  const confirmed = state({ sourceIds: ["entry-1"], draftIds: ["entry-1"] });
  let current = cardSourceReducer(confirmed, { type: "beginPick", keepId: keepAll });
  current = cardSourceReducer(current, { type: "setDraft", ids: ["entry-7", "entry-8"] });

  const cancelled = cardSourceReducer(current, { type: "cancel" });
  assert.deepEqual(cancelled.sourceIds, ["entry-1"]);
  assert.deepEqual(cancelled.draftIds, ["entry-1"], "草稿要回退到已确认的来源");
  assert.equal(cancelled.pickMode, false);
});

test("导航离开错题本等同于取消：不确认，也不把草稿留在半途", () => {
  const picking = state({ sourceIds: ["entry-1"], draftIds: ["entry-5"], pickMode: true });
  const left = cardSourceReducer(picking, { type: "cancel" });

  assert.deepEqual(left.draftIds, ["entry-1"]);
  assert.deepEqual(left.sourceIds, ["entry-1"]);
  assert.equal(left.pickMode, false);
});

test("进入选题模式会丢掉当前科目里已经看不到的候选", () => {
  const visible = new Set(["entry-1", "entry-3"]);
  const current = cardSourceReducer(
    state({ draftIds: ["entry-1", "entry-2", "entry-3"] }),
    { type: "beginPick", keepId: (id) => visible.has(id) },
  );

  assert.deepEqual(current.draftIds, ["entry-1", "entry-3"]);
  assert.equal(current.pickMode, true);
});

test("换科目整体清空：跨科目一起生成卡片没有意义", () => {
  const before = state({ sourceIds: ["entry-1"], draftIds: ["entry-2"], pickMode: true });
  assert.deepEqual(cardSourceReducer(before, { type: "resetForSubject" }), {
    sourceIds: [],
    draftIds: [],
    pickMode: false,
  });
});

test("书本多选可原子确认卡片来源", () => {
  const selected = cardSourceReducer(
    state({ sourceIds: ["old"], draftIds: ["draft"], pickMode: true }),
    { type: "select", ids: ["entry-1", "entry-2"] },
  );

  assert.deepEqual(selected, {
    sourceIds: ["entry-1", "entry-2"],
    draftIds: ["entry-1", "entry-2"],
    pickMode: false,
  });
});

test("勾选用函数式更新，翻页和搜索都不会把已选的冲掉", () => {
  let current = state({ draftIds: ["entry-1"] });
  current = cardSourceReducer(current, {
    type: "setDraft",
    ids: (ids: string[]) => [...ids, "entry-2"],
  });
  current = cardSourceReducer(current, {
    type: "setDraft",
    ids: (ids: string[]) => ids.filter((id) => id !== "entry-1"),
  });

  assert.deepEqual(current.draftIds, ["entry-2"]);
});

test("初始状态是冻结的共享常量，reducer 不会就地改它", () => {
  const next = cardSourceReducer(INITIAL_CARD_SOURCE_STATE, { type: "setDraft", ids: ["entry-1"] });
  assert.notEqual(next, INITIAL_CARD_SOURCE_STATE);
  assert.deepEqual(INITIAL_CARD_SOURCE_STATE.draftIds, []);
});
