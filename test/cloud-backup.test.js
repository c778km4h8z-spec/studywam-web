import nodeTest from "node:test";
import assert from "node:assert/strict";
import { memoryBackupRpc } from "./cloud-backup-cas-support.ts";
import {
  CLOUD_SYNC_MAX_PAYLOAD_BYTES,
  mergeCloudStudyRecords,
  toCloudRecord,
} from "../src/cloudStudySync.ts";

import { createCloudBackupHandler as nativeFactory } from "../cloudflare/api/handlers/cloud-backup.ts";
import { legacyFixtureAdapter } from "./worker-contract-adapter.ts";
for (const [runtime, createCloudBackupHandler] of [
  ["Cloudflare", legacyFixtureAdapter(nativeFactory)],
]) {
const test = (name, run) => nodeTest(`${runtime}: ${name}`, run);
function clone(value) {
  return structuredClone(value);
}

function tokenOf(event) {
  return String(event.headers?.authorization || "").replace(/^Bearer /, "");
}

function request(action, body = {}, token = "paid-token") {
  return {
    httpMethod: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, ...body }),
  };
}

function bodyOf(response) {
  return JSON.parse(response.body);
}

function explainCloudRecord(localId, explanation, { hadImage = false } = {}) {
  return toCloudRecord("history", {
    id: localId,
    subject: "physics",
    historyType: "explain",
    problem: "求速度",
    explanation,
    hadImage,
    updatedAt: "2026-09-02T00:00:03.000Z",
    createdAt: "2026-09-02T00:00:02.000Z",
    messages: [
      {
        role: "user",
        displayText: "题目：求速度\n\n我的讲解：本地文字",
        imageDataUrls: ["data:image/png;base64,not-uploaded"],
      },
      { role: "assistant", displayText: "结论：答案是 10" },
    ],
  });
}

function payloadBytes(record) {
  return Buffer.byteLength(JSON.stringify(record.payload), "utf8");
}

function explainPayloadBoundary() {
  let low = 0;
  let high = CLOUD_SYNC_MAX_PAYLOAD_BYTES;
  let largestValid = null;

  while (low <= high) {
    const length = Math.floor((low + high) / 2);
    const candidate = explainCloudRecord("explain-boundary", "x".repeat(length), { hadImage: true });
    if (payloadBytes(candidate) <= CLOUD_SYNC_MAX_PAYLOAD_BYTES) {
      largestValid = candidate;
      low = length + 1;
    } else {
      high = length - 1;
    }
  }

  return {
    largestValid,
    oversized: explainCloudRecord("explain-over-limit", "x".repeat(high + 1), { hadImage: true }),
  };
}

class MemoryQuery {
  constructor(client, table) {
    this.client = client;
    this.table = table;
    this.filters = [];
    this.orders = [];
    this.rangeValue = null;
  }

  select() {
    return this;
  }

  eq(column, value) {
    this.filters.push((row) => row[column] === value);
    return this;
  }

  in(column, values) {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }

  is(column, value) {
    this.filters.push((row) => row[column] === value);
    return this;
  }

  not(column, operator, value) {
    if (operator === "is") this.filters.push((row) => row[column] !== value);
    return this;
  }

  limit(value) {
    this.limitValue = value;
    return this;
  }

  gt(column, value) {
    this.filters.push((row) => column === "id" ? row[column] > value : new Date(row[column]).getTime() > new Date(value).getTime());
    return this;
  }

  or(expression) {
    const since = expression.match(/^updated_at\.gt\.(.+),record_type\.eq\.notebook$/)?.[1];
    if (!since) throw new Error("unexpected OR filter");
    this.filters.push((row) => row.record_type === "notebook" || Date.parse(row.updated_at) > Date.parse(since));
    return this;
  }

  order(column, options = {}) {
    this.orders.push({ column, ascending: options.ascending !== false });
    return this;
  }

  range(from, to) {
    this.rangeValue = { from, to };
    return this;
  }

  update(values) {
    this.operation = { type: "update", values: clone(values) };
    return this;
  }

  maybeSingle() {
    const result = this.execute();
    if (result.error) return Promise.resolve(result);
    if (result.data.length > 1) return Promise.resolve({ data: null, error: new Error("multiple rows") });
    return Promise.resolve({ data: result.data[0] || null, error: null });
  }

