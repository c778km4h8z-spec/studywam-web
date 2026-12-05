import test from "node:test";
import assert from "node:assert/strict";
import {
  CLOUD_SYNC_MAX_PAYLOAD_BYTES,
  buildLocalCloudRecords,
  createCloudStudySync,
  createCloudTombstone,
  mergeCloudStudyRecords,
  toCloudRecord,
} from "../src/cloudStudySync.ts";

class MemoryStorage {
  constructor() {
    this.values = new Map();
  }

  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }

  setItem(key, value) {
    this.values.set(key, String(value));
  }
}

function response(body, status = 200) {
  if (Array.isArray(body.failed)) body = { ok: true, action: "push", pushed: 0, skipped: 0,
    received: (body.pushed || 0) + (body.skipped || 0) + body.failed.length, ...body };
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

function simpleRecord(updatedAt = "2026-09-02T00:00:01.000Z") {
  return {
    recordType: "mistake",
    localId: "entry-1",
    subject: "math",
    updatedAt,
    createdAt: updatedAt,
    deletedAt: null,
    payload: { id: "entry-1", problem: "题目", dateAdded: "2026-09-01", updatedAt },
  };
}

test("本地云记录只保留历史摘要，并剥离图片二进制", () => {
  const records = buildLocalCloudRecords({
    entries: [{
      id: "entry-1",
      subject: "math",
      problem: "题目",
      dateAdded: "2026-09-01",
      imageIds: ["image-1"],
      imageDataUrls: ["data:image/png;base64,not-uploaded"],
    }],
    flashcards: [{ id: "card-1", front: "前", back: "后", dateAdded: "2026-09-01" }],
    historySessions: [{
      id: "history-1",
      subject: "physics",
      historyType: "explain",
      title: "速度问题",
      problem: "求速度",
      hadImage: true,
      updatedAt: "2026-09-02T00:00:02.000Z",
      messages: [
        { role: "user", displayText: "我的讲解" },
        { role: "assistant", displayText: "结论" },
      ],
    }],
  });

  assert.equal(records.length, 3);
  assert.equal(records[0].payload.imageDataUrls, undefined);
  assert.deepEqual(records[0].payload.imageIds, ["image-1"]);
  assert.deepEqual(records[2].payload, {
    title: "速度问题",
    question: "求速度",
    conclusion: "结论",
    subject: "physics",
    timestamp: "2026-09-02T00:00:02.000Z",
    hadImage: true,
    historyType: "explain",
  });
  assert.equal(records[2].payload.messages, undefined);
});

test("讲题历史会 trim 并恢复 explanation，solve/chat 不携带该字段", () => {
  const explanation = "  先列出已知条件，再代入公式。\n最后检查单位。  ";
  const explainRecord = toCloudRecord("history", {
    id: "explain-history-1",
    subject: "physics",
    historyType: "explain",
    problem: "求速度",
    explanation,
    hadImage: true,
    updatedAt: "2026-09-02T00:00:02.000Z",
    messages: [
      {
        role: "user",
        displayText: "题目：求速度\n\n我的讲解：先列出已知条件",
        imageDataUrls: ["data:image/png;base64,not-uploaded"],
      },
      { role: "assistant", displayText: "结论：答案是 10" },
    ],
  });

  assert.equal(explainRecord.payload.explanation, explanation.trim());
  assert.equal(explainRecord.payload.messages, undefined);
  assert.equal(explainRecord.payload.imageDataUrls, undefined);

  const restored = mergeCloudStudyRecords(
    { entries: [], flashcards: [], historySessions: [] },
    [explainRecord],
    { historyOwnerId: "restored-user" },
  ).historySessions[0];
  assert.equal(restored.explanation, explanation.trim());
  assert.equal(
    restored.messages[0].displayText,
    `题目：求速度\n\n我的讲解：${explanation.trim()}`,
  );

  for (const historyType of ["solve", "chat"]) {
    const otherRecord = toCloudRecord("history", {
      id: `${historyType}-history-1`,
      subject: "math",
      historyType,
      problem: "题目",
      explanation: "不应上传到这个历史类型",
      updatedAt: "2026-09-02T00:00:02.000Z",
      messages: [{ role: "assistant", displayText: "结论" }],
    });
    assert.equal(otherRecord.payload.explanation, undefined);
  }
});

test("缺少或为空的旧版 explanation 可以兼容恢复", () => {
  const legacy = mergeCloudStudyRecords(
    { entries: [], flashcards: [], historySessions: [] },
    [{
      recordType: "history",
      localId: "legacy-explain-history",
      subject: "math",
      updatedAt: "2026-09-02T00:00:02.000Z",
      createdAt: "2026-09-02T00:00:01.000Z",
      payload: {
        question: "旧讲题题目",
        conclusion: "旧 AI 反馈",
        historyType: "explain",
      },
    }],
    { historyOwnerId: "restored-user" },
  ).historySessions[0];
  assert.equal(legacy.explanation, "");
  assert.equal(legacy.messages[0].displayText, "题目：旧讲题题目");

  const empty = toCloudRecord("history", {
    id: "empty-explain-history",
    subject: "math",
    historyType: "explain",
    problem: "空讲解题目",
    explanation: " \n\t ",
    updatedAt: "2026-09-02T00:00:02.000Z",
    messages: [{ role: "assistant", displayText: "反馈" }],
  });
  assert.equal(empty.payload.explanation, undefined);

  const oldWithoutType = mergeCloudStudyRecords(
    { entries: [], flashcards: [], historySessions: [] },
    [{
      recordType: "history",
      localId: "legacy-no-type-history",
      subject: "math",
      updatedAt: "2026-09-02T00:00:02.000Z",
      payload: { question: "旧做题题目", conclusion: "反馈" },
    }],
  ).historySessions[0];
  assert.equal(oldWithoutType.historyType, "solve");
  assert.equal(Object.prototype.hasOwnProperty.call(oldWithoutType, "explanation"), false);
});

test("批量找错题来源标记会随错题云记录保留", () => {
  const record = toCloudRecord("mistake", {
    id: "entry-batch",
    subject: "math",
    problem: "第 3 题",
    source: "batch_check",
    dateAdded: "2026-09-04",
  });
  assert.equal(record.payload.source, "batch_check");

  const legacy = toCloudRecord("mistake", {
    id: "entry-legacy",
    subject: "math",
    problem: "旧错题",
    dateAdded: "2026-09-04",
  });
  assert.equal(legacy.payload.source, "manual");
});

test("错题和卡片同步不外传本地证据字段，但保留公共记录字段；卡点以归一化形状上云", () => {
  const record = toCloudRecord("mistake", {
    id: "entry-local-only",
    problem: "题目",
    dateAdded: "2026-09-04",
    status: "pending",
    stuckPoint: { text: "卡在代入", source: "ai" },
    evaluation: { targetMessageId: "msg-1", verdict: "stuck" },
    annotation: { ranges: [{ start: 1, end: 2 }] },
    contextTarget: { kind: "wrong", id: "entry-source" },
    nested: { activeDurationMs: 99, keep: "公共字段" },
  });

  assert.equal(record.payload.problem, "题目");
  assert.equal(record.payload.status, "pending");
  assert.deepEqual(record.payload.stuckPoint, { text: "卡在代入", source: "ai", confirmed: false });
  assert.equal(record.payload.evaluation, undefined);
  assert.equal(record.payload.annotation, undefined);
  assert.equal(record.payload.contextTarget, undefined);
  assert.equal(record.payload.nested.activeDurationMs, undefined);
  assert.equal(record.payload.nested.keep, "公共字段");
});

test("云端入站不能伪造本地证据，已有证据的嵌套字段也要保留", () => {
  const merged = mergeCloudStudyRecords(
    {
      entries: [{
        id: "entry-nested-evidence",
        problem: "本地题目",
        localMeta: { stuckPoint: { text: "本地卡点" }, keep: "本地说明" },
        updatedAt: "2026-09-01T00:00:00.000Z",
      }],
      flashcards: [],
      historySessions: [],
    },
    [{
      recordType: "mistake",
      localId: "entry-nested-evidence",
      updatedAt: "2026-09-02T00:00:00.000Z",
      createdAt: "2026-09-01T00:00:00.000Z",
      payload: {
        problem: "云端新题目",
        localMeta: { stuckPoint: { text: "云端伪造" }, keep: "云端公共说明" },
        evaluation: { targetMessageId: "msg-cloud", verdict: "got_it" },
        nested: { annotations: [{ start: 0, end: 1 }], keep: "公共字段" },
      },
    }],
  );

  const entry = merged.entries[0];
  assert.equal(entry.problem, "云端新题目");
  assert.deepEqual(entry.localMeta, {
    stuckPoint: { text: "本地卡点" },
    keep: "云端公共说明",
  });
  assert.equal(entry.evaluation, undefined);
  assert.deepEqual(entry.nested, { keep: "公共字段" });
});

test("云端公共字段更新不会覆盖本地错题证据字段", () => {
  const merged = mergeCloudStudyRecords(
    {
      entries: [{
        id: "entry-evidence",
        problem: "本地题目",
        stuckPoint: { text: "学生确认的卡点", confirmed: true },
        annotation: { text: "本地批注" },
        updatedAt: "2026-09-01T00:00:00.000Z",
      }],
      flashcards: [],
      historySessions: [],
    },
    [{
      recordType: "mistake",
      localId: "entry-evidence",
      updatedAt: "2026-09-02T00:00:00.000Z",
      createdAt: "2026-09-01T00:00:00.000Z",
      payload: { problem: "云端新题目", status: "review" },
    }],
  );

  assert.equal(merged.entries[0].problem, "云端新题目");
  assert.equal(merged.entries[0].status, "review");
  assert.deepEqual(merged.entries[0].stuckPoint, { text: "学生确认的卡点", confirmed: true });
  assert.deepEqual(merged.entries[0].annotation, { text: "本地批注" });
});

test("卡点上云：非法形状不外传，清除墓碑照常同步，卡片不带卡点", () => {
  const invalid = toCloudRecord("mistake", {
    id: "entry-bad-stuck", problem: "题", dateAdded: "2026-09-04",
    stuckPoint: { text: "x", source: "someone", extra: "不该出现" },
  });
  assert.equal(invalid.payload.stuckPoint, undefined);

  const cleared = toCloudRecord("mistake", {
    id: "entry-cleared", problem: "题", dateAdded: "2026-09-04",
    stuckPoint: { text: "", source: "student", confirmed: false, cleared: true },
  });
  assert.deepEqual(cleared.payload.stuckPoint, { text: "", source: "student", confirmed: false, cleared: true });

  const card = toCloudRecord("flashcard", {
    id: "card-stuck", front: "正面", stuckPoint: { text: "卡", source: "student", confirmed: true },
  });
  assert.equal(card.payload.stuckPoint, undefined);
});

test("卡点入站：新设备拿到卡点，学生确认的卡点不被未确认 AI 建议覆盖，清除会同步", () => {
  const cloud = (localId, stuckPoint, updatedAt = "2026-09-02T00:00:00.000Z") => ({
    recordType: "mistake", localId, updatedAt, createdAt: "2026-09-01T00:00:00.000Z",
    payload: { problem: "云端题目", stuckPoint },
  });
  const merged = mergeCloudStudyRecords(
    {
      entries: [
        { id: "student", problem: "题", stuckPoint: { text: "我卡在换元", source: "student", confirmed: true }, updatedAt: "2026-09-01T00:00:00.000Z" },
        { id: "to-clear", problem: "题", stuckPoint: { text: "旧卡点", source: "student", confirmed: true }, updatedAt: "2026-09-01T00:00:00.000Z" },
        { id: "edited", problem: "题", stuckPoint: { text: "旧说法", source: "student", confirmed: true }, updatedAt: "2026-09-01T00:00:00.000Z" },
      ],
      flashcards: [],
      historySessions: [],
    },
    [
      cloud("fresh", { text: "不会配方", source: "student", confirmed: true }),
      cloud("student", { text: "AI 猜的卡点", source: "ai", confirmed: false }),
      cloud("to-clear", { text: "", source: "student", confirmed: false, cleared: true }),
      cloud("edited", { text: "新说法", source: "student", confirmed: true }),
      cloud("forged", { text: "伪造", source: "admin", injected: true }),
    ],
  );
  const byId = Object.fromEntries(merged.entries.map((entry) => [entry.id, entry]));
  assert.deepEqual(byId.fresh.stuckPoint, { text: "不会配方", source: "student", confirmed: true });
  assert.deepEqual(byId.student.stuckPoint, { text: "我卡在换元", source: "student", confirmed: true });
  assert.equal(byId["to-clear"].stuckPoint.cleared, true);
  assert.equal(byId.edited.stuckPoint.text, "新说法");
  assert.equal(byId.forged.stuckPoint, undefined);
});

test("云端较新版本合并到本地，较旧版本和旧墓碑不会覆盖当前记录", () => {
  const current = {
    entries: [{ id: "entry-1", problem: "本地新版本", updatedAt: "2026-09-02T00:00:10.000Z" }],
    flashcards: [],
    historySessions: [],
  };
  const merged = mergeCloudStudyRecords(current, [
    {
      ...simpleRecord("2026-09-02T00:00:05.000Z"),
      payload: { problem: "云端旧版本" },
    },
    {
      ...simpleRecord("2026-09-02T00:00:11.000Z"),
      payload: { problem: "云端新版本" },
    },
    createCloudTombstone({
      recordType: "mistake",
      localId: "entry-1",
      updatedAt: "2026-09-02T00:00:09.000Z",
    }),
  ]);

  assert.equal(merged.entries[0].problem, "云端新版本");
  assert.equal(merged.changes.entriesDeleted.length, 0);
});

test("30 秒防抖只在到点后同步，成功后队列清空", async () => {
  const storage = new MemoryStorage();
  const calls = [];
  const controller = createCloudStudySync({
    storage,
    debounceMs: 5,
    now: () => new Date("2026-09-02T00:00:20.000Z"),
    fetchImpl: async (_url, init) => {
      const requestBody = JSON.parse(init.body);
      calls.push(requestBody.action);
      if (requestBody.action === "pull") {
        return response({ ok: true, action: "pull", records: [], hasMore: false, syncedAt: "2026-09-02T00:00:20.000Z" });
      }
      return response({ ok: true, action: "push", pushed: requestBody.records.length, failed: [], syncedAt: "2026-09-02T00:00:20.000Z" });
    },
  });
  controller.update({
    userId: "paid-user",
    enabled: true,
    getAccessToken: () => "token",
    readLocalRecords: () => [simpleRecord()],
    applyRemoteRecords: async () => {},
  });

  controller.schedule([simpleRecord()]);
  assert.deepEqual(calls, []);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(calls, ["pull", "push"]);
  assert.deepEqual(controller.getState(), {
    pendingCount: 0,
    permanentCount: 0,
    payloadTooLargeCount: 0,
    lastSyncAt: "2026-09-02T00:00:20.000Z",
    lastPullAt: "2026-09-02T00:00:20.000Z",
    lastError: null,
  });
  controller.destroy();
});

test("云备份关闭时仍保存删除墓碑，重新开启后可以上传", async () => {
  const storage = new MemoryStorage();
  const calls = [];
  const controller = createCloudStudySync({
    storage,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body.action);
      if (body.action === "pull") {
        return response({ records: [], hasMore: false, syncedAt: "2026-09-02T00:00:20.000Z" });
      }
      return response({ failed: [], pushed: body.records.length, syncedAt: "2026-09-02T00:00:21.000Z" });
    },
  });
  controller.update({
    userId: "paid-user",
    enabled: false,
    readOnly: false,
    getAccessToken: () => "token",
  });

  controller.schedule([createCloudTombstone({
    recordType: "history",
    localId: "history-1",
    updatedAt: "2026-09-02T00:00:19.000Z",
  })]);

  assert.equal(controller.getState().pendingCount, 1);
  assert.deepEqual(calls, []);

  controller.update({ enabled: true });
  await controller.flush();

  assert.deepEqual(calls, ["pull", "push"]);
  assert.equal(controller.getState().pendingCount, 0);
  controller.destroy();
});

