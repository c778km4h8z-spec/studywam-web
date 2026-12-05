// 固定在东八区跑：旧实现的 UTC 日期问题只在正时区出现。
// Node 在运行时修改 TZ 会立即生效，必须在任何日期计算之前设置。
process.env.TZ = "Asia/Shanghai";

import test from "node:test";
import assert from "node:assert/strict";
import { addDays, daysUntil, formatShort, localDateISO, parseLocalDate, todayISO } from "../src/study/dates.ts";
import { todayReviewDayKey } from "../src/review/reviewQueue.ts";

const at = (iso: string) => new Date(iso);

test("本地凌晨的「今天」仍是本地日期，不是 UTC 的前一天", () => {
  assert.equal(todayISO(at("2026-09-17T02:00:00+08:00")), "2026-09-17");
  assert.equal(todayISO(at("2026-09-17T00:00:00+08:00")), "2026-09-17");
  assert.equal(todayISO(at("2026-09-17T23:59:59+08:00")), "2026-09-17");
});

test("与统一复习页对「今天」的判断一致", () => {
  for (const iso of ["2026-09-17T00:30:00+08:00", "2026-09-17T07:59:00+08:00", "2026-09-17T12:00:00+08:00"]) {
    assert.equal(todayISO(at(iso)), todayReviewDayKey(at(iso)), iso);
  }
});

test("addDays 按本地日历加减，不再少一天（SM-2 间隔）", () => {
  assert.equal(addDays("2026-09-17", 1), "2026-09-18");
  assert.equal(addDays("2026-09-17", 6), "2026-09-23");
  assert.equal(addDays("2026-09-17", 0), "2026-09-17");
  assert.equal(addDays("2026-09-17", -1), "2026-09-16");
  assert.equal(addDays("2026-09-30", 1), "2026-10-01", "跨月");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01", "跨年");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29", "闰年");
  assert.equal(addDays("2026-01-31", 60), "2026-04-01", "长间隔");
});

test("daysUntil：今天为 0，明天为 1，过去为负，凌晨时段也一样", () => {
  const earlyMorning = at("2026-09-17T02:00:00+08:00");
  assert.equal(daysUntil("2026-09-17", earlyMorning), 0);
  assert.equal(daysUntil("2026-09-18", earlyMorning), 1);
  assert.equal(daysUntil("2026-09-16", earlyMorning), -1);
  assert.equal(daysUntil(addDays(todayISO(earlyMorning), 6), earlyMorning), 6, "新加的 6 天间隔确实是 6 天后");
});

test("非法日期与旧实现一样得到不可用的结果，不抛异常", () => {
  for (const value of [undefined, null, "", "2026-9-17", "2026-09-17T08:00:00.000Z", "昨天"]) {
    assert.ok(Number.isNaN(parseLocalDate(value).getTime()), String(value));
    assert.ok(Number.isNaN(daysUntil(value as string)), String(value));
  }
  // 过滤条件 `daysUntil(x) <= 0` / `> 0` 对 NaN 都是 false，与旧实现相同
  assert.equal(daysUntil(undefined as unknown as string) <= 0, false);
});

test("localDateISO 补零；formatShort 保持原格式", () => {
  assert.equal(localDateISO(new Date(2026, 0, 5)), "2026-01-05");
  assert.equal(formatShort("2026-09-07"), "9月7日");
});