  async upsert(rows) {
    const list = Array.isArray(rows) ? rows : [rows];
    const target = this.client.tables[this.table];
    for (const row of list) {
      if (this.table === "study_records") {
        const key = `${row.user_id}:${row.record_type}:${row.local_id}`;
        const existingIndex = target.findIndex(
          (candidate) => `${candidate.user_id}:${candidate.record_type}:${candidate.local_id}` === key
        );
        const stored = {
          id: existingIndex >= 0 ? target[existingIndex].id : `cloud-${target.length + 1}`,
          ...clone(row),
        };
        if (existingIndex >= 0) target[existingIndex] = stored;
        else target.push(stored);
      } else if (this.table === "study_backup_sync_state") {
        const existingIndex = target.findIndex((candidate) => candidate.user_id === row.user_id);
        const stored = {
          created_at: existingIndex >= 0 ? target[existingIndex].created_at : "2026-09-02T00:00:00.000Z",
          ...clone(row),
        };
        if (existingIndex >= 0) target[existingIndex] = stored;
        else target.push(stored);
      }
    }
    return { data: null, error: null };
  }

  execute() {
    if (this.operation?.type === "update") {
      const target = this.client.tables[this.table] || [];
      target
        .filter((row) => this.filters.every((filter) => filter(row)))
        .forEach((row) => Object.assign(row, clone(this.operation.values)));
      return { data: null, error: null };
    }
    let rows = (this.client.tables[this.table] || []).map(clone).filter((row) =>
      this.filters.every((filter) => filter(row))
    );
    for (const { column, ascending } of [...this.orders].reverse()) {
      rows.sort((left, right) => {
        const a = left[column] ?? "";
        const b = right[column] ?? "";
        const comparison = a < b ? -1 : a > b ? 1 : 0;
        return ascending ? comparison : -comparison;
      });
    }
    if (this.rangeValue) rows = rows.slice(this.rangeValue.from, this.rangeValue.to + 1);
    if (this.limitValue !== undefined) rows = rows.slice(0, this.limitValue);
    return { data: rows, error: null };
  }

  then(resolve, reject) {
    return Promise.resolve(this.execute()).then(resolve, reject);
  }
}

class MemoryCloudClient {
  rpc(name, args) {
    if (name === "max_gift_project_entitlement") {
      const row = this.tables.usage_entitlements.find((entry) => entry.user_id === args.p_user);
      return { abortSignal: async () => ({
        data: row ? { ...row, plan_key: "free", free_limit: 20, quota_limit: 20,
          quota_used: 0, period_ends_at: null } : null,
        error: null,
      }) };
    }
    return memoryBackupRpc(this.tables, name, args);
  }
  constructor() {
    this.tables = {
      usage_entitlements: [
        {
          user_id: "paid-user",
          plan_key: "pro",
          unlocked: false,
          period_ends_at: "2026-10-02T00:00:00.000Z",
        },
        {
          user_id: "free-user",
          plan_key: "free",
          unlocked: false,
          period_ends_at: null,
        },
        {
          user_id: "expired-user",
          plan_key: "pro",
          unlocked: false,
          period_ends_at: "2026-09-01T00:00:00.000Z",
        },
      ],
      payment_orders: [],
      study_records: [],
      study_backup_sync_state: [],
    };
  }

  from(table) {
    return new MemoryQuery(this, table);
  }
}

function makeHandler(client, now = () => new Date("2026-09-02T00:00:00.000Z")) {
  const users = {
    "paid-token": { id: "paid-user" },
    "free-token": { id: "free-user" },
    "expired-token": { id: "expired-user" },
  };
  return createCloudBackupHandler({
    getClient: () => client,
    requireUser: async (event) => users[tokenOf(event)] || (() => {
      const error = new Error("auth required");
      error.statusCode = 401;
      error.reason = "auth_required";
      throw error;
    })(),
    now,
    getProductMode: async () => "subscriptions",
  });
}

