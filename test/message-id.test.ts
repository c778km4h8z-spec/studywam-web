import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isStableMessageId, makeMessageId } from "../src/messageId.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { buildExplainHistoryMessages } from "../src/explain/explainHistory.ts";
import { toCloudRecord } from "../src/cloudStudySync.ts";

test("新消息使用本地生成的稳定格式，legacy 位置 id 不算稳定证据", () => {
  const first = makeMessageId();
  const second = makeMessageId();

  assert.match(first, /^msg-\d+-/);
  assert.notEqual(first, second);
  assert.equal(isStableMessageId(first), true);
  assert.equal(isStableMessageId("legacy:session-old:0"), false);
  assert.equal(isStableMessageId(""), false);
});

test("History 持久化保留原消息 id，不把 id 写进图片内容", () => {
  const id = makeMessageId();
  const records = buildHistoryMessageRecords([
    {
      id,
      role: "user",
      displayText: "题目",
      imageDataUrls: ["data:image/png;base64,not-persisted"],
    },
  ]);

  assert.equal(records[0].id, id);
  assert.equal(records[0].imageCount, 1);
  assert.doesNotMatch(JSON.stringify(records[0]), /data:image|base64/i);
});

test("W04 评价随本地历史保存和恢复，并继续绑定原消息 id", async () => {
  const records = buildHistoryMessageRecords([{
    id: "msg-answer", role: "user", displayText: "我会令 y=0",
    evaluation: { schemaVersion: 1, source: "ai", targetMessageId: "msg-answer", verdict: "got_it" },
  }]);
  assert.equal((records[0].evaluation as any).targetMessageId, "msg-answer");
  const restored = await restoreHistoryMessages({ id: "session-evidence", messages: records }, {
    getImage: async () => null,
    readImage: async () => { throw new Error("不应读取图片"); },
  });
  assert.equal(restored[0].id, "msg-answer");
  assert.equal((restored[0].evaluation as any).targetMessageId, "msg-answer");
});

test("旧 History 缺失 id 时使用 legacy 位置标识，并保留已有 id", async () => {
  const restored = await restoreHistoryMessages(
    {
      id: "session-old",
      messages: [
        { role: "user", displayText: "旧题" },
        { id: "msg-existing", role: "assistant", displayText: "回复" },
      ],
    },
    {
      getImage: async () => null,
      readImage: async () => {
        throw new Error("没有图片时不应读取图片");
      },
    },
  );

  assert.equal(restored[0].id, "legacy:session-old:0");
  assert.equal(isStableMessageId(restored[0].id), false);
  assert.equal(restored[1].id, "msg-existing");
});

test("讲题历史重写时首两条基础消息沿用原 id，追问也保留原 id", () => {
  const first = buildExplainHistoryMessages({
    question: "题目",
    explanation: "我的思路",
    feedback: "检查结果",
  });
  const second = buildExplainHistoryMessages({
    question: "题目",
    explanation: "我的思路",
    feedback: "检查结果",
    baseMessageIds: [first[0].id, first[1].id],
    followUps: [{ id: "msg-follow", role: "user", displayText: "追问" }],
  });

  assert.deepEqual(
    second.map((message) => message.id),
    [first[0].id, first[1].id, "msg-follow"],
  );
});

test("消息 id 不进入现有 study_records 云端摘要 payload", () => {
  const messageId = makeMessageId();
  const record = toCloudRecord("history", {
    id: "history-local-1",
    subject: "math",
    historyType: "solve",
    problem: "题目",
    updatedAt: "2026-09-13T00:00:00.000Z",
    messages: [
      { id: messageId, role: "user", displayText: "题目" },
      { id: makeMessageId(), role: "assistant", displayText: "回答" },
    ],
  });

  assert.ok(record);
  assert.equal(record.payload.messages, undefined);
  assert.doesNotMatch(JSON.stringify(record.payload), new RegExp(messageId));
});

test("三个实时消息写入路径都依赖共享的消息 id 生成器", async () => {
  const paths = [
    "../src/solve/useSolveSession.ts",
    "../src/chat/useChatThread.ts",
    "../src/explain/useExplainSession.ts",
  ];
  for (const path of paths) {
    const source = await readFile(new URL(path, import.meta.url), "utf8");
    assert.match(source, /makeMessageId/);
  }
});
