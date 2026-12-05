import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createBatchCheckSubmitHandler } from "../cloudflare/compat/batch-check-submit.js";
import {
  batchCheckProviderTimeoutMs,
  BATCH_CHECK_WORKER_PROVIDER_TIMEOUT_MS,
  persistProviderReceipt,
  RECEIPT_RETRY_BUDGET_MS,
  RECEIPT_RETRY_DELAYS_MS,
  RECEIPT_RPC_TIMEOUT_MS,
  receiptRpcTimeoutMs,
  createBatchCheckWorkerHandler,
  shouldRetryBatchCheckProviderError,
} from "../cloudflare/compat/batch-check-worker-background.js";
import { createBatchCheckStatusHandler } from "../cloudflare/compat/batch-check-status.js";
import { shouldReconcile as shouldReconcileBatchCheckJob } from "../cloudflare/api/jobs/scheduled.ts";
import { classifyBatchCheckError, logBatchCheckEvent } from "../cloudflare/compat/_lib/batch-check-logging.js";
import {
  isBatchCheckSchemaMissing,
  publicBatchCheckError,
} from "../cloudflare/compat/_lib/batch-check-errors.js";
import { QWEN_BATCH_CHECK_MAX_COMPLETION_TOKENS } from "../shared/qwen.ts";

const TEST_USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "22222222-2222-4222-8222-222222222222";
const JOB_ID = "33333333-3333-4333-8333-333333333333";

function bodyOf(response) {
  return JSON.parse(response.body);
}

function queryResult(result) {
  return {
    eq() { return this; },
    select() { return this; },
    maybeSingle: async () => result,
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
}

function usageRow(overrides = {}) {
  return {
    ok: true,
    access_mode: "subscription",
    unlocked: false,
    plan_key: "pro",
    plan_label: "Pro",
    quota_limit: 300,
    quota_used: 10,
    remaining: 290,
    topup_balance: 0,
    model_usage: {},
    period_ends_at: "2026-09-30T08:00:00.000Z",
    model_allowed: true,
    reason: null,
    used_topup: false,
    ...overrides,
  };
}

function requestWithImage() {
  return {
    httpMethod: "POST",
    headers: { host: "localhost:8888" },
    body: JSON.stringify({
      subject: "math",
      mode: "batch_check",
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "请找出我做错的题" },
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "aGVsbG8=" } },
        ],
      }],
    }),
  };
}

function requestWithMessages(messages, overrides = {}) {
  return {
    httpMethod: "POST",
    headers: { host: "localhost:8888" },
    body: JSON.stringify({
      subject: "math",
      mode: "batch_check",
      messages,
      ...overrides,
    }),
  };
}

function submitClient({ jobId = JOB_ID } = {}) {
  const calls = [];
  let inserted = null;
  const client = {
    rpc: async (name, args) => {
      calls.push({ type: "rpc", name, args });
      if (name === "reserve_provider_token_usage") {
        return {
          data: [{
            ...usageRow(),
            reservation_key: args.p_reservation_key,
            reserved_credits: 12,
          }],
          error: null,
        };
      }
      if (name === "release_deepseek_token_usage") {
        return {
          data: [{ ok: true, status: "released", reservation_key: args.p_reservation_key }],
          error: null,
        };
      }
      throw new Error(`unexpected rpc ${name}`);
    },
    from(table) {
      if (table === "account_restrictions") return { select() { return this; }, eq() { return this; }, maybeSingle: async () => ({data:null,error:null}) };
      assert.equal(table, "batch_check_jobs");
      return {
        insert(values) {
          inserted = values;
          calls.push({ type: "insert", values });
          return queryResult({ data: { id: jobId }, error: null });
        },
        update(values) {
          calls.push({ type: "update", values });
          return queryResult({ data: null, error: null });
        },
      };
    },
  };
  return { client, calls, get inserted() { return inserted; } };
}

function createTestBatchCheckSubmitHandler(options = {}) {
  return createBatchCheckSubmitHandler({
    deepseekApiKey: "test-deepseek-key",
    assertModeFeature: async () => {},
    ...options,
  });
}

test("提交阶段只预扣并创建 queued 任务，不标记 provider started", async () => {
  const state = submitClient();
  const handler = createTestBatchCheckSubmitHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: TEST_USER_ID }),
    unlimitedMode: false,
    getProductMode: async () => "subscriptions",
    deploymentEnv: {
      URL: "https://study-wam.netlify.app",
      QWEN_MODEL: "qwen3.7-flash",
    },
    workerUrl: "http://localhost:8888/.netlify/functions/batch-check-worker-background",
    workerSecret: "test-worker-secret",
    fetchImpl: async (url, options) => {
      state.calls.push({ type: "trigger", url, options });
      assert.equal(options.headers["x-studywam-worker-secret"], "test-worker-secret");
      assert.deepEqual(JSON.parse(options.body), { jobId: JOB_ID });
      assert.equal(options.body.includes("aGVsbG8="), false);
      assert.ok(Buffer.byteLength(options.body) < 100);
      return { ok: true, status: 202 };
    },
  });

  const response = await handler(requestWithImage());
  assert.equal(response.statusCode, 200);
  assert.deepEqual(bodyOf(response), { jobId: JOB_ID, status: "queued" });
  assert.equal(state.inserted.status, "queued");
  assert.equal(state.inserted.user_id, TEST_USER_ID);
  assert.match(state.inserted.billing_operation_id, /^[0-9a-f-]{36}$/i);
  assert.equal(typeof state.inserted.reservation_key, "string");
  assert.equal(state.inserted.request_payload.subject, "math");
  assert.equal(state.inserted.request_payload.messages[0].content[1].type, "image");
  assert.equal(state.inserted.request_payload.maxTokens, 32_000);
  assert.equal(state.inserted.request_payload.provider, "deepseek");
  assert.equal(state.inserted.request_payload.providerModel, "deepseek-flash");
  const reserve = state.calls.find((call) => call.type === "rpc" && call.name === "reserve_provider_token_usage");
  assert.equal(reserve.args.p_provider, "deepseek");
  assert.equal(reserve.args.p_provider_model, "deepseek-flash");
  assert.ok(state.calls.some((call) => call.type === "rpc" && call.name === "reserve_provider_token_usage"));
  assert.ok(!state.calls.some((call) => call.type === "rpc" && call.name === "mark_deepseek_provider_started"));
});

test("worker dispatch 结果不确定时仍返回同一个 jobId，不提前退款", async () => {
  const state = submitClient();
  const handler = createTestBatchCheckSubmitHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: TEST_USER_ID }),
    unlimitedMode: false,
    getProductMode: async () => "subscriptions",
    workerUrl: "http://localhost:8888/.netlify/functions/batch-check-worker-background",
    workerSecret: "test-worker-secret",
    fetchImpl: async () => {
      throw new Error("connection reset after dispatch");
    },
  });

  const response = await handler(requestWithImage());
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { jobId: JOB_ID, status: "dispatch_uncertain" });
  assert.equal(state.inserted.status, "queued");
  assert.equal(state.inserted.dispatch_attempt_count, 1);
  assert.ok(state.calls.some((call) => call.type === "update"));
  assert.ok(!state.calls.some((call) => call.type === "rpc" && call.name === "release_deepseek_token_usage"));
});