test("云备份状态收到 401 时透传强制会话刷新并只重试一次", async () => {
  const requests = [];
  let refreshOptions = null;
  let callCount = 0;
  const controller = createCloudStudySync({
    fetchImpl: async (_url, init) => {
      requests.push(init.headers.Authorization);
      callCount += 1;
      return callCount === 1
        ? response({ error: "expired" }, 401)
        : response({ ok: true, action: "status", counts: {}, total: 0 });
    },
  });
  controller.update({
    userId: "paid-user",
    enabled: false,
    getAccessToken: () => "expired-token",
    getSession: async (options) => {
      refreshOptions = options;
      return { access_token: "fresh-token" };
    },
  });

  const result = await controller.getStatus();

  assert.equal(result.ok, true);
  assert.deepEqual(requests, ["Bearer expired-token", "Bearer fresh-token"]);
  assert.deepEqual(refreshOptions, { force: true });
  controller.destroy();
});

test("没有本地修改时，后续同步只拉取更新，不重复上传相同版本", async () => {
  const storage = new MemoryStorage();
  const calls = [];
  const controller = createCloudStudySync({
    storage,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body.action);
      if (body.action === "pull") {
        return response({
          records: [],
          hasMore: false,
          syncedAt: "2026-09-02T00:00:20.000Z",
        });
      }
      return response({
        failed: [],
        pushed: body.records.length,
        syncedAt: "2026-09-02T00:00:21.000Z",
      });
    },
  });
  controller.update({
    userId: "paid-user",
    enabled: true,
    getAccessToken: () => "token",
    readLocalRecords: () => [simpleRecord()],
  });

  await controller.flush();
  await controller.flush();

  assert.deepEqual(calls, ["pull", "push", "pull"]);
  assert.equal(controller.getState().pendingCount, 0);
  controller.destroy();
});

