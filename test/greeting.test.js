import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  CHAT_GREETING_PERIODS,
  getSessionGreeting,
  GREETING_PERIODS,
  greetingPeriodAt,
  SOLVE_GREETING_PERIODS,
} from "../src/solve/greeting.ts";

function localDateAt(hour) {
  return new Date(2026, 8, 4, hour, 0, 0);
}

test("本地时间覆盖七个问候时段", () => {
  assert.equal(GREETING_PERIODS.length, 7);
  for (const period of GREETING_PERIODS) assert.ok(period.phrases.length > 0);

  assert.equal(greetingPeriodAt(localDateAt(0)).id, "late-night");
  assert.equal(greetingPeriodAt(localDateAt(5)).id, "late-night");
  assert.equal(greetingPeriodAt(localDateAt(6)).id, "early-morning");
  assert.equal(greetingPeriodAt(localDateAt(9)).id, "morning");
  assert.equal(greetingPeriodAt(localDateAt(12)).id, "noon");
  assert.equal(greetingPeriodAt(localDateAt(14)).id, "afternoon");
  assert.equal(greetingPeriodAt(localDateAt(18)).id, "evening");
  assert.equal(greetingPeriodAt(localDateAt(22)).id, "night");
  assert.equal(greetingPeriodAt(localDateAt(23)).id, "night");
});

test("同一次浏览器会话固定同一句问候", () => {
  const values = new Map();
  const storage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, value); },
  };

  const first = getSessionGreeting({
    date: localDateAt(18),
    storage,
    scope: "user-1",
    random: () => 0.2,
  });
  const afterTabSwitch = getSessionGreeting({
    date: localDateAt(23),
    storage,
    scope: "user-1",
    random: () => 0.9,
  });

  assert.deepEqual(afterTabSwitch, first);
});

test("问候语只用按时段的直述问候，不用寒暄或拟人句（2026-10-16）", () => {
  for (const period of [...SOLVE_GREETING_PERIODS, ...CHAT_GREETING_PERIODS]) {
    assert.ok(period.phrases.length >= 1);
    for (const phrase of period.phrases) {
      assert.ok(phrase.length <= 4, phrase);
      assert.doesNotMatch(phrase, /[？?，,]|吗|吧|我/);
    }
  }
});

test("账号流程不要求或保存用户称呼", async () => {
  const sources = await Promise.all([
    readFile(new URL("../src/main.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/auth/AuthScreen.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/auth/AuthContext.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/account/MyPage.tsx", import.meta.url), "utf8"),
  ]);
  const accountSource = sources.join("\n");
  assert.doesNotMatch(accountSource, /preferred_name|PreferredName|preferredName/);
});

test("做题问候不再替用户假设有一叠作业等着挑", () => {
  for (const period of SOLVE_GREETING_PERIODS) {
    for (const phrase of period.phrases) {
      // "先看哪道题""今天从哪一道开始"这类句子，是在用户什么都还没给的时候
      // 追问他挑哪一道；打开应用第一眼看到它并不友好。
      assert.doesNotMatch(phrase, /哪道|哪一道/);
    }
  }
});

test("聊天有自己的一池问候，不谈题也不催促", () => {
  assert.equal(CHAT_GREETING_PERIODS.length, SOLVE_GREETING_PERIODS.length);
  const chatPhrases = CHAT_GREETING_PERIODS.flatMap((period) => period.phrases);
  for (const phrase of chatPhrases) {
    assert.doesNotMatch(phrase, /题/);
    assert.ok(phrase.length <= 14);
  }
  // 两个场景各挑各的，同一个时段也不会被对方的选择覆盖。
  const values = new Map();
  const storage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, value); },
  };
  const solve = getSessionGreeting({ date: localDateAt(18), storage, scope: "u", random: () => 0.1 });
  const chat = getSessionGreeting({ date: localDateAt(18), storage, scope: "u", scene: "chat", random: () => 0.1 });
  assert.ok(SOLVE_GREETING_PERIODS.some((p) => p.phrases.includes(solve.text)));
  assert.ok(CHAT_GREETING_PERIODS.some((p) => p.phrases.includes(chat.text)));
  assert.equal(values.size, 2);
  // 再取一次仍然是各自那一句。
  assert.deepEqual(getSessionGreeting({ date: localDateAt(23), storage, scope: "u" }), solve);
  assert.deepEqual(
    getSessionGreeting({ date: localDateAt(23), storage, scope: "u", scene: "chat" }),
    chat,
  );
  // 未知场景回退到做题池，不抛错。
  const fallback = getSessionGreeting({ date: localDateAt(18), storage: null, scene: "unknown" });
  assert.ok(SOLVE_GREETING_PERIODS.some((p) => p.phrases.includes(fallback.text)));
  assert.equal(greetingPeriodAt(localDateAt(18), "chat").id, "evening");
  assert.equal(GREETING_PERIODS, SOLVE_GREETING_PERIODS);
});
