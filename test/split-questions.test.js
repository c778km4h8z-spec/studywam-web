import test from "node:test";
import assert from "node:assert/strict";
import { splitQuestions } from "../src/lib/splitQuestions.ts";

test("单题原样返回", () => {
  const output = splitQuestions("求函数 y = x^2 + 2x - 3 的最小值。");
  assert.equal(output.length, 1);
  assert.deepEqual(output[0], { label: "", stem: "求函数 y = x^2 + 2x - 3 的最小值。" });
});

test("三道带题号的题拆成三道", () => {
  const raw = [
    "1. 求 y = x^2 + 2x - 3 的最小值。",
    "2. 已知 sin A = 3/5，求 cos 2A 的值。",
    "3. 解不等式 |2x - 1| < 5。",
  ].join("\n");
  const output = splitQuestions(raw);
  assert.equal(output.length, 3);
  assert.deepEqual(output.map((question) => question.label), ["1", "2", "3"]);
});

test("题号跳号不拆（那是题目里的数据）", () => {
  const raw = "某商品原价 100 元，先涨 20% 再降 15%，\n30. 求最终价格。";
  assert.equal(splitQuestions(raw).length, 1);
});

test("大题下面的小问不拆", () => {
  const raw = [
    "如图，在四棱锥 P-ABCD 中，底面 ABCD 是边长为 2 的正方形，PA 垂直于底面。",
    "(1) 求证 BD 垂直于平面 PAC。",
    "(2) 求二面角 P-BD-A 的大小。",
  ].join("\n");
  assert.equal(splitQuestions(raw).length, 1);
});

test("圆圈题号也能拆", () => {
  const raw = "①计算 2 的 10 次方等于多少。\n②化简根号 48 减根号 12。";
  assert.equal(splitQuestions(raw).length, 2);
});

test("空输入不炸", () => {
  assert.equal(splitQuestions("").length, 1);
  assert.equal(splitQuestions(undefined).length, 1);
});