test("旧版待同步队列升级时保留尚未上传的记录", async () => {
  const storage = new MemoryStorage();
  storage.setItem(
    "studywam-cloud-sync-queue-v1:paid-user",
    JSON.stringify({
      version: 1,
      items: [{
        key: "mistake:entry-1",
        record: simpleRecord(),
        attempts: 0,
        status: "pending",
        reason: null,
      }],
      lastPullAt: null,
      lastSyncAt: null,
      lastError: null,
    })
  );
  let pushed = 0;
  const controller = createCloudStudySync({
    storage,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.action === "pull") {
        return response({ records: [], hasMore: false, syncedAt: "2026-09-02T00:00:20.000Z" });
      }
      pushed += body.records.length;
      return response({ failed: [], pushed, syncedAt: "2026-09-02T00:00:21.000Z" });
    },
  });
  controller.update({ userId: "paid-user", enabled: true, getAccessToken: () => "token" });

  await controller.flush();

  assert.equal(pushed, 1);
  assert.equal(JSON.parse(storage.getItem("studywam-cloud-sync-queue-v1:paid-user")).version, 2);
  assert.equal(JSON.parse(storage.getItem("studywam-cloud-sync-queue-v1:paid-user")).retryPolicyVersion, 3);
  controller.destroy();
});