test("付费账号可以安全 push、分页 pull，并在 status 中看到非墓碑记录数量", async () => {
  const client = new MemoryCloudClient();
  const handler = makeHandler(client);
  const pushed = await handler(request("push", {
    records: [
      {
        recordType: "mistake",
        localId: "mistake-1",
        subject: "math",
        updatedAt: "2026-09-02T00:00:01.000Z",
        payload: {
          problem: "1+1=?",
          image: "data:image/png;base64,not-uploaded",
          imageIds: ["local-image-1"],
        },
      },
      {
        recordType: "flashcard",
        localId: "flashcard-1",
        subject: "chemistry",
        updatedAt: "2026-09-02T00:00:02.000Z",
        payload: { front: "H2O", back: "水" },
      },
      {
        recordType: "history",
        localId: "history-1",
        subject: "physics",
        updatedAt: "2026-09-02T00:00:03.000Z",
        payload: {
          problem: "求速度",
          messages: [
            { role: "user", content: "我认为答案是 5" },
            { role: "assistant", content: "结论：答案是 10" },
          ],
          explanation: "solve history 不应保存这个字段",
          historyType: "solve",
          imageIds: ["local-image-2"],
        },
      },
    ],
  }));
  assert.equal(pushed.statusCode, 200, pushed.body);
  assert.equal(bodyOf(pushed).pushed, 3);
  assert.equal(client.tables.study_records[0].payload.image, undefined);
  assert.deepEqual(client.tables.study_records[0].payload.imageIds, ["local-image-1"]);
  assert.deepEqual(client.tables.study_records[2].payload, {
    question: "求速度",
    conclusion: "结论：答案是 10",
    subject: "physics",
    timestamp: "2026-09-02T00:00:03.000Z",
    historyType: "solve",
    hadImage: true,
  });

  const firstPage = await handler(request("pull", { limit: 2 }));
  assert.equal(firstPage.statusCode, 200, firstPage.body);
  assert.equal(bodyOf(firstPage).records.length, 2);
  assert.equal(bodyOf(firstPage).hasMore, true);
  assert.equal(bodyOf(firstPage).nextOffset, 2);

  const status = await handler(request("status"));
  assert.equal(status.statusCode, 200, status.body);
  assert.deepEqual(bodyOf(status).counts, { mistake: 1, flashcard: 1, history: 1, notebook: 0 });
  assert.equal(bodyOf(status).total, 3);
  assert.equal(bodyOf(status).lastSyncAt, "2026-09-02T00:00:00.000Z");
});

test("explain history backup 后可恢复完整 explanation，且不上传图片", async () => {
  const client = new MemoryCloudClient();
  const handler = makeHandler(client);
  const explanation = "先根据路程和时间的定义列式，再检查单位是否一致。";
  const localRecord = explainCloudRecord(
    "explain-round-trip",
    explanation,
    { hadImage: true },
  );
  localRecord.payload.explanation = `  ${explanation}  `;

  const pushed = await handler(request("push", { records: [localRecord] }));
  assert.equal(pushed.statusCode, 200, pushed.body);
  assert.equal(bodyOf(pushed).pushed, 1);
  assert.equal(
    client.tables.study_records[0].payload.explanation,
    explanation,
  );
  assert.equal(client.tables.study_records[0].payload.messages, undefined);
  assert.equal(client.tables.study_records[0].payload.imageDataUrls, undefined);

  const pulled = await handler(request("pull"));
  assert.equal(pulled.statusCode, 200, pulled.body);
  const restored = mergeCloudStudyRecords(
    { entries: [], flashcards: [], historySessions: [] },
    bodyOf(pulled).records,
    { historyOwnerId: "restored-user" },
  ).historySessions[0];
  assert.equal(restored.explanation, explanation);
  assert.equal(
    restored.messages[0].displayText,
    `题目：求速度\n\n我的讲解：${explanation}`,
  );
});

test("空 explanation 不写入云 payload，legacy explain 记录仍可恢复", async () => {
  const client = new MemoryCloudClient();
  const handler = makeHandler(client);
  const emptyRecord = explainCloudRecord("empty-explain", "保留本地原文");
  emptyRecord.payload.explanation = " \n\t ";
  const pushed = await handler(request("push", {
    records: [emptyRecord],
  }));
  assert.equal(pushed.statusCode, 200, pushed.body);
  assert.equal(client.tables.study_records[0].payload.explanation, undefined);

  const pulled = await handler(request("pull"));
  const restored = mergeCloudStudyRecords(
    { entries: [], flashcards: [], historySessions: [] },
    bodyOf(pulled).records,
  ).historySessions[0];
  assert.equal(restored.explanation, "");

  const legacy = mergeCloudStudyRecords(
    { entries: [], flashcards: [], historySessions: [] },
    [{
      recordType: "history",
      localId: "legacy-explain",
      subject: "math",
      updatedAt: "2026-09-02T00:00:03.000Z",
      payload: { question: "旧题", conclusion: "旧反馈", historyType: "explain" },
    }],
  ).historySessions[0];
  assert.equal(legacy.explanation, "");
});

test("explanation 复用现有 100 KiB payload 边界", async () => {
  const client = new MemoryCloudClient();
  const handler = makeHandler(client);
  const { largestValid, oversized } = explainPayloadBoundary();
  assert.ok(largestValid);
  assert.ok(payloadBytes(largestValid) <= CLOUD_SYNC_MAX_PAYLOAD_BYTES);
  assert.ok(payloadBytes(oversized) > CLOUD_SYNC_MAX_PAYLOAD_BYTES);

  const accepted = await handler(request("push", { records: [largestValid] }));
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.deepEqual(bodyOf(accepted).failed, []);

  const rejected = await handler(request("push", { records: [oversized] }));
  assert.equal(rejected.statusCode, 200, rejected.body);
  assert.deepEqual(bodyOf(rejected).failed, [{
    recordType: "history",
    localId: "explain-over-limit",
    reason: "payload_too_large",
  }]);
  assert.equal(
    client.tables.study_records.some((row) => row.local_id === "explain-over-limit"),
    false,
  );
});