test("内测全免费提交不创建 token reservation", async () => {
  const state = submitClient();
  state.client.rpc = async (name) => {
    state.calls.push({ type: "rpc", name });
    throw new Error(`free mode must not call ${name}`);
  };
  const handler = createTestBatchCheckSubmitHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: TEST_USER_ID }),
    unlimitedMode: false,
    getProductMode: async () => "all_free",
    workerUrl: "http://localhost:8888/.netlify/functions/batch-check-worker-background",
    workerSecret: "test-worker-secret",
    fetchImpl: async () => ({ ok: true, status: 202 }),
  });

  const response = await handler(requestWithImage());
  assert.equal(response.statusCode, 200);
  assert.equal(state.inserted.reservation_key, null);
});

test("未登记的 DeepSeek 模型在创建任务前 fail closed，不会预扣或派发", async () => {
  const state = submitClient();
  const handler = createTestBatchCheckSubmitHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: TEST_USER_ID }),
    unlimitedMode: false,
    getProductMode: async () => "subscriptions",
    workerUrl: "http://localhost:8888/.netlify/functions/batch-check-worker-background",
    workerSecret: "test-worker-secret",
    tokenPricingForModel: () => {
      throw new Error("unknown model");
    },
    fetchImpl: async () => {
      throw new Error("worker must not be called");
    },
  });

  const response = await handler(requestWithImage());
  assert.equal(response.statusCode, 500);
  assert.equal(bodyOf(response).reason, "token_pricing_missing");
  assert.equal(state.inserted, null);
  assert.equal(state.calls.length, 0);
});

test("缺少 DeepSeek key 时在创建任务和预扣前直接返回可读错误", async () => {
  let clientRequested = false;
  const handler = createBatchCheckSubmitHandler({
    getClient: () => {
      clientRequested = true;
      throw new Error("must not create client");
    },
    workerSecret: "test-worker-secret",
    deepseekApiKey: "",
    deploymentEnv: { URL: "https://study-wam.netlify.app", CONTEXT: "production" },
  });
  const response = await handler(requestWithImage());
  assert.equal(response.statusCode, 503);
  assert.equal(bodyOf(response).reason, "batch_check_provider_unavailable");
  assert.equal(clientRequested, false);
});

test("供应商只对明确的 429/5xx 重试，不重试结果不明的网络错误", () => {
  assert.equal(shouldRetryBatchCheckProviderError({ reason: "ai_rate_limited", upstreamStatus: 429 }), true);
  assert.equal(shouldRetryBatchCheckProviderError({ reason: "ai_provider_error", upstreamStatus: 503 }), true);
  assert.equal(shouldRetryBatchCheckProviderError({ reason: "network_error" }), false);
  assert.equal(shouldRetryBatchCheckProviderError({ reason: "ai_provider_timeout" }), false);
  const deadlineAt = 1_000_000;
  assert.equal(batchCheckProviderTimeoutMs(deadlineAt, deadlineAt - 60_000), 60_000);
  assert.equal(batchCheckProviderTimeoutMs(deadlineAt, deadlineAt + 1), 0);
});

test("定时恢复只唤醒安全可恢复的任务", async () => {
  const nowMs = Date.parse("2026-09-06T12:00:00.000Z");
  assert.equal(shouldReconcileBatchCheckJob({
    status: "needs_reconcile",
    parsed_result: { batchCheck: { allClear: true } },
    billing_status: "pending",
  }, nowMs), true);
  assert.equal(shouldReconcileBatchCheckJob({
    status: "needs_reconcile",
    parsed_result: { batchCheck: { allClear: true } },
    billing_status: "settled",
  }, nowMs), true);
  assert.equal(shouldReconcileBatchCheckJob({
    status: "needs_reconcile",
    parsed_result: null,
    billing_status: "pending",
    provider_started_at: "2026-09-06T11:00:00.000Z",
  }, nowMs), false);
  // 排队超过 30 秒仍未被取走的任务会被重新派发；刚派发的不重复唤醒。
  assert.equal(shouldReconcileBatchCheckJob({
    status: "queued",
    created_at: "2026-09-06T11:50:00.000Z",
    last_dispatched_at: "2026-09-06T11:50:00.000Z",
    parsed_result: null,
    billing_status: "pending",
  }, nowMs), true);
  assert.equal(shouldReconcileBatchCheckJob({
    status: "queued",
    created_at: "2026-09-06T11:59:50.000Z",
    last_dispatched_at: "2026-09-06T11:59:50.000Z",
    parsed_result: null,
    billing_status: "pending",
  }, nowMs), false);
});

test("submit 和 worker 缺少独立密钥时 fail closed，错误密钥会被拒绝", async () => {
  let clientRequested = false;
  const submitHandler = createTestBatchCheckSubmitHandler({
    getClient: () => {
      clientRequested = true;
      throw new Error("must not create client");
    },
    workerSecret: "",
    deploymentEnv: {},
  });
  const submitResponse = await submitHandler(requestWithImage());
  assert.equal(submitResponse.statusCode, 500);
  assert.equal(bodyOf(submitResponse).reason, "worker_secret_missing");
  assert.equal(clientRequested, false);

  const missingSecretWorker = createBatchCheckWorkerHandler({
    expectedWorkerSecret: "",
    getClient: () => {
      throw new Error("must not create client");
    },
  });
  const missingResponse = await missingSecretWorker(workerEvent);
  assert.equal(missingResponse.statusCode, 500);
  assert.equal(bodyOf(missingResponse).reason, "worker_secret_missing");

  const wrongSecretWorker = createBatchCheckWorkerHandler({
    expectedWorkerSecret: "expected-secret",
    getClient: () => {
      throw new Error("must not create client");
    },
  });
  const wrongResponse = await wrongSecretWorker({
    ...workerEvent,
    headers: { "x-studywam-worker-secret": "wrong-secret" },
  });
  assert.equal(wrongResponse.statusCode, 401);
  assert.equal(bodyOf(wrongResponse).reason, "worker_auth_required");
});

test("worker URL 优先当前 deploy，并保留 netlify dev 本地地址", async () => {
  const cases = [
    {
      env: {
        CONTEXT: "dev",
        DEPLOY_PRIME_URL: "https://main--site-name.netlify.app",
        DEPLOY_URL: "http://localhost:8888",
        URL: "http://localhost:8888",
      },
      expected: "http://localhost:8888/.netlify/functions/batch-check-worker-background",
    },
    {
      env: {
        DEPLOY_PRIME_URL: "https://preview.example.net/",
        DEPLOY_URL: "https://deploy.example.net",
        URL: "https://production.example.net",
      },
      expected: "https://preview.example.net/.netlify/functions/batch-check-worker-background",
    },
    {
      env: {
        DEPLOY_URL: "https://branch.example.net/",
        URL: "https://production.example.net",
      },
      expected: "https://branch.example.net/.netlify/functions/batch-check-worker-background",
    },
    {
      env: { URL: "https://production.example.net/" },
      expected: "https://production.example.net/.netlify/functions/batch-check-worker-background",
    },
    {
      env: {},
      expected: "http://localhost:8888/.netlify/functions/batch-check-worker-background",
    },
  ];

  for (const { env, expected } of cases) {
    const state = submitClient();
    let requestedUrl = "";
    const handler = createTestBatchCheckSubmitHandler({
      getClient: () => state.client,
      requireUser: async () => ({ id: TEST_USER_ID }),
      unlimitedMode: false,
      getProductMode: async () => "all_free",
      workerSecret: "test-worker-secret",
      deploymentEnv: env,
      fetchImpl: async (url) => {
        requestedUrl = url;
        return { ok: true, status: 202 };
      },
    });
    const response = await handler(requestWithImage());
    assert.equal(response.statusCode, 200);
    assert.equal(requestedUrl, expected);
  }
});