test("超过单条上限直接标记为永久失败，不进入无限重试", async () => {
  const storage = new MemoryStorage();
  const oversized = {
    ...simpleRecord(),
    payload: { text: "x".repeat(CLOUD_SYNC_MAX_PAYLOAD_BYTES + 1) },
  };
  let calls = 0;
  const controller = createCloudStudySync({
    storage,
    fetchImpl: async () => {
      calls += 1;
      return response({ ok: true, action: "pull", records: [], hasMore: false, syncedAt: "2026-09-02T00:00:20.000Z" });
    },
  });
  controller.update({ userId: "paid-user", enabled: true, getAccessToken: () => "token" });
  controller.schedule([oversized]);
  assert.equal(controller.getState().payloadTooLargeCount, 1);
  await controller.flush();
  assert.equal(calls, 1);
  assert.equal(controller.getState().pendingCount, 0);
  assert.equal(controller.getState().permanentCount, 1);
  assert.equal(controller.retryFailed(), 0);
  controller.destroy();
});

test("连续临时失败后记录保持待同步，恢复后继续同步", async () => {
  const storage = new MemoryStorage();
  let pushCalls = 0;
  const controller = createCloudStudySync({
    storage,
    maxAttempts: 3,
    fetchImpl: async (_url, init) => {
      const action = JSON.parse(init.body).action;
      if (action === "pull") return response({ ok: true, action, records: [], hasMore: false, syncedAt: "2026-09-02T00:00:20.000Z" });
      pushCalls += 1;
      if (pushCalls > 3) return response({ failed: [], pushed: 1, syncedAt: "2026-09-02T00:00:21.000Z" });
      return response({ error: "temporarily unavailable", reason: "network_error" }, 503);
    },
  });
  controller.update({ userId: "paid-user", enabled: true, getAccessToken: () => "token" });
  controller.schedule([simpleRecord()]);
  await controller.flush();
  await controller.flush();
  await controller.flush();
  assert.equal(pushCalls, 3);
  assert.equal(controller.getState().pendingCount, 1);
  assert.equal(controller.getState().permanentCount, 0);
  assert.equal(controller.retryFailed(), 0);
  await controller.flush();
  assert.equal(pushCalls, 4);
  assert.equal(controller.getState().pendingCount, 0);
  controller.destroy();
});