test("云端历史超过 30 条仍完整保留，不产生自动删除墓碑", async () => {
  const client = new MemoryCloudClient();
  client.tables.study_records.push(
    ...Array.from({ length: 32 }, (_, index) => {
      const updatedAt = new Date(Date.UTC(2026, 8, 1, index)).toISOString();
      return {
        id: `cloud-history-${index}`,
        user_id: "paid-user",
        record_type: "history",
        local_id: `history-${index}`,
        subject: "math",
        payload: { question: `题目 ${index}`, conclusion: "结论" },
        deleted_at: null,
        updated_at: updatedAt,
        created_at: updatedAt,
      };
    })
  );
  const handler = makeHandler(client);

  const status = await handler(request("status"));

  assert.equal(status.statusCode, 200, status.body);
  assert.deepEqual(bodyOf(status).counts, { mistake: 0, flashcard: 0, history: 32, notebook: 0 });
  const active = client.tables.study_records.filter(
    (row) => row.record_type === "history" && row.deleted_at === null
  );
  const tombstones = client.tables.study_records.filter(
    (row) => row.record_type === "history" && row.deleted_at !== null
  );
  assert.equal(active.length, 32);
  assert.equal(tombstones.length, 0);
  assert.ok(tombstones.every((row) => row.subject === null && row.payload && Object.keys(row.payload).length === 0));

  const pulled = await handler(request("pull", { limit: 200 }));
  assert.equal(bodyOf(pulled).records.filter((record) => record.deletedAt).length, 0);
});

test("同一 local_id 的旧版本不会覆盖云端新版本，删除墓碑会正常同步", async () => {
  const client = new MemoryCloudClient();
  client.tables.study_records.push({
    id: "cloud-1",
    user_id: "paid-user",
    record_type: "mistake",
    local_id: "same-id",
    subject: "math",
    payload: { problem: "new" },
    deleted_at: null,
    updated_at: "2026-09-02T00:00:10.000Z",
    created_at: "2026-09-01T00:00:00.000Z",
  });
  const handler = makeHandler(client);

  const stale = await handler(request("push", {
    records: [{
      recordType: "mistake",
      localId: "same-id",
      updatedAt: "2026-09-02T00:00:09.000Z",
      payload: { problem: "old" },
    }],
  }));
  assert.equal(bodyOf(stale).pushed, 0);
  assert.equal(client.tables.study_records[0].payload.problem, "new");

  const deleted = await handler(request("push", {
    records: [{
      recordType: "mistake",
      localId: "same-id",
      updatedAt: "2026-09-02T00:00:11.000Z",
      deletedAt: "2026-09-02T00:00:11.000Z",
      payload: { problem: "new" },
    }],
  }));
  assert.equal(bodyOf(deleted).pushed, 1);
  assert.equal(client.tables.study_records[0].deleted_at, "2026-09-02T00:00:11.000Z");

  const status = await handler(request("status"));
  assert.deepEqual(bodyOf(status).counts, { mistake: 0, flashcard: 0, history: 0, notebook: 0 });
});

test("首次订阅预支期间按目标付费方案开放云备份", async () => {
  const client = new MemoryCloudClient();
  client.tables.usage_entitlements[0] = {
    user_id: "paid-user",
    plan_key: "free",
    unlocked: false,
    period_ends_at: null,
  };
  client.tables.payment_orders.push({
    user_id: "paid-user",
    status: "pending_review",
    advance_tier: "new",
    payment_kind: "new",
    plan_key: "pro",
    expires_at: "2099-01-01T00:00:00.000Z",
  });
  const handler = makeHandler(client);
  const response = await handler(request("status"));
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(bodyOf(response).planKey, "pro");
});

test("免费账号也能用文字云备份（2026-10-17），超大记录会被单独标记而不会写入", async () => {
  const client = new MemoryCloudClient();
  const handler = makeHandler(client);
  const free = await handler(request("status", {}, "free-token"));
  assert.equal(free.statusCode, 200, free.body);
  assert.equal(bodyOf(free).readOnly, false);

  const oversized = await handler(request("push", {
    records: [{
      recordType: "mistake",
      localId: "too-large",
      updatedAt: "2026-09-02T00:00:01.000Z",
      payload: { problem: "x".repeat(101 * 1024) },
    }],
  }));
  assert.equal(oversized.statusCode, 200, oversized.body);
  assert.deepEqual(bodyOf(oversized).failed, [{
    recordType: "mistake",
    localId: "too-large",
    reason: "payload_too_large",
  }]);
  assert.equal(client.tables.study_records.length, 0);
});

