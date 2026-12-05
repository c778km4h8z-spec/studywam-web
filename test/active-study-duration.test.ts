import test from "node:test";
import assert from "node:assert/strict";
import {
  createActiveStudyDuration,
  normalizeActiveDuration,
} from "../src/solve/activeStudyDuration.ts";

class MemoryStorage {
  values = new Map<string, string>();

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }

  removeItem(key: string) {
    this.values.delete(key);
  }
}

test("活动学习时长使用单调时钟，只累计可确认的前进时间", () => {
  const storage = new MemoryStorage();
  let monotonic = 100;
  let wall = 10_000;
  const tracker = createActiveStudyDuration({
    ownerId: "user-a",
    sessionId: "session-a",
    tabId: "tab-a",
    storage,
    now: () => monotonic,
    leaseNow: () => wall,
  });

  assert.equal(tracker.getDuration(), 0);
  assert.equal(tracker.resume(), true);
  monotonic += 1_250;
  assert.equal(tracker.tick(), 1_250);
  // 单调时钟倒退或同一刻重复 tick 都不能制造负时长或重复时长。
  monotonic -= 400;
  assert.equal(tracker.tick(), 1_250);
  monotonic += 400;
  assert.equal(tracker.tick(), 1_250);
  monotonic += 750;
  wall += 2_000;
  assert.equal(tracker.pause(), 2_000);
  assert.equal(tracker.isRunning(), false);
});

test("同一账号同一会话跨标签页互斥，丢失 lease 时丢弃不确定尾段", () => {
  const storage = new MemoryStorage();
  let monotonic = 0;
  let wall = 20_000;
  const options = {
    ownerId: "user-a",
    sessionId: "session-a",
    storage,
    now: () => monotonic,
    leaseNow: () => wall,
    leaseMs: 10_000,
  };
  const first = createActiveStudyDuration({ ...options, tabId: "tab-a" });
  const second = createActiveStudyDuration({ ...options, tabId: "tab-b" });

  assert.equal(first.resume(), true);
  assert.equal(second.resume(), false);
  monotonic += 1_000;
  assert.equal(first.tick(), 1_000);
  // 模拟另一个标签页赢得竞态；first 不能把这 500ms 算进自己。
  storage.setItem(
    "studywam-active-duration-lease-v1:user-a:session-a",
    JSON.stringify({ tabId: "tab-b", expiresAt: wall + 10_000 }),
  );
  monotonic += 500;
  assert.equal(first.tick(), 1_000);
  assert.equal(first.isRunning(), false);
  assert.equal(second.resume(), true);
  second.pause();
});

test("不可用 storage 时保守不计，释放后另一个标签页可以接手", () => {
  let monotonic = 0;
  const unavailable = createActiveStudyDuration({
    ownerId: "user-a",
    sessionId: "session-a",
    tabId: "tab-a",
    storage: null,
    now: () => monotonic,
  });
  assert.equal(unavailable.resume(), false);
  monotonic += 3_000;
  assert.equal(unavailable.tick(), 0);

  assert.equal(normalizeActiveDuration(undefined), null);
  assert.equal(normalizeActiveDuration(0), null);
  assert.equal(normalizeActiveDuration(-1), null);
  assert.equal(normalizeActiveDuration("60000"), 60_000);
  assert.equal(normalizeActiveDuration(Infinity), null);
});