test("状态接口不受自动同步开关影响", async () => {
  const calls = [];
  const controller = createCloudStudySync({
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body.action);
      return response({
        ok: true,
        action: "status",
        enabled: true,
        counts: { mistake: 2, flashcard: 3, history: 4 },
        total: 9,
        lastSyncAt: "2026-09-02T00:00:20.000Z",
      });
    },
  });
  controller.update({
    userId: "paid-user",
    enabled: false,
    getAccessToken: () => "token",
  });

  const result = await controller.getStatus();
  assert.deepEqual(calls, ["status"]);
  assert.equal(result.counts.mistake, 2);
  assert.equal(result.total, 9);
  controller.destroy();
});

test("只读同步模式只拉取已备份内容，不把本地新记录排入上传", async () => {
  const calls = [];
  let appliedRecords = null;
  const controller = createCloudStudySync({
    storage: new MemoryStorage(),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body.action);
      return response({
        ok: true,
        action: "pull",
        records: [],
        hasMore: false,
        syncedAt: "2026-09-02T00:00:20.000Z",
      });
    },
  });
  controller.update({
    userId: "expired-user",
    enabled: true,
    readOnly: true,
    getAccessToken: () => "token",
    readLocalRecords: () => [simpleRecord()],
    applyRemoteRecords: async (records) => {
      appliedRecords = records;
      return { localRecords: [simpleRecord()] };
    },
  });

  await controller.flush();
  assert.deepEqual(calls, ["pull"]);
  assert.equal(appliedRecords, null);
  assert.equal(controller.getState().pendingCount, 0);
  controller.destroy();
});