test("订阅到期后按免费账号继续文字云备份：已有内容可读，新内容可写", async () => {
  const client = new MemoryCloudClient();
  client.tables.study_records.push({
    id: "cloud-expired-1",
    user_id: "expired-user",
    record_type: "mistake",
    local_id: "expired-mistake-1",
    subject: "math",
    payload: { problem: "到期后仍可恢复" },
    deleted_at: null,
    updated_at: "2026-08-31T00:00:00.000Z",
    created_at: "2026-08-31T00:00:00.000Z",
  });
  const handler = makeHandler(client);

  const status = await handler(request("status", {}, "expired-token"));
  assert.equal(status.statusCode, 200, status.body);
  assert.equal(bodyOf(status).readOnly, false);
  assert.deepEqual(bodyOf(status).counts, { mistake: 1, flashcard: 0, history: 0, notebook: 0 });

  const pulled = await handler(request("pull", {}, "expired-token"));
  assert.equal(pulled.statusCode, 200, pulled.body);
  assert.equal(bodyOf(pulled).records[0].localId, "expired-mistake-1");

  const pushed = await handler(request("push", {
    records: [{
      recordType: "mistake",
      localId: "new-after-expiry",
      updatedAt: "2026-09-02T00:00:01.000Z",
      payload: { problem: "到期后仍可写入文字" },
    }],
  }, "expired-token"));
  assert.equal(pushed.statusCode, 200, pushed.body);
});

test("订阅到期后的云备份也完整保留历史", async () => {
  const client = new MemoryCloudClient();
  client.tables.study_records.push(
    ...Array.from({ length: 32 }, (_, index) => {
      const updatedAt = new Date(Date.UTC(2026, 7, 1, index)).toISOString();
      return {
        id: `expired-cloud-history-${index}`,
        user_id: "expired-user",
        record_type: "history",
        local_id: `expired-history-${index}`,
        subject: "math",
        payload: { question: `旧题目 ${index}`, conclusion: "结论" },
        deleted_at: null,
        updated_at: updatedAt,
        created_at: updatedAt,
      };
    })
  );
  const handler = makeHandler(client);

  const status = await handler(request("status", {}, "expired-token"));

  assert.equal(status.statusCode, 200, status.body);
  assert.equal(bodyOf(status).readOnly, false);
  assert.deepEqual(bodyOf(status).counts, { mistake: 0, flashcard: 0, history: 32, notebook: 0 });
  const tombstones = client.tables.study_records.filter(
    (row) => row.record_type === "history" && row.deleted_at !== null
  );
  assert.equal(tombstones.length, 0);
  assert.ok(tombstones.every((row) => row.subject === null && Object.keys(row.payload).length === 0));
});

test("push 批次不能超过 200 条，非 POST 请求被拒绝", async () => {
  const client = new MemoryCloudClient();
  const handler = makeHandler(client);
  const tooMany = await handler(request("push", {
    records: Array.from({ length: 201 }, (_, index) => ({
      recordType: "mistake",
      localId: `mistake-${index}`,
      updatedAt: "2026-09-02T00:00:01.000Z",
      payload: { problem: "x" },
    })),
  }));
  assert.equal(tooMany.statusCode, 413);
  assert.equal(bodyOf(tooMany).reason, "batch_too_large");

  const getResponse = await handler({ httpMethod: "GET", headers: {}, body: "" });
  assert.equal(getResponse.statusCode, 405);
});

test("超过 24 MiB 的请求体在鉴权前返回 413，不调用 requireUser", async () => {
  const client = new MemoryCloudClient();
  let userChecks = 0;
  const handler = legacyFixtureAdapter(nativeFactory)({
    getClient: () => client,
    requireUser: async () => {
      userChecks += 1;
      return { id: "paid-user" };
    },
    getProductMode: async () => "subscriptions",
  });
  const oversize = await handler({
    httpMethod: "POST",
    headers: { authorization: "Bearer paid-token" },
    body: JSON.stringify({ action: "push", pad: "x".repeat(24 * 1024 * 1024) }),
  });
  assert.equal(oversize.statusCode, 413);
  assert.equal(bodyOf(oversize).reason, "batch_too_large");
  assert.equal(userChecks, 0);
});

}