test("没有 deploy 地址时只允许可信本地主机作为 worker origin", async () => {
  let clientRequested = false;
  const handler = createTestBatchCheckSubmitHandler({
    getClient: () => {
      clientRequested = true;
      throw new Error("must not create client");
    },
    workerSecret: "test-worker-secret",
    deploymentEnv: {},
  });
  const response = await handler({
    ...requestWithImage(),
    headers: { host: "attacker.example" },
  });
  assert.equal(response.statusCode, 500);
  assert.equal(bodyOf(response).reason, "worker_origin_missing");
  assert.equal(clientRequested, false);
});

test("batch_check 拒绝隐藏历史、超过四图和非法 content", async () => {
  const invalidCases = [
    {
      name: "assistant message",
      messages: [{
        role: "assistant",
        content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "aGVsbG8=" } }],
      }],
      reason: "batch_check_user_message_required",
    },
    {
      name: "historical user message",
      messages: [
        { role: "user", content: "第一组" },
        { role: "user", content: "第二组" },
      ],
      reason: "batch_check_message_limit_exceeded",
    },
    {
      name: "too many images",
      messages: [{
        role: "user",
        content: Array.from({ length: 5 }, () => ({
          type: "image",
          source: { type: "base64", media_type: "image/jpeg", data: "aGVsbG8=" },
        })),
      }],
      reason: "image_limit_exceeded",
    },
    {
      name: "illegal content type",
      messages: [{ role: "user", content: [{ type: "document", data: "x" }] }],
      reason: "invalid_messages",
    },
  ];

  for (const invalidCase of invalidCases) {
    const state = submitClient();
    const handler = createTestBatchCheckSubmitHandler({
      getClient: () => state.client,
      requireUser: async () => ({ id: TEST_USER_ID }),
      unlimitedMode: false,
      getProductMode: async () => "all_free",
      workerUrl: "http://localhost:8888/.netlify/functions/batch-check-worker-background",
      workerSecret: "test-worker-secret",
      fetchImpl: async () => {
        throw new Error("must not invoke worker");
      },
    });
    const response = await handler(requestWithMessages(invalidCase.messages));
    assert.equal(response.statusCode, 400, invalidCase.name);
    assert.equal(bodyOf(response).reason, invalidCase.reason, invalidCase.name);
    assert.equal(state.inserted, null, invalidCase.name);
  }
});

test("batch_check 正常四图输入仍可创建任务", async () => {
  const state = submitClient();
  const handler = createTestBatchCheckSubmitHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: TEST_USER_ID }),
    unlimitedMode: false,
    getProductMode: async () => "all_free",
    workerUrl: "http://localhost:8888/.netlify/functions/batch-check-worker-background",
    workerSecret: "test-worker-secret",
    fetchImpl: async () => ({ ok: true, status: 202 }),
  });
  const response = await handler(requestWithMessages([{
    role: "user",
    content: [
      { type: "text", text: "请检查" },
      ...Array.from({ length: 4 }, () => ({
        type: "image",
        source: { type: "base64", media_type: "image/jpeg", data: "aGVsbG8=" },
      })),
    ],
  }]));
  assert.equal(response.statusCode, 200);
  assert.equal(state.inserted.request_payload.messages[0].content.length, 5);
});

test("batch_check 不额外限制长文字或 content block 数量", async () => {
  const state = submitClient();
  const handler = createTestBatchCheckSubmitHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: TEST_USER_ID }),
    unlimitedMode: false,
    getProductMode: async () => "all_free",
    workerUrl: "http://localhost:8888/.netlify/functions/batch-check-worker-background",
    workerSecret: "test-worker-secret",
    fetchImpl: async () => ({ ok: true, status: 202 }),
  });
  const response = await handler(requestWithMessages([{
    role: "user",
    content: Array.from({ length: 12 }, (_, index) => ({
      type: "text",
      text: `${index + 1}. ${"题目和作答".repeat(2_000)}`,
    })),
  }]));
  assert.equal(response.statusCode, 200);
  assert.equal(state.inserted.request_payload.messages[0].content.length, 12);
});

function workerJob({ userId = TEST_USER_ID, reservationKey = "reservation-1" } = {}) {
  return {
    id: JOB_ID,
    user_id: userId,
    reservation_key: reservationKey,
    status: "running",
    attempt_count: 1,
    request_payload: {
      subject: "math",
      mode: "batch_check",
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "请找错题" },
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "aGVsbG8=" } },
        ],
      }],
      maxTokens: 4096,
      usageSnapshot: {
        quotaLimit: 300,
        quotaUsed: 10,
        remaining: 290,
        topupBalance: 0,
        modelUsage: {},
      },
      reservationSnapshot: { reservedCredits: 12 },
    },
  };
}

function fakeReceiptClock(startMs = Date.parse("2026-09-07T00:00:00.000Z")) {
  let currentMs = startMs;
  return {
    now: () => new Date(currentMs),
    advance(ms) {
      currentMs += ms;
    },
    elapsedMs() {
      return currentMs - startMs;
    },
  };
}