test("墓碑使用删除时间作为逻辑更新时间", () => {
  const tombstone = createCloudTombstone({
    recordType: "flashcard",
    localId: "card-1",
    updatedAt: "2026-09-02T00:00:30.000Z",
  });
  assert.equal(tombstone.deletedAt, tombstone.updatedAt);
  assert.deepEqual(toCloudRecord("mistake", { id: "entry-1", problem: "题目", dateAdded: "2026-09-01" }).payload, {
    id: "entry-1",
    problem: "题目",
    dateAdded: "2026-09-01",
    source: "manual",
  });
});

test("云端恢复的含图错题带友好的本机图片占位标记，标记不回传云端", () => {
  const merged = mergeCloudStudyRecords({ entries: [], flashcards: [], historySessions: [] }, [{
    ...simpleRecord(),
    payload: { id: "entry-1", problem: "含图题", imageIds: ["image-entry-1-0"] },
  }]);

  assert.equal(merged.entries[0].cloudImageMissing, true);
  const outbound = toCloudRecord("mistake", merged.entries[0]);
  assert.equal(outbound.payload.cloudImageMissing, undefined);
  assert.deepEqual(outbound.payload.imageIds, ["image-entry-1-0"]);
});

test("云端历史摘要保留用户自定义名称", () => {
  const merged = mergeCloudStudyRecords({ entries: [], flashcards: [], historySessions: [] }, [{
    recordType: "history",
    localId: "history-renamed",
    subject: "math",
    updatedAt: "2026-09-05T00:00:00.000Z",
    createdAt: "2026-09-04T00:00:00.000Z",
    payload: {
      title: "我改的名称",
      question: "原题目",
      conclusion: "结论",
      historyType: "solve",
    },
  }]);

  assert.equal(merged.historySessions[0].title, "我改的名称");
  assert.equal(merged.historySessions[0].problem, "原题目");
});

test("旧版单图 imageId 作为元数据保留，云端恢复后也能显示图片占位", () => {
  const record = toCloudRecord("mistake", {
    id: "legacy-entry-1",
    problem: "旧版含图题",
    imageId: "image-legacy-entry-1-0",
  });
  assert.equal(record.payload.imageId, "image-legacy-entry-1-0");

  const merged = mergeCloudStudyRecords({ entries: [], flashcards: [], historySessions: [] }, [record]);
  assert.equal(merged.entries[0].cloudImageMissing, true);
});

test("待同步的本地删除不会被旧云端记录复活", async () => {
  const storage = new MemoryStorage();
  const calls = [];
  let appliedRecords = null;
  const controller = createCloudStudySync({
    storage,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body.action);
      if (body.action === "pull") {
        return response({
          records: [{
            ...simpleRecord("2026-09-02T00:00:10.000Z"),
            deletedAt: null,
            payload: { problem: "云端旧记录" },
          }],
          hasMore: false,
          syncedAt: "2026-09-02T00:00:20.000Z",
        });
      }
      assert.equal(body.records[0].deletedAt, "2026-09-02T00:00:21.000Z");
      return response({ failed: [], pushed: 1, syncedAt: "2026-09-02T00:00:22.000Z" });
    },
  });
  controller.update({ userId: "paid-user", enabled: true, getAccessToken: () => "token" });
  controller.schedule([createCloudTombstone({
    recordType: "mistake",
    localId: "entry-1",
    updatedAt: "2026-09-02T00:00:21.000Z",
  })]);
  controller.update({
    applyRemoteRecords: async (records) => {
      appliedRecords = records;
      return { localRecords: [] };
    },
  });
  await controller.flush();
  assert.deepEqual(calls, ["pull", "push"]);
  assert.deepEqual(appliedRecords, null);
  assert.equal(controller.getState().pendingCount, 0);
  controller.destroy();
});

