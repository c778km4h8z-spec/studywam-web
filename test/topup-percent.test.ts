import test from "node:test";
import assert from "node:assert/strict";
import { displayedTopupPercentage } from "../shared/usagePercentage.ts";

test("加油包用完后进度条显示 0，哪怕 30 天额度还有剩", () => {
  assert.equal(displayedTopupPercentage(0, 500, 300), 0);
  assert.equal(displayedTopupPercentage(200, 500, 300), 100, "30 天额度还在用，加油包没动");
  assert.equal(displayedTopupPercentage(200, 500, 0), 40);
  assert.equal(displayedTopupPercentage(0, 0, 300), null, "没买过加油包不显示");
});