function workerClient({
  claim = true,
  job = workerJob(),
  finalizationError = null,
  persistError = null,
  persistErrors = [],
  recordErrors = [],
  settlementErrors = [],
} = {}) {
  const calls = [];
  const updates = [];
  const persistErrorSequence = [...persistErrors];
  const recordErrorSequence = [...recordErrors];
  const settlementErrorSequence = [...settlementErrors];
  const client = {
    rpc: async (name, args) => {
      calls.push({ type: "rpc", name, args });
      if (name === "claim_batch_check_job") {
        if (claim) {
          job.status = "running";
          job.attempt_count = Number(job.attempt_count) || 1;
        }
        return { data: claim ? [job] : [], error: null };
      }
      if (name === "mark_deepseek_provider_started") {
        return { data: [{ ok: true, status: "provider_started", reservation_key: args.p_reservation_key }], error: null };
      }
      if (name === "record_deepseek_provider_usage"
        || name === "record_batch_check_provider_usage_if_owner") {
        const nextError = recordErrorSequence.shift();
        if (nextError) return { data: null, error: nextError };
        return { data: [{ ok: true, status: "provider_completed", reservation_key: args.p_reservation_key }], error: null };
      }
      if (name === "persist_batch_check_provider_result") {
        if (persistErrorSequence.length > 0) {
          const nextError = persistErrorSequence.shift();
          if (nextError) return { data: null, error: nextError };
        }
        if (persistError) return { data: null, error: persistError };
        return {
          data: [{
            ...job,
            attempt_count: args.p_execution_attempt ?? job.attempt_count,
            provider_usage: args.p_provider_usage,
            parsed_result: args.p_parsed_result,
          }],
          error: null,
        };
      }
      if (name === "settle_deepseek_token_usage"
        || name === "settle_batch_check_token_usage_if_owner") {
        const nextError = settlementErrorSequence.shift();
        if (nextError) return { data: null, error: nextError };
        return {
          data: [{
            ok: true,
            status: "settled",
            reservation_key: args.p_reservation_key,
            reserved_credits: 12,
            charged_credits: 1,
            released_credits: 11,
            used_topup: false,
            quota_used: 11,
            topup_balance: 0,
            used_count: 1,
            model_usage: { default: 1 },
            reason: null,
          }],
          error: null,
        };
      }
      if (name === "release_deepseek_token_usage"
        || name === "release_batch_check_token_usage_if_owner") {
        return { data: [{ ok: true, status: "released", reservation_key: args.p_reservation_key }], error: null };
      }
      if (name === "mark_batch_check_billing_finalized") {
        return {
          data: [{ ...job, billing_status: args.p_billing_status, billing_result: args.p_billing_result }],
          error: null,
        };
      }
      if (name === "finalize_batch_check_job") {
        return {
          data: finalizationError ? null : [{ ...job, attempt_count: args.p_execution_attempt ?? job.attempt_count, status: "succeeded" }],
          error: finalizationError,
        };
      }
      throw new Error(`unexpected rpc ${name}`);
    },
    from(table) {
      if (table === "account_restrictions") return { select() { return this; }, eq() { return this; }, maybeSingle: async () => ({data:null,error:null}) };
      assert.equal(table, "batch_check_jobs");
      return {
        update(values) {
          updates.push(values);
          return {
            eq() { return this; },
            in() { return this; },
            is() { return this; },
            select() { return this; },
            maybeSingle: async () => ({ data: claim ? { ...job, ...values } : null, error: null }),
            then(resolve, reject) {
              return Promise.resolve({ error: null }).then(resolve, reject);
            },
          };
        },
      };
    },
  };
  return { client, calls, updates };
}

const workerEvent = {
  httpMethod: "POST",
  headers: { "x-studywam-worker-secret": "test-worker-secret" },
  body: JSON.stringify({ jobId: JOB_ID }),
};

test("receipt 持久化第一次失败后按 400ms 退避并成功", async () => {
  const clock = fakeReceiptClock();
  const waits = [];
  const calls = [];
  const transientError = Object.assign(new Error("temporary database failure"), {
    code: "PGRST000",
  });
  const client = {
    rpc: async (name, args) => {
      calls.push({ name, args });
      clock.advance(5_000);
      if (calls.length === 1) return { data: null, error: transientError };
      return { data: [{ id: JOB_ID, status: "running" }], error: null };
    },
  };

  const row = await persistProviderReceipt(
    client,
    { id: JOB_ID },
    "billing-operation-1",
    { prompt_tokens: 100, completion_tokens: 50 },
    { status: "complete" },
    {
      now: clock.now,
      wait: async (ms) => {
        waits.push(ms);
        clock.advance(ms);
      },
    }
  );

  assert.deepEqual(row, { id: JOB_ID, status: "running" });
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [RECEIPT_RETRY_DELAYS_MS[0]]);
  assert.equal(calls[0].args.p_billing_operation_id, "billing-operation-1");
  assert.equal(calls[1].args.p_billing_operation_id, "billing-operation-1");
  assert.ok(clock.elapsedMs() <= RECEIPT_RETRY_BUDGET_MS);
});

test("receipt 持久化三次失败时最多尝试三次并抛出最后一个错误", async () => {
  const clock = fakeReceiptClock();
  const waits = [];
  const errors = [
    new Error("database failure 1"),
    new Error("database failure 2"),
    new Error("database failure 3"),
  ];
  let calls = 0;
  const client = {
    rpc: async () => {
      const error = errors[calls];
      calls += 1;
      clock.advance(5_000);
      return { data: null, error };
    },
  };

  await assert.rejects(
    persistProviderReceipt(
      client,
      { id: JOB_ID },
      "billing-operation-2",
      { prompt_tokens: 100, completion_tokens: 50 },
      { status: "complete" },
      {
        now: clock.now,
        wait: async (ms) => {
          waits.push(ms);
          clock.advance(ms);
        },
      }
    ),
    (error) => error === errors[2]
  );

  assert.equal(calls, 3);
  assert.deepEqual(waits, RECEIPT_RETRY_DELAYS_MS);
  assert.equal(clock.elapsedMs(), 16_600);
  assert.ok(clock.elapsedMs() <= RECEIPT_RETRY_BUDGET_MS);
});

test("receipt 单次 RPC 超时会中止请求，并按剩余预算计算下一次上限", async () => {
  const signals = [];

  // 直接 Promise 没有 Supabase builder 的 abortSignal；Promise.race 仍应
  // 在测试替身上及时结束。另一个测试在真实 builder 上验证 signal 的调用路径。
  const abortableClient = {
    rpc: () => ({
      abortSignal(signal) {
        signals.push(signal);
        return new Promise((_resolve, reject) => {
          if (signal.aborted) {
            reject(new Error("aborted"));
            return;
          }
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      },
    }),
  };

  await assert.rejects(
    persistProviderReceipt(
      abortableClient,
      { id: JOB_ID },
      "billing-operation-timeout",
      { prompt_tokens: 100, completion_tokens: 50 },
      { status: "complete" },
      { wait: async () => {}, rpcTimeoutMs: 10 }
    ),
    (error) => {
      assert.equal(error.name, "TimeoutError");
      assert.equal(error.reason, "batch_check_receipt_timeout");
      assert.equal(error.timeoutMs, 10);
      return true;
    }
  );

  assert.equal(signals.length, 3);
  assert.equal(signals.every((signal) => signal.aborted), true);
  assert.equal(receiptRpcTimeoutMs(25_000, 0), RECEIPT_RPC_TIMEOUT_MS);
  assert.equal(receiptRpcTimeoutMs(25_000, 24_500), 500);
  assert.equal(receiptRpcTimeoutMs(25_000, 25_000), 0);
});

test("worker receipt RPC 瞬时失败后仍完成同一个任务且只结算一次", async () => {
  const persistError = Object.assign(new Error("temporary database failure"), {
    code: "PGRST000",
  });
  const state = workerClient({ persistErrors: [persistError] });
  let providerCalls = 0;
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    callModel: async () => {
      providerCalls += 1;
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            status: "complete",
            allClear: true,
            imageCount: 1,
            issues: [],
          }),
        }],
        providerUsage: { prompt_tokens: 100, completion_tokens: 20 },
      };
    },
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: true, status: "succeeded" });
  assert.equal(providerCalls, 1);
  assert.equal(
    state.calls.filter((call) => call.name === "persist_batch_check_provider_result").length,
    2
  );
  assert.equal(
    state.calls.filter((call) => call.name === "settle_batch_check_token_usage_if_owner").length,
    1
  );
});

