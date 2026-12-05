import test from "node:test";
import assert from "node:assert/strict";
import { msUntilNextLocalDay } from "../src/study/useLocalDay.ts";

test("到下一个本地零点的等待时间：跨过零点后才刷新，最短 1 秒", () => {
  const evening = new Date(2026, 9, 17, 23, 59, 0);
  assert.equal(msUntilNextLocalDay(evening), 61_000);
  const morning = new Date(2026, 9, 17, 8, 0, 0);
  assert.equal(msUntilNextLocalDay(morning), (16 * 3600 + 1) * 1000);
  assert.equal(msUntilNextLocalDay(new Date(2026, 9, 17, 23, 59, 59, 999)) >= 1_000, true);
});
