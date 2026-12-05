import test from "node:test";
import assert from "node:assert/strict";
import {
  findLastStoppedSolveSession,
  relativeStoppedTime,
} from "../src/solve/lastStopped.ts";

const now = Date.parse("2026-09-13T12:00:00.000Z");
const user = (displayText: string) => ({ role: "user", displayText });
const assistant = (displayText: string) => ({ role: "assistant", displayText });

test("上次停在哪里只把 solve 的未完成会话放进候选，完成会话和聊天排除", () => {
  const candidate = findLastStoppedSolveSession([
    {
      id: "chat",
      historyType: "chat",
      completed: false,
      updatedAt: "2026-09-13T11:59:00.000Z",
      messages: [user("闲聊"), assistant("回复")],
    },
    {
      id: "done",
      historyType: "solve",
      completed: true,
      updatedAt: "2026-09-13T11:58:00.000Z",
      messages: [user("已完成")],
    },
    {
      id: "open",
      historyType: "solve",
      completed: false,
      title: "二次函数求根",
      lastStoppedAt: "2026-09-13T11:50:00.000Z",
      messages: [user("题目"), assistant("下一步是什么？")],
    },
  ], now);

  assert.equal(candidate?.session.id, "open");
  assert.equal(candidate?.title, "二次函数求根");
  assert.equal(candidate?.certainty, "resume");
  assert.equal(candidate?.relativeTime, "10 分钟前");
});

test("没有真实 open turn 时最多给查看入口，不伪造继续点；旧数据没有完成标记不猜", () => {
  const uncertain = findLastStoppedSolveSession([
    {
      id: "uncertain",
      historyType: "solve",
      completed: false,
      problem: "一个很长很长的题目标题",
      lastStoppedAt: "2026-09-13T11:00:00.000Z",
      messages: [user("题目"), assistant("下一步是什么？"), user("我已经算出来了")],
    },
    {
      id: "old-unknown",
      historyType: "solve",
      problem: "旧记录",
      updatedAt: "2026-09-13T10:00:00.000Z",
      messages: [user("题目"), assistant("没有完成标记")],
    },
  ], now);
  assert.equal(uncertain?.session.id, "uncertain");
  assert.equal(uncertain?.certainty, "view");
  assert.equal(uncertain?.title, "一个很长很长的题目…");
  assert.equal(findLastStoppedSolveSession([
    { id: "old-unknown", historyType: "solve", messages: [user("题目")] },
  ], now), null);
});

test("上次停留时间使用相对时间，不依赖墙钟差来计算学习时长", () => {
  assert.equal(relativeStoppedTime("2026-09-13T11:59:30.000Z", now), "刚刚");
  assert.equal(relativeStoppedTime("2026-09-13T11:00:00.000Z", now), "1 小时前");
  assert.equal(relativeStoppedTime("2026-09-01T11:00:00.000Z", now), "9月1日");
  assert.equal(relativeStoppedTime("坏数据", now), "时间未知");
});