test("同一 billing operation 重复持久化只重复调用幂等 receipt RPC，不触发额外扣费", async () => {
  const rpcCalls = [];
  let storedRow = null;
  const client = {
    rpc: async (name, args) => {
      assert.equal(name, "persist_batch_check_provider_result");
      rpcCalls.push(args);
      storedRow ||= {
        id: JOB_ID,
        billing_operation_id: args.p_billing_operation_id,
        parsed_result: args.p_parsed_result,
      };
      return { data: [storedRow], error: null };
    },
  };
  const options = {
    now: () => new Date("2026-09-07T00:00:00.000Z"),
    wait: async () => {},
  };

  const first = await persistProviderReceipt(
    client,
    { id: JOB_ID },
    "billing-operation-3",
    { prompt_tokens: 100, completion_tokens: 50 },
    { status: "complete" },
    options
  );
  const second = await persistProviderReceipt(
    client,
    { id: JOB_ID },
    "billing-operation-3",
    { prompt_tokens: 999, completion_tokens: 999 },
    { status: "late-retry" },
    options
  );

  assert.deepEqual(second, first);
  assert.equal(rpcCalls.length, 2);
  assert.ok(rpcCalls.every((args) => args.p_billing_operation_id === "billing-operation-3"));
  assert.equal(rpcCalls[1].p_parsed_result.status, "late-retry");
});

test("worker 只领取一次 queued 任务，成功后按真实 usage 记录并结算", async () => {
  const state = workerClient();
  const providerCalls = [];
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    callModel: async (messages, system, options) => {
      providerCalls.push({ messages, system, options });
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            status: "complete",
            allClear: false,
            imageCount: 1,
            issues: [{ imageIndex: 1, number: 3, status: "problem", confidence: "certain", errorType: "other", transcript: "题目：1+1；学生作答：3", hasFigure: false }],
          }),
        }],
        providerUsage: {
          prompt_tokens: 100,
          completion_tokens: 20,
          completion_tokens_details: { reasoning_tokens: 5 },
        },
      };
    },
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: true, status: "succeeded" });
  assert.equal(providerCalls.length, 1);
  assert.equal(providerCalls[0].options.enableThinking, true);
  assert.equal(providerCalls[0].options.reasoningEffort, "medium");
  assert.equal(providerCalls[0].options.retryOnEmpty, false);
  assert.equal(providerCalls[0].options.thinkingBudget, 4096);
  assert.ok(providerCalls[0].options.timeoutMs <= BATCH_CHECK_WORKER_PROVIDER_TIMEOUT_MS);
  assert.ok(providerCalls[0].options.timeoutMs > BATCH_CHECK_WORKER_PROVIDER_TIMEOUT_MS - 1_000);
  assert.deepEqual(
    state.calls.filter((call) => call.type === "rpc").map((call) => call.name),
    [
      "claim_batch_check_job",
      "mark_deepseek_provider_started",
      "persist_batch_check_provider_result",
      "record_batch_check_provider_usage_if_owner",
      "settle_batch_check_token_usage_if_owner",
      "mark_batch_check_billing_finalized",
      "finalize_batch_check_job",
    ]
  );
  assert.equal(state.calls.find((call) => call.name === "persist_batch_check_provider_result").args.p_parsed_result.batchCheck.issues[0].number, 3);
});

test("provider 成功但 receipt 持久化失败时记录失败阶段和 provider 元数据", async () => {
  const persistError = Object.assign(new Error("private database detail"), {
    code: "PGRST202",
  });
  const state = workerClient({ persistError });
  const events = [];
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    logEvent: (level, event, fields) => events.push({ level, event, fields }),
    callModel: async () => ({
      content: [{
        type: "text",
        text: JSON.stringify({
          status: "complete",
          allClear: true,
          imageCount: 1,
          issues: [],
        }),
      }],
      providerUsage: { prompt_tokens: 100, completion_tokens: 20 },
      providerRequestId: "qwen-request-1",
      upstreamStatus: 200,
    }),
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: false, status: "failed" });
  const failed = events.find((entry) => entry.event === "failed");
  assert.ok(failed);
  assert.equal(failed.fields.stage, "persist_receipt");
  assert.equal(failed.fields.providerRequestId, "qwen-request-1");
  assert.equal(failed.fields.upstreamStatus, 200);
  assert.equal(failed.fields.providerResponseReceived, true);
  assert.equal(failed.fields.providerUsagePresent, true);
  assert.equal(failed.fields.error.name, "Error");
  assert.equal(failed.fields.error.code, "PGRST202");
});

test("parse 失败先记录 parseFailureCode，receipt 成功后失败阶段仍是 parse", async () => {
  const state = workerClient();
  const events = [];
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    logEvent: (level, event, fields) => events.push({ level, event, fields }),
    callModel: async () => ({
      content: [{
        type: "text",
        text: JSON.stringify({
          status: "complete",
          allClear: false,
          imageCount: 1,
          issues: [{
            imageIndex: 1,
            number: 3,
            status: "problem",
            confidence: "certain",
            errorType: "calculation",
            hasFigure: false,
          }],
          unreadable: [],
        }),
      }],
      providerUsage: { prompt_tokens: 100, completion_tokens: 20 },
    }),
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: false, status: "failed" });
  const failed = events.find((entry) => entry.event === "failed");
  assert.ok(failed);
  assert.equal(failed.fields.stage, "parse");
  assert.equal(failed.fields.parseFailureCode, "issue_transcript_missing");
  assert.equal(
    state.calls.filter((call) => call.name === "persist_batch_check_provider_result").length,
    1
  );
});

test("status=partial 却没有任何 unreadable 的清单整次失败：不交付、释放预留（与老师查错工具同一条规则）", async () => {
  const state = workerClient();
  const events = [];
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    logEvent: (level, event, fields) => events.push({ level, event, fields }),
    callModel: async () => ({
      content: [{
        type: "text",
        text: JSON.stringify({
          status: "partial",
          allClear: false,
          issues: [{
            imageIndex: 1,
            number: 3,
            status: "problem",
            confidence: "certain",
            errorType: "calculation",
            transcript: "题目：解方程；学生作答：x = 3",
            hasFigure: false,
          }],
          unreadable: [],
        }),
      }],
      providerUsage: { prompt_tokens: 100, completion_tokens: 20 },
    }),
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: false, status: "failed" });
  const failed = events.find((entry) => entry.event === "failed");
  assert.ok(failed);
  assert.equal(failed.fields.stage, "parse");
  assert.equal(failed.fields.parseFailureCode, "partial_without_unreadable");
  assert.equal(state.updates.at(-1).status, "failed");
  assert.equal(state.updates.at(-1).error_reason, "ai_output_invalid");
  const rpcNames = state.calls.filter((call) => call.type === "rpc").map((call) => call.name);
  assert.ok(rpcNames.includes("release_batch_check_token_usage_if_owner"), `released: ${rpcNames.join(",")}`);
  assert.ok(!rpcNames.some((name) => /settle/.test(name)), `not settled: ${rpcNames.join(",")}`);
});

test("parse 失败时 receipt 自身失败会单独标成 persist_receipt_on_parse_failure", async () => {
  const persistError = Object.assign(new Error("temporary database failure"), {
    code: "PGRST202",
  });
  const state = workerClient({ persistError });
  const events = [];
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    logEvent: (level, event, fields) => events.push({ level, event, fields }),
    callModel: async () => ({
      content: [{
        type: "text",
        text: JSON.stringify({
          status: "complete",
          allClear: false,
          imageCount: 1,
          issues: [{ imageIndex: 1, number: 3, status: "problem" }],
          unreadable: [],
        }),
      }],
      providerUsage: { prompt_tokens: 100, completion_tokens: 20 },
    }),
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: false, status: "failed" });
  const failed = events.find((entry) => entry.event === "failed");
  assert.ok(failed);
  assert.equal(failed.fields.stage, "persist_receipt_on_parse_failure");
  assert.equal(failed.fields.parseFailureCode, "issue_transcript_missing");
});