test("停止同步后，进行中的旧请求不会继续写入新队列", async () => {
  const storage = new MemoryStorage();
  let resolvePull;
  let pullSignal;
  let applyCalls = 0;
  let pushCalls = 0;
  let resolvePullStarted;
  const pullStarted = new Promise((resolve) => {
    resolvePullStarted = resolve;
  });
  const controller = createCloudStudySync({
    storage,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.action === "pull") {
        pullSignal = init.signal;
        resolvePullStarted();
        return new Promise((resolve) => {
          resolvePull = () => resolve(response({
            records: [simpleRecord("2026-09-02T00:00:30.000Z")],
            hasMore: false,
            syncedAt: "2026-09-02T00:00:30.000Z",
          }));
        });
      }
      pushCalls += 1;
      return response({ failed: [], pushed: body.records.length, syncedAt: "2026-09-02T00:00:30.000Z" });
    },
  });
  controller.update({
    userId: "paid-user",
    enabled: true,
    getAccessToken: () => "token",
    readLocalRecords: () => [simpleRecord()],
    applyRemoteRecords: async () => {
      applyCalls += 1;
      return { localRecords: [] };
    },
  });

  const firstRun = controller.flush();
  await pullStarted;
  controller.stop();
  assert.equal(pullSignal.aborted, true);
  resolvePull();
  await firstRun;

  assert.equal(pushCalls, 0);
  assert.equal(applyCalls, 0);
  assert.deepEqual(controller.getState(), {
    pendingCount: 0,
    permanentCount: 0,
    payloadTooLargeCount: 0,
    lastSyncAt: null,
    lastPullAt: null,
    lastError: null,
  });
  controller.destroy();
});

test("账号切换会中止 A 的 token/request，旧响应不能应用到 B", async () => {
  const storage = new MemoryStorage();
  const requests = [];
  const applied = [];
  let resolveA;
  let resolveAStarted;
  const aStarted = new Promise((resolve) => {
    resolveAStarted = resolve;
  });
  const controller = createCloudStudySync({
    storage,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      const auth = init.headers.Authorization;
      requests.push({ action: body.action, auth, signal: init.signal });
      if (body.action === "pull" && auth === "Bearer token-a") {
        resolveAStarted();
        return new Promise((resolve) => {
          resolveA = () => resolve(response({
            records: [simpleRecord("2026-09-02T00:00:30.000Z")],
            hasMore: false,
            syncedAt: "2026-09-02T00:00:30.000Z",
          }));
        });
      }
      if (body.action === "pull") {
        return response({
          records: [simpleRecord("2026-09-02T00:00:40.000Z")],
          hasMore: false,
          syncedAt: "2026-09-02T00:00:40.000Z",
        });
      }
      return response({ failed: [], pushed: body.records.length, syncedAt: "2026-09-02T00:00:40.000Z" });
    },
  });
  const applyRemoteRecords = async (records, options = {}) => {
    applied.push({ records, userId: options.userId });
    return { localRecords: [] };
  };

  controller.update({
    userId: "user-a",
    enabled: true,
    getAccessToken: () => "token-a",
    readLocalRecords: () => [],
    applyRemoteRecords,
  });
  const aRun = controller.flush();
  await aStarted;
  const aRequest = requests.find((request) => request.auth === "Bearer token-a");

  controller.update({
    userId: "user-b",
    enabled: true,
    getAccessToken: () => "token-b",
    readLocalRecords: () => [],
    applyRemoteRecords,
  });
  assert.equal(aRequest.signal.aborted, true);
  resolveA();
  await aRun;

  await controller.start();
  assert.ok(requests.some((request) => request.auth === "Bearer token-b"));
  assert.deepEqual(applied.map((item) => item.userId), ["user-b"]);
  controller.destroy();
});

