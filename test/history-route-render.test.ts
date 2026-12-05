import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { renderRouteAtPath } from "./support-route-render.ts";

const noop = () => {};

function HistorySessionListStub({
  sessions = [],
  emptyText,
}: {
  sessions?: Array<{ id?: string; title?: string; problem?: string }>;
  emptyText?: string;
}) {
  if (sessions.length === 0) return React.createElement("p", { "data-testid": "history-empty" }, emptyText);
  return React.createElement(
    "ul",
    { "data-testid": "history-list" },
    sessions.map((session) => React.createElement(
      "li",
      { key: session.id, "data-testid": `history-${session.id}` },
      session.title || session.problem || session.id,
    )),
  );
}

function historyProps(overrides: Record<string, unknown> = {}) {
  return {
    SUBJECTS: { math: { label: "数学" } },
    subject: "math",
    historySessions: [
      {
        id: "solve-1",
        type: "solve",
        subject: "math",
        title: "二次函数的顶点",
        problem: "求二次函数顶点",
        updatedAt: "2026-09-14T09:00:00.000Z",
      },
      {
        id: "chat-1",
        type: "chat",
        subject: "general",
        title: "复习安排",
        problem: "安排本周复习",
        updatedAt: "2026-09-13T09:00:00.000Z",
      },
    ],
    handleClearHistory: noop,
    localStorageError: "",
    historyReady: true,
    subjectSolveHistory: [
      { id: "solve-1", type: "solve", subject: "math", title: "二次函数的顶点", problem: "求二次函数顶点" },
    ],
    subjectExplainHistory: [],
    chatHistory: [
      { id: "chat-1", type: "chat", subject: "general", title: "复习安排", problem: "安排本周复习" },
    ],
    HISTORY_TYPE_LABELS: { solve: "做题历史", explain: "讲题历史", chat: "聊天记录" },
    handleDeleteHistory: noop,
    onRenameHistory: noop,
    handleAddHistoryToWrongBook: noop,
    addingHistoryId: null,
    isHistoryLinked: () => false,
    onContinueHistorySession: noop,
    continuingHistoryId: null,
    focusSessionId: "",
    HistorySessionList: HistorySessionListStub,
    onBack: noop,
    ...overrides,
  };
}

test("/history 由 Router 挂载历史管理页，并保留综合、分类、搜索和清空入口", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/history", { history: historyProps() });

    assert.match(rendered, /数学 · 历史记录/);
    assert.match(rendered, /搜索历史/);
    assert.match(rendered, /综合记录/);
    assert.match(rendered, /做题历史/);
    assert.match(rendered, /聊天记录/);
    assert.match(rendered, /二次函数的顶点/);
    assert.match(rendered, /清空历史/);
  } finally {
    await vite.close();
  }
});

test("历史尚未恢复时不把空态误报成无记录", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const rendered = await renderRouteAtPath(vite, "/history", {
      history: historyProps({ historyReady: false }),
    });

    assert.match(rendered, /正在读取历史记录/);
    assert.doesNotMatch(rendered, /还没有数学历史记录/);
  } finally {
    await vite.close();
  }
});