test("worker 的第二次供应商尝试只使用首轮剩余的总预算", async () => {
  const state = workerClient();
  const providerTimeouts = [];
  let clockMs = Date.parse("2026-09-07T00:00:00.000Z");
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    providerRetryDelayMs: 0,
    now: () => {
      clockMs += 100;
      return new Date(clockMs);
    },
    callModel: async (_messages, _system, options) => {
      providerTimeouts.push(options.timeoutMs);
      if (providerTimeouts.length === 1) {
        const error = new Error("temporary upstream outage");
        error.reason = "ai_provider_error";
        error.upstreamStatus = 503;
        throw error;
      }
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            status: "complete",
            allClear: true,
            imageCount: 1,
            issues: [],
            unreadable: [],
          }),
        }],
        providerUsage: { prompt_tokens: 100, completion_tokens: 20 },
      };
    },
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: true, status: "succeeded" });
  assert.equal(providerTimeouts.length, 2);
  assert.ok(providerTimeouts[1] < providerTimeouts[0]);
});

test("旧任务缺少 provider 时也统一回退到 DeepSeek-V4.1-Flash", async () => {
  const state = workerClient();
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    callModel: async (_messages, _system, options) => {
      assert.equal(options.model, "deepseek-flash");
      return {
        content: [{ type: "text", text: JSON.stringify({
          status: "complete",
          allClear: false,
          imageCount: 1,
          issues: [{ imageIndex: 1, number: 3, status: "problem", confidence: "certain", errorType: "other", transcript: "题目：1+1；学生作答：3", hasFigure: false }],
        }) }],
        providerUsage: { prompt_tokens: 100, completion_tokens: 20 },
      };
    },
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: true, status: "succeeded" });
});

test("worker 在结算后最终状态写入短暂失败时保留已持久化结果，供轮询安全完成", async () => {
  const finalizationError = Object.assign(new Error("temporary database outage"), {
    reason: "internal_error",
  });
  const state = workerClient({ finalizationError });
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    callModel: async () => ({
      content: [{
        type: "text",
        text: JSON.stringify({
          status: "complete",
          allClear: true,
          imageCount: 1,
          issues: [],
        }),
      }],
      providerUsage: { prompt_tokens: 100, completion_tokens: 20 },
    }),
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: false, status: "finalization_pending" });
  assert.ok(state.calls.some((call) => call.name === "persist_batch_check_provider_result"));
  assert.ok(state.calls.some((call) => call.name === "settle_batch_check_token_usage_if_owner"));
  assert.equal(state.updates.some((update) => update.status === "failed"), false);
});

test("provider 成功后 usage record 失败时保留 receipt，不重发 provider 或写入 failed", async () => {
  const accountingError = Object.assign(new Error("temporary accounting failure"), {
    code: "PGRST000",
  });
  const state = workerClient({
    // settleTokenUsage retries the record RPC three times, and recovery retries
    // the same idempotent operation three more times.
    recordErrors: [accountingError, accountingError, accountingError, accountingError, accountingError, accountingError],
  });
  let providerCalls = 0;
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    callModel: async () => {
      providerCalls += 1;
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            status: "complete",
            allClear: true,
            imageCount: 1,
            issues: [],
          }),
        }],
        providerUsage: { prompt_tokens: 100, completion_tokens: 20 },
      };
    },
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: false, status: "finalization_pending" });
  assert.equal(providerCalls, 1);
  assert.equal(
    state.calls.filter((call) => call.name === "persist_batch_check_provider_result").length,
    1
  );
  assert.equal(
    state.calls.filter((call) => call.name === "record_batch_check_provider_usage_if_owner").length,
    6
  );
  assert.equal(state.updates.some((update) => update.status === "failed"), false);
  assert.equal(state.updates.at(-1).last_error_code, "billing_recovery_pending");
});

test("provider receipt 已持久化但 settlement 失败时保留 receipt，等待幂等结算", async () => {
  const settlementError = Object.assign(new Error("temporary settlement failure"), {
    code: "PGRST000",
  });
  const state = workerClient({
    settlementErrors: [settlementError, settlementError, settlementError, settlementError, settlementError, settlementError],
  });
  let providerCalls = 0;
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    callModel: async () => {
      providerCalls += 1;
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            status: "complete",
            allClear: true,
            imageCount: 1,
            issues: [],
          }),
        }],
        providerUsage: { prompt_tokens: 100, completion_tokens: 20 },
      };
    },
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: false, status: "finalization_pending" });
  assert.equal(providerCalls, 1);
  assert.equal(
    state.calls.filter((call) => call.name === "persist_batch_check_provider_result").length,
    1
  );
  assert.equal(
    state.calls.filter((call) => call.name === "settle_batch_check_token_usage_if_owner").length,
    6
  );
  assert.equal(state.updates.some((update) => update.status === "failed"), false);
  assert.equal(state.updates.at(-1).last_error_code, "billing_recovery_pending");
});

test("worker 恢复已有 provider 结果时只结算原任务，不再次调用模型", async () => {
  const job = {
    ...workerJob(),
    status: "running",
    billing_operation_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    billing_status: "pending",
    provider_usage: { prompt_tokens: 100, completion_tokens: 20, reasoning_tokens: 5 },
    parsed_result: {
      content: [{ type: "text", text: "第 3 题可能有问题" }],
      batchCheck: { status: "complete", allClear: false, imageCount: 1, issues: [] },
    },
  };
  const state = workerClient({ job });
  let providerCalled = false;
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    callModel: async () => {
      providerCalled = true;
      throw new Error("must not call provider during billing recovery");
    },
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: true, status: "succeeded" });
  assert.equal(providerCalled, false);
  assert.ok(state.calls.some((call) => call.name === "settle_batch_check_token_usage_if_owner"));
  assert.equal(state.calls.some((call) => call.name === "mark_deepseek_provider_started"), false);
  assert.ok(state.calls.some((call) => call.name === "finalize_batch_check_job"));
});

test("worker 并发重复触发时，条件领取失败的一次直接退出", async () => {
  const state = workerClient({ claim: false });
  let providerCalled = false;
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    callModel: async () => {
      providerCalled = true;
      throw new Error("must not call provider");
    },
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: true, status: "ignored" });
  assert.equal(providerCalled, false);
  assert.deepEqual(
    state.calls.filter((call) => call.type === "rpc").map((call) => call.name),
    ["claim_batch_check_job"]
  );
});

test("worker 没有 provider usage 的失败会 release reservation 并把错误写入任务", async () => {
  const state = workerClient();
  const handler = createBatchCheckWorkerHandler({
    getClient: () => state.client,
    expectedWorkerSecret: "test-worker-secret",
    callModel: async () => {
      const error = new Error("provider down");
      error.statusCode = 502;
      error.reason = "ai_provider_error";
      throw error;
    },
  });

  const response = await handler(workerEvent);
  assert.equal(response.statusCode, 202);
  assert.deepEqual(bodyOf(response), { ok: false, status: "failed" });
  assert.deepEqual(
    state.calls.filter((call) => call.type === "rpc").map((call) => call.name),
    ["claim_batch_check_job", "mark_deepseek_provider_started", "release_batch_check_token_usage_if_owner"]
  );
  assert.equal(state.updates.at(-1).status, "failed");
  assert.equal(state.updates.at(-1).error_reason, "ai_provider_error");
});