test("stale_account_runtime 不会写入云同步 lastError 或队列失败状态", async () => {
  const storage = new MemoryStorage();
  const controller = createCloudStudySync({
    storage,
    debounceMs: 60_000,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.action, "pull");
      return response({
        records: [simpleRecord("2026-09-02T00:00:30.000Z")],
        hasMore: false,
        syncedAt: "2026-09-02T00:00:30.000Z",
      });
    },
  });
  const stale = Object.assign(new Error("stale account runtime"), {
    code: "stale_account_runtime",
  });

  controller.update({
    userId: "user-a",
    accessToken: "token",
    enabled: true,
    getAccessToken: () => "token",
    readLocalRecords: () => [],
    applyRemoteRecords: async () => {
      throw stale;
    },
  });
  controller.schedule([simpleRecord()]);

  await controller.flush();

  assert.deepEqual(controller.getState(), {
    pendingCount: 1,
    permanentCount: 0,
    payloadTooLargeCount: 0,
    lastSyncAt: null,
    lastPullAt: null,
    lastError: null,
  });
  const queue = [...storage.values.values()]
    .map((value) => JSON.parse(value))
    .find((candidate) => candidate?.items);
  assert.ok(queue);
  assert.equal(queue.lastError, null);
  assert.equal(queue.items[0].status, "pending");
  assert.equal(queue.items[0].lastError, null);
  controller.destroy();
});

test("token refresh 会中止旧 token 的同步并用新 token 重新开始", async () => {
  const storage = new MemoryStorage();
  const requests = [];
  let resolveOldRequest;
  let resolveOldStarted;
  const oldStarted = new Promise((resolve) => {
    resolveOldStarted = resolve;
  });
  const controller = createCloudStudySync({
    storage,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      const auth = init.headers.Authorization;
      requests.push({ action: body.action, auth, signal: init.signal });
      if (auth === "Bearer token-old") {
        resolveOldStarted();
        return new Promise((resolve) => {
          resolveOldRequest = () => resolve(response({ records: [], hasMore: false }));
        });
      }
      return response({ records: [], hasMore: false, syncedAt: "2026-09-02T01:00:00.000Z" });
    },
  });

  controller.update({
    userId: "same-user",
    accessToken: "token-old",
    enabled: true,
    getAccessToken: () => "token-old",
  });
  const oldRun = controller.flush();
  await oldStarted;
  const oldRequest = requests.find((request) => request.auth === "Bearer token-old");

  controller.update({
    userId: "same-user",
    accessToken: "token-new",
    enabled: true,
    getAccessToken: () => "token-new",
  });
  assert.equal(oldRequest.signal.aborted, true);
  resolveOldRequest();
  await oldRun;

  await controller.start();
  assert.ok(requests.some((request) => request.auth === "Bearer token-new"));
  controller.destroy();
});

test("重复 start 不产生两份长期同步副作用", async () => {
  const storage = new MemoryStorage();
  const calls = [];
  const controller = createCloudStudySync({
    storage,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body.action);
      return response({
        records: [],
        hasMore: false,
        syncedAt: "2026-09-02T00:00:50.000Z",
        failed: [],
        pushed: body.records?.length || 0,
      });
    },
  });
  controller.update({
    userId: "strict-mode-user",
    enabled: true,
    getAccessToken: () => "token",
    readLocalRecords: () => [],
  });

  await Promise.all([controller.start(), controller.start()]);
  assert.deepEqual(calls, ["pull"]);
  controller.destroy();
});

test("stop/destroy 会移除 online listener", async () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  let addCalls = 0;
  let removeCalls = 0;
  const listeners = new Map();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener: (name, handler) => {
        addCalls += 1;
        listeners.set(name, handler);
      },
      removeEventListener: (name, handler) => {
        removeCalls += 1;
        if (listeners.get(name) === handler) listeners.delete(name);
      },
    },
  });

  try {
    const controller = createCloudStudySync({
      storage: new MemoryStorage(),
      fetchImpl: async () => response({ records: [], hasMore: false }),
    });
    controller.update({
      userId: "listener-user",
      enabled: true,
      accessToken: "token",
      getAccessToken: () => "token",
    });
    await controller.start();
    assert.equal(addCalls, 2);
    assert.equal(listeners.has("online"), true);
    controller.stop();
    assert.equal(removeCalls, 2);
    assert.equal(listeners.has("online"), false);
    controller.destroy();
    assert.equal(removeCalls, 2);
  } finally {
    if (originalDescriptor) Object.defineProperty(globalThis, "window", originalDescriptor);
    else delete globalThis.window;
  }
});
