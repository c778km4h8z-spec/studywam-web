import test from "node:test";
import assert from "node:assert/strict";
import {
  HISTORY_TITLE_MAX_LENGTH,
  HISTORY_TYPES,
  fallbackHistoryTitle,
  historyProblemForWrongBook,
  historyMatchesQuery,
  historyTypeForSession,
  isHistoryType,
  normalizeHistoryTitle,
  parseGeneratedHistoryTitle,
  recentHistory,
} from "../src/history.ts";

test("recent history shares stable merged ordering, bounds and preserves source", () => {
  const sessions = [
    { id: "solve", historyType: "solve", createdAt: "2026-10-01" },
    { id: "chat", historyType: "chat", createdAt: "2026-09-01", updatedAt: "2026-10-05" },
    { id: "explain", historyType: "explain", createdAt: "2026-10-03" },
  ];
  assert.deepEqual(recentHistory(sessions, 2).map(s=>s.id), ["chat", "explain"]);
  assert.deepEqual(sessions.map(s=>s.id), ["solve", "chat", "explain"]);
  assert.equal(recentHistory(sessions).length, 3);assert.deepEqual(recentHistory(sessions, -1), []);
  assert.deepEqual(recentHistory([{id:"a"},{id:"b"}]).map(s=>s.id), ["a","b"]);
});

test("历史记录类型兼容旧版并区分做题和讲题", () => {
  assert.equal(historyTypeForSession({}), HISTORY_TYPES.solve);
  assert.equal(historyTypeForSession({ historyType: "explain" }), HISTORY_TYPES.explain);
  assert.equal(historyTypeForSession({ historyType: "unknown" }), HISTORY_TYPES.solve);
  // 聊天是第三种历史：认不出它，聊天记录会被当成做题记录，
  // "继续对话"就会把一段闲聊恢复到做题页的引导流程里。
  assert.equal(historyTypeForSession({ historyType: "chat" }), HISTORY_TYPES.chat);
  assert.equal(HISTORY_TYPES.chat, "chat");
  assert.equal(isHistoryType("solve"), true);
  assert.equal(isHistoryType("explain"), true);
  assert.equal(isHistoryType("unknown"), false);
});

test("从同一次回答末尾解析历史标题，并移除标题元数据", () => {
  const parsed = parseGeneratedHistoryTitle("先问一个问题。\n\n标题：二次函数求根方法与技巧");

  assert.equal(parsed.text, "先问一个问题。");
  assert.equal(parsed.title, "二次函数求根方法与技");
  // 宽度上限：10 个汉字；英文约 20 个字符，不从单词中间截断。
  assert.equal(Array.from(parsed.title).length, HISTORY_TITLE_MAX_LENGTH / 2);
  const english = parseGeneratedHistoryTitle("Let's start.\n\n标题：Quadratic roots by completing the square");
  assert.equal(english.text, "Let's start.");
  assert.equal(english.title, "Quadratic roots by");
  // 英文界面下模型偶尔把前缀写成 Title:，同样识别。
  assert.deepEqual(parseGeneratedHistoryTitle("Good.\nTitle: Vertex form"), { text: "Good.", title: "Vertex form" });
});

test("历史标题格式不匹配时保留回答并回退到截断标题", () => {
  const reply = "这是没有固定标题格式的回答";

  assert.deepEqual(parseGeneratedHistoryTitle(reply), { text: reply, title: "" });
  assert.equal(fallbackHistoryTitle("这是一段很长很长的题目描述"), "这是一段很长很长的…");
  assert.equal(normalizeHistoryTitle("  标题示例。  "), "标题示例");
});

test("历史搜索同时支持题目文字、对话文字和生成时间", () => {
  const session = {
    title: "求导规则",
    problem: "判断函数在区间上的单调性",
    createdAt: "2026-09-03T12:07:00.000Z",
    updatedAt: "2026-09-03T12:08:00.000Z",
    messages: [{ role: "assistant", displayText: "先看导数的正负。" }],
  };

  assert.equal(historyMatchesQuery(session, "单调性"), true);
  assert.equal(historyMatchesQuery(session, "导数"), true);
  assert.equal(historyMatchesQuery(session, "2026-09-03"), true);
  assert.equal(historyMatchesQuery(session, "9月3日"), true);
  assert.equal(historyMatchesQuery(session, "12:07"), true);
  assert.equal(historyMatchesQuery(session, "不存在的内容"), false);
  assert.equal(historyMatchesQuery(session, "   "), true);
});

test("历史加入错题本时保留题目文字，并为异常记录提供稳定回退", () => {
  assert.equal(
    historyProblemForWrongBook({ problem: "  判断函数的单调性  " }),
    "判断函数的单调性"
  );
  assert.equal(historyProblemForWrongBook({ hadImage: true }), "图片题目");
  assert.equal(historyProblemForWrongBook({}), "未命名题目");
});