function statusClient({ row = null, rpcResult = null, rpcError = null } = {}) {
  const filters = [];
  const rpcCalls = [];
  const selectedFields = [];
  const client = {
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      return { data: rpcResult, error: rpcError };
    },
    from(table) {
      if (table === "account_restrictions") return { select() { return this; }, eq() { return this; }, maybeSingle: async () => ({data:null,error:null}) };
      assert.equal(table, "batch_check_jobs");
      const query = {
        select(fields) {
          selectedFields.push(fields);
          return query;
        },
        eq(field, value) {
          filters.push({ field, value });
          return query;
        },
        in(field, value) {
          filters.push({ field, value });
          return query;
        },
        order() { return query; },
        limit() { return query; },
        maybeSingle: async () => ({ data: row, error: null }),
      };
      return query;
    },
  };
  return { client, filters, rpcCalls, selectedFields };
}

test("status 只按当前用户过滤任务，并返回 result/error 结构", async () => {
  const state = statusClient({
    row: {
      id: JOB_ID,
      status: "succeeded",
      result: { batchCheck: { allClear: true } },
      error_reason: null,
      error_message: null,
      created_at: "2026-09-06T00:00:00.000Z",
      updated_at: "2026-09-06T00:00:01.000Z",
      started_at: "2026-09-06T00:00:00.100Z",
      finished_at: "2026-09-06T00:00:01.000Z",
    },
  });
  const handler = createBatchCheckStatusHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: TEST_USER_ID }),
  });

  const response = await handler({
    httpMethod: "GET",
    queryStringParameters: { jobId: JOB_ID },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(bodyOf(response).status, "succeeded");
  assert.deepEqual(bodyOf(response).result, { batchCheck: { allClear: true } });
  assert.ok(state.filters.some((filter) => filter.field === "user_id" && filter.value === TEST_USER_ID));
  assert.doesNotMatch(state.selectedFields[0], /request_payload/);
});

test("status 会完成已有结果和已结算账务的任务，不会重发模型请求", async () => {
  const persisted = {
    id: JOB_ID,
    status: "running",
    result: null,
    parsed_result: { batchCheck: { allClear: true } },
    billing_operation_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    billing_status: "settled",
    error_reason: null,
    error_message: null,
    created_at: "2026-09-06T00:00:00.000Z",
    updated_at: "2026-09-06T00:00:01.000Z",
  };
  const state = statusClient({
    row: persisted,
    rpcResult: [{ ...persisted, status: "succeeded", result: persisted.parsed_result }],
  });
  const handler = createBatchCheckStatusHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: TEST_USER_ID }),
  });

  const response = await handler({
    httpMethod: "GET",
    queryStringParameters: { jobId: JOB_ID },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(bodyOf(response).status, "succeeded");
  assert.equal(state.rpcCalls[0].name, "finalize_batch_check_job");
});

test("status 会立即重派发已有结果但仍待结算的任务", async () => {
  const persisted = {
    id: JOB_ID,
    status: "running",
    result: null,
    parsed_result: { batchCheck: { allClear: true } },
    billing_operation_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    billing_status: "pending",
    heartbeat_at: "2026-09-06T00:19:59.000Z",
    updated_at: "2026-09-06T00:19:59.000Z",
    last_dispatched_at: "2026-09-06T00:19:00.000Z",
    created_at: "2026-09-06T00:00:00.000Z",
  };
  const state = statusClient({ row: persisted, rpcResult: [persisted] });
  let trigger = null;
  const handler = createBatchCheckStatusHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: TEST_USER_ID }),
    deploymentEnv: { CONTEXT: "dev", DEPLOY_URL: "http://localhost:8888" },
    workerSecret: "test-worker-secret",
    now: () => new Date("2026-09-06T00:20:00.000Z"),
    fetchImpl: async (url, options) => {
      trigger = { url, options };
      return { ok: true, status: 202 };
    },
  });

  const response = await handler({
    httpMethod: "GET",
    headers: { host: "localhost:8888" },
    queryStringParameters: { jobId: JOB_ID },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(bodyOf(response).status, "running");
  assert.deepEqual(state.rpcCalls.map((call) => call.name), [
    "finalize_batch_check_job",
    "lease_batch_check_dispatch",
  ]);
  assert.equal(trigger.url, "http://localhost:8888/.netlify/functions/batch-check-worker-background");
  assert.deepEqual(JSON.parse(trigger.options.body), { jobId: JOB_ID });
});

test("batch-check 日志只输出允许的操作字段，并归类上游错误", () => {
  const record = logBatchCheckEvent("info", "provider_failed", {
    jobId: JOB_ID,
    provider: "qwen",
    providerModel: "qwen3.7-flash",
    mode: "batch_check",
    attempt: 2,
    elapsedMs: 1234,
    stage: "persist_receipt",
    errorName: "Error",
    dbCode: "PGRST202",
    providerResponseReceived: true,
    providerUsagePresent: true,
    providerRequestId: "qwen-request-1",
    parseFailureCode: "issue_transcript_missing",
    error: { reason: "ai_rate_limited", upstreamStatus: 429, message: "private provider body" },
    prompt: "must never appear",
    authorization: "Bearer must-never-appear",
  });
  assert.equal(record.errorType, "provider_429");
  assert.equal(record.errorCode, "ai_rate_limited");
  assert.equal(record.upstreamStatus, 429);
  assert.equal(record.stage, "persist_receipt");
  assert.equal(record.errorName, "Error");
  assert.equal(record.dbCode, "PGRST202");
  assert.equal(record.providerRequestId, "qwen-request-1");
  assert.equal(record.parseFailureCode, "issue_transcript_missing");
  assert.equal(record.providerResponseReceived, true);
  assert.equal(record.providerUsagePresent, true);
  assert.deepEqual(classifyBatchCheckError({ reason: "ai_output_invalid" }).errorType, "parse_error");
  assert.deepEqual(classifyBatchCheckError({ reason: "worker_auth_required" }).errorType, "auth_error");
});

test("批量检查数据库迁移缺失时只返回可操作的公开错误", () => {
  for (const code of ["42P01", "42883", "PGRST202", "PGRST205"]) {
    assert.equal(isBatchCheckSchemaMissing({ code }), true);
    assert.deepEqual(publicBatchCheckError({ code, message: "private database detail" }, "fallback"), {
      statusCode: 503,
      reason: "database_migration_required",
      message: "服务端还在升级，请稍后重试",
    });
  }
  assert.deepEqual(publicBatchCheckError(new Error("private database detail"), "服务暂时不可用"), {
    statusCode: 500,
    reason: "internal_error",
    message: "服务暂时不可用",
  });
  assert.deepEqual(publicBatchCheckError({
    statusCode: 503,
    reason: "upstream_unavailable",
    message: "private upstream response",
  }, "服务暂时不可用"), {
    statusCode: 503,
    reason: "upstream_unavailable",
    message: "服务暂时不可用",
  });
});

test("status 查不到别人的任务时返回 404", async () => {
  const state = statusClient({ row: null });
  const handler = createBatchCheckStatusHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: OTHER_USER_ID }),
  });
  const response = await handler({
    httpMethod: "GET",
    queryStringParameters: { jobId: JOB_ID },
  });
  assert.equal(response.statusCode, 404);
  assert.equal(bodyOf(response).reason, "batch_check_not_found");
});

test("status 没有 jobId 时返回当前用户最近的活动任务", async () => {
  const state = statusClient({
    row: {
      id: JOB_ID,
      status: "running",
      result: null,
      error_reason: null,
      error_message: null,
      request_payload: { subject: "physics", messages: [] },
      created_at: "2026-09-06T00:00:00.000Z",
      updated_at: "2026-09-06T00:00:01.000Z",
    },
  });
  const handler = createBatchCheckStatusHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: TEST_USER_ID }),
  });

  const response = await handler({
    httpMethod: "GET",
    queryStringParameters: {},
  });
  assert.equal(response.statusCode, 200);
  assert.equal(bodyOf(response).jobId, JOB_ID);
  assert.equal(bodyOf(response).subject, "physics");
  assert.ok(state.filters.some((filter) => filter.field === "status"));
  assert.match(state.selectedFields[0], /request_payload/);
});

test("status 保留 needs_reconcile，不把供应商结果未知的任务伪装成失败", async () => {
  const state = statusClient({
    row: {
      id: JOB_ID,
      status: "needs_reconcile",
      result: null,
      error_reason: "provider_result_unknown",
      error_message: "模型请求已经开始，但任务结果尚未确认，需要恢复账务后再继续。",
      created_at: "2026-09-06T00:00:00.000Z",
      updated_at: "2026-09-06T00:13:01.000Z",
      started_at: "2026-09-06T00:00:00.000Z",
      finished_at: "2026-09-06T00:13:01.000Z",
      attempt_count: 1,
      heartbeat_at: "2026-09-06T00:00:00.000Z",
      provider_started_at: "2026-09-06T00:00:01.000Z",
      provider_completed_at: null,
      last_error_code: "provider_result_unknown",
      dispatch_attempt_count: 1,
      last_dispatched_at: "2026-09-06T00:00:00.000Z",
    },
  });
  const handler = createBatchCheckStatusHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: TEST_USER_ID }),
  });

  const response = await handler({
    httpMethod: "GET",
    queryStringParameters: { jobId: JOB_ID },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(bodyOf(response).status, "needs_reconcile");
  assert.equal(bodyOf(response).error.reason, "provider_result_unknown");
});

test("status 轮询会为过期 queued 任务租约并重派发同一个 jobId", async () => {
  const state = statusClient({
    row: {
      id: JOB_ID,
      status: "queued",
      result: null,
      error_reason: null,
      error_message: null,
      created_at: "2026-09-06T00:00:00.000Z",
      updated_at: "2026-09-06T00:00:00.000Z",
      started_at: null,
      finished_at: null,
      attempt_count: 0,
      heartbeat_at: null,
      provider_started_at: null,
      provider_completed_at: null,
      last_error_code: "dispatch_uncertain",
      dispatch_attempt_count: 1,
      last_dispatched_at: "2026-09-06T00:00:00.000Z",
    },
    rpcResult: [{ job_id: JOB_ID, dispatch_attempt_count: 2, dispatched_at: "2026-09-06T00:20:00.000Z" }],
  });
  let trigger = null;
  const handler = createBatchCheckStatusHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: TEST_USER_ID }),
    deploymentEnv: { CONTEXT: "dev", DEPLOY_URL: "http://localhost:8888" },
    workerSecret: "test-worker-secret",
    now: () => new Date("2026-09-06T00:20:00.000Z"),
    fetchImpl: async (url, options) => {
      trigger = { url, options };
      return { ok: true, status: 202 };
    },
  });

  const response = await handler({
    httpMethod: "GET",
    headers: { host: "localhost:8888" },
    queryStringParameters: { jobId: JOB_ID },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(bodyOf(response).status, "queued");
  assert.equal(state.rpcCalls[0].name, "lease_batch_check_dispatch");
  assert.equal(state.rpcCalls[0].args.p_expected_status, "queued");
  assert.equal(trigger.url, "http://localhost:8888/.netlify/functions/batch-check-worker-background");
  assert.deepEqual(JSON.parse(trigger.options.body), { jobId: JOB_ID });
});

test("batch_check_jobs 迁移保持服务端专用权限", async () => {
  const sql = await readFile(new URL("../supabase_batch_check_jobs.sql", import.meta.url), "utf8");
  assert.match(sql, /create table if not exists public\.batch_check_jobs/);
  assert.match(sql, /alter table public\.batch_check_jobs enable row level security/);
  assert.match(sql, /revoke all on public\.batch_check_jobs from public, anon, authenticated/);
  assert.match(sql, /grant select, insert, update on table public\.batch_check_jobs to service_role/);
});

test("B1-B5 repair migration contains lifecycle fields, atomic claim, lease and service-role-only RPCs", async () => {
  const sql = await readFile(new URL("../supabase_batch_check_jobs_b1_b5.sql", import.meta.url), "utf8");
  assert.match(sql, /add column if not exists attempt_count/);
  assert.match(sql, /add column if not exists heartbeat_at/);
  assert.match(sql, /add column if not exists provider_started_at/);
  assert.match(sql, /add column if not exists provider_completed_at/);
  assert.match(sql, /add column if not exists dispatch_attempt_count/);
  assert.match(sql, /create or replace function public\.claim_batch_check_job/);
  assert.match(sql, /status = 'needs_reconcile'/);
  assert.match(sql, /create or replace function public\.lease_batch_check_dispatch/);
  assert.match(sql, /revoke all on function public\.claim_batch_check_job\(uuid, timestamptz\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.claim_batch_check_job\(uuid, timestamptz\) to service_role/);
  assert.match(sql, /grant execute on function public\.lease_batch_check_dispatch\(uuid, text, integer\) to service_role/);
});

test("PATCH E migration persists usage before idempotent billing finalization and protects RPCs", async () => {
  const sql = await readFile(new URL("../supabase_batch_check_jobs_ef.sql", import.meta.url), "utf8");
  assert.match(sql, /add column if not exists provider_usage jsonb/);
  assert.match(sql, /add column if not exists parsed_result jsonb/);
  assert.match(sql, /add column if not exists billing_operation_id text/);
  assert.match(sql, /create unique index if not exists batch_check_jobs_billing_operation_id_idx/);
  assert.match(sql, /create or replace function public\.persist_batch_check_provider_result/);
  assert.match(sql, /create or replace function public\.mark_batch_check_billing_finalized/);
  assert.match(sql, /create or replace function public\.finalize_batch_check_job/);
  assert.match(sql, /job_row\.billing_operation_id <> p_billing_operation_id/);
  assert.match(sql, /provider_usage = coalesce\(provider_usage, p_provider_usage\)/);
  assert.match(sql, /parsed_result = coalesce\(parsed_result, p_parsed_result\)/);
  assert.match(sql, /grant execute on function public\.finalize_batch_check_job\(uuid, text\) to service_role/);
  assert.match(sql, /ledger_status = 'settled'/);
  assert.match(sql, /A parsed result on an active\/recovery state is a recoverable worker/);
  assert.match(sql, /return query select \* from public\.batch_check_jobs where id = p_job_id;/);
});
