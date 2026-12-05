import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStudyJobHandlers, cleanupStudyJobs, STUDY_JOB_BUDGET_MS } from "../cloudflare/compat/_lib/study-jobs.ts";
import { imageReplyJob, containsStudyImages } from "../src/ai/imageReplyJob.ts";
import { askClaude } from "../src/ai/studyApi.ts";
import { assertStudyModeFeature } from "../cloudflare/compat/_lib/feature-access.ts";

const id = "11111111-1111-4111-8111-111111111111";
const photo = { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "photo" } }] };
const payload = { subject: "math", mode: "solve", modelKey: "default", messages: [photo] };
const event = (body = payload, headers = {}) => ({ httpMethod: "POST", headers, body: JSON.stringify({ jobId: id, ...body }) });
const done = { statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: "先观察题目条件。" }], usage: { remaining: 20 } }) };
const env = { BATCH_CHECK_WORKER_SECRET: "secret", URL: "https://example.netlify.app" };
const providerResult = {
  content: [{ type: "text", text: "先观察题目条件。" }],
  providerUsage: { prompt_tokens: 100, completion_tokens: 20 },
  finishReason: "stop",
  providerRequestId: "provider-request-1",
};
const usageSnapshot = {
  quotaLimit: 300,
  quotaUsed: 10,
  remaining: 290,
  topupBalance: 0,
  modelUsage: {},
};

function tokenSettlementRow(overrides = {}) {
  return {
    ok: true,
    status: "settled",
    reservation_key: "test-reservation",
    reserved_credits: 12,
    charged_credits: 1,
    released_credits: 11,
    quota_used: 11,
    topup_balance: 0,
    used_count: 1,
    model_usage: { default: 1 },
    reason: null,
    ...overrides,
  };
}

function lifecycleAnswer(options, { reservation = null } = {}) {
  return async () => {
    await options.onTokenReservation?.({
      reservation,
      usage: usageSnapshot,
      provider: "deepseek",
      providerModel: "deepseek-flash",
    });
    await options.onProviderStarted?.({
      provider: "deepseek",
      providerModel: "deepseek-flash",
    });
    await options.onProviderResult?.({
      data: providerResult,
      provider: "deepseek",
      providerModel: "deepseek-flash",
    });
    return {
      statusCode: 200,
      body: JSON.stringify({ content: providerResult.content, usage: usageSnapshot }),
    };
  };
}
function database() {
  const rows = new Map();
  let failures = 0;
  let finalizationFailures = 0;
  const clone = (row) => row ? { ...row } : row;
  const client = { from: () => {
    let operation = "select", value, filters = [], single = false;
    const q = {
      select: () => q,
      delete: () => { operation = "delete"; return q; },
      lt: (k, v) => { filters.push((r) => r[k] < v); return q; },
      in: (k, values) => { filters.push((r) => values.includes(r[k])); return q; },
      not: (k, operator, v) => {
        if (operator === "is") filters.push((r) => (r[k] ?? null) !== v);
        return q;
      },
      insert: (v) => { operation = "insert"; value = v; return q; },
      update: (v) => { operation = "update"; value = v; return q; },
      eq: (k, v) => { filters.push((r) => r[k] === v); return q; },
      is: (k, v) => { filters.push((r) => (r[k] ?? null) === v); return q; },
      maybeSingle: () => { single = true; return q; },
      then: (resolve, reject) => Promise.resolve().then(() => {
        if (operation === "insert") {
          if (rows.has(value.id) || [...rows.values()].some(r => r.user_id === value.user_id && r.mode === value.mode && ["queued", "running"].includes(r.status))) return { error: { code: "23505" } };
          rows.set(value.id, { status: "queued", created_at: new Date().toISOString(), ...value });
          return { data: { ...rows.get(value.id) } };
        }
        const found = [...rows.values()].filter(r => filters.every(f => f(r)));
        if (operation === "update" && value.response && failures-- > 0) return { error: { code: "temporary" } };
        if (operation === "delete") found.forEach(r => rows.delete(r.id));
        if (operation === "update") found.forEach(r => Object.assign(r, value));
        return { data: single ? found[0] ? { ...found[0] } : null : found.map(r => ({ ...r })) };
      }).then(resolve, reject),
    }; return q;
  }, rpc: async (name, args) => {
    if (name === "claim_study_reply_job") {
      const row = rows.get(args.p_job_id);
      if (!row) return { data: [], error: null };
      if (row.parsed_result && ["queued", "running", "needs_reconcile"].includes(row.status)) {
        row.status = "running";
        row.heartbeat_at = new Date().toISOString();
        row.attempt_count = (row.attempt_count || 0) + 1;
        return { data: [clone(row)], error: null };
      }
      if (row.status === "queued") {
        Object.assign(row, {
          status: "running",
          started_at: row.started_at || new Date().toISOString(),
          heartbeat_at: new Date().toISOString(),
          attempt_count: (row.attempt_count || 0) + 1,
        });
        return { data: [clone(row)], error: null };
      }
      return { data: [], error: null };
    }
    if (name === "lease_study_reply_dispatch") {
      const row = rows.get(args.p_job_id);
      if (!row || row.status !== args.p_expected_status || row.attempt_count !== args.p_expected_attempt) return { data: [], error: null };
      row.dispatch_attempt_count = (row.dispatch_attempt_count || 0) + 1;
      row.last_dispatched_at = new Date().toISOString();
      return { data: [{ job_id: row.id, dispatch_attempt_count: row.dispatch_attempt_count, dispatched_at: row.last_dispatched_at }], error: null };
    }
    const row = rows.get(args.p_job_id);
    if (!row) return { data: [], error: null };
    const fencedLifecycleRpc = new Set([
      "persist_study_reply_provider_result",
      "mark_study_reply_billing_finalized",
      "record_study_reply_finalization_attempt",
      "finalize_study_reply_job",
    ]);
    if (fencedLifecycleRpc.has(name) && args.p_execution_attempt !== undefined
      && row.attempt_count !== args.p_execution_attempt) {
      return { data: [], error: null };
    }
    if (name === "persist_study_reply_provider_result") {
      if (!["running", "needs_reconcile"].includes(row.status)) return { data: [], error: null };
      Object.assign(row, {
        provider: row.provider || args.p_provider,
        provider_model: row.provider_model || args.p_provider_model,
        provider_request_id: row.provider_request_id || args.p_provider_request_id,
        provider_usage: row.provider_usage || args.p_provider_usage,
        provider_usage_present: row.provider_usage_present || args.p_provider_usage_present === true,
        finish_reason: row.finish_reason || args.p_finish_reason,
        parsed_result: row.parsed_result || args.p_parsed_result,
        result_persisted_at: row.result_persisted_at || new Date().toISOString(),
        provider_response_received_at: row.provider_response_received_at || new Date().toISOString(),
        provider_completed_at: row.provider_completed_at || new Date().toISOString(),
      });
      return { data: [clone(row)], error: null };
    }
    if (name === "mark_study_reply_billing_finalized") {
      if (!["running", "needs_reconcile", "succeeded", "failed"].includes(row.status)) return { data: [], error: null };
      if (!row.billing_status || row.billing_status === "pending") {
        row.billing_status = args.p_billing_status;
        row.billing_result = row.billing_result || args.p_billing_result;
        row.billing_finalized_at = row.billing_finalized_at || new Date().toISOString();
      }
      return { data: [clone(row)], error: null };
    }
    if (name === "record_study_reply_finalization_attempt") {
      if (!["running", "needs_reconcile", "succeeded", "failed"].includes(row.status)) return { data: [], error: null };
      row.finalization_attempt_count = (row.finalization_attempt_count || 0) + 1;
      row.finalization_last_attempt_at = new Date().toISOString();
      row.finalization_error = args.p_error_message;
      return { data: [clone(row)], error: null };
    }
    if (name === "finalize_study_reply_job") {
      if (!["running", "needs_reconcile", "succeeded", "failed"].includes(row.status)) return { data: [], error: null };
      if (finalizationFailures-- > 0) return { data: null, error: { code: "temporary" } };
      if (failures-- > 0) return { data: null, error: { code: "temporary" } };
      if (row.parsed_result && row.billing_status === "over_budget" && args.p_failure_response) {
        Object.assign(row, {
          status: "failed",
          response: row.response || args.p_failure_response,
          request_payload: null,
          finished_at: row.finished_at || new Date().toISOString(),
        });
      } else if (row.parsed_result && ["pending", "not_required", "settled"].includes(row.billing_status || "pending")) {
        if (!row.billing_status || row.billing_status === "pending") row.billing_status = row.reservation_key ? "settled" : "not_required";
        if (["not_required", "settled"].includes(row.billing_status)) {
          Object.assign(row, {
            status: "succeeded",
            response: row.response || args.p_response,
            request_payload: null,
            finished_at: row.finished_at || new Date().toISOString(),
          });
        }
      } else if (args.p_failure_response) {
        Object.assign(row, { status: "failed", response: args.p_failure_response, request_payload: null, finished_at: new Date().toISOString() });
      }
      return { data: [clone(row)], error: null };
    }
    if (name === "record_study_reply_provider_usage_if_owner" || name === "record_deepseek_provider_usage") {
      return { data: [{ ok: true, status: "provider_completed", reservation_key: args.p_reservation_key }], error: null };
    }
    if (name === "settle_study_reply_token_usage_if_owner" || name === "settle_deepseek_token_usage") {
      return { data: [tokenSettlementRow({ reservation_key: args.p_reservation_key })], error: null };
    }
    if (name === "release_study_reply_token_usage_if_owner" || name === "release_deepseek_token_usage") {
      return { data: [{ ok: true, status: "released", reservation_key: args.p_reservation_key, released_credits: 12 }], error: null };
    }
    return { data: [], error: null };
  } };
  return {
    rows,
    client,
    failWrites: (count) => { failures = count; },
    failFinalizationWrites: (count) => { finalizationFailures = count; },
  };
}
function setup(overrides = {}) {
  const db = database(); const calls = []; let modelCalls = 0;
  const handlers = createStudyJobHandlers({ getClient: () => db.client, requireUser: async () => ({ id: "user-a" }), env,
    getProductMode: async () => "subscriptions",
    assertModeFeature: async () => {},
    fetchImpl: async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 202 }); },
    makeAnswer: (options) => { assert.equal(options.timeBudgetMs, STUDY_JOB_BUDGET_MS); return async () => { modelCalls++; return done; }; }, ...overrides });
  return { db, calls, handlers, count: () => modelCalls };
}
const workerEvent = () => event({}, { "x-study-worker-secret": "secret" });
const statusEvent = () => ({ httpMethod: "GET", headers: {}, queryStringParameters: { jobId: id } });

test("聊天图片任务接受 chat 并把同一个 mode 传给 worker", async () => {
  let workerPayload;
  const s = setup({
    makeAnswer: (options) => {
      assert.equal(options.timeBudgetMs, STUDY_JOB_BUDGET_MS);
      return async (answerEvent) => {
        workerPayload = JSON.parse(answerEvent.body);
        return done;
      };
    },
  });

  const response = await s.handlers.submit(event({ ...payload, subject: "general", mode: "chat" }));
  assert.equal(response.statusCode, 202);
  assert.equal(s.db.rows.get(id).request_payload.mode, "chat");
  assert.equal(s.count(), 0);

  const workerResponse = await s.handlers.worker(workerEvent());
  assert.equal(workerResponse.statusCode, 202);
  assert.equal(workerPayload.mode, "chat");
  assert.equal(s.db.rows.get(id).status, "succeeded");
});

test("图片题目结构识别阶段在后台任务的持久化与 worker 调用之间保持不变", async () => {
  let workerPayload;
  const s = setup({
    makeAnswer: (options) => {
      assert.equal(options.timeBudgetMs, STUDY_JOB_BUDGET_MS);
      return async (answerEvent) => {
        workerPayload = JSON.parse(answerEvent.body);
        return done;
      };
    },
  });

  const response = await s.handlers.submit(event({ ...payload, phase: "question_extraction" }));
  assert.equal(response.statusCode, 202);
  assert.equal(s.db.rows.get(id).request_payload.phase, "question_extraction");
  await s.handlers.worker(workerEvent());
  assert.equal(workerPayload.phase, "question_extraction");
  assert.equal(s.db.rows.get(id).status, "succeeded");
});

test("study reply submit 保持 solve 和 explain 的原有 mode", async () => {
  for (const mode of ["solve", "explain"]) {
    const s = setup();
    const response = await s.handlers.submit(event({ ...payload, mode }));
    assert.equal(response.statusCode, 202, mode);
    assert.equal(s.db.rows.get(id).request_payload.mode, mode, mode);
  }
});

test("study reply submit 在创建任务前拒绝 batch_check", async () => {
  const s = setup();
  const response = await s.handlers.submit(event({ ...payload, subject: "general", mode: "batch_check" }));
  const body = JSON.parse(response.body);

  assert.equal(response.statusCode, 400);
  assert.equal(body.reason, "invalid_mode");
  assert.equal(s.db.rows.size, 0);
  assert.equal(s.calls.length, 0);
  assert.equal(s.count(), 0);
});

test("综合图片任务传递已认证的学习阶段，忽略客户端伪造设置", async () => {
  let workerUser;
  const s = setup({
    requireUser: async () => ({ id: "user-a", user_metadata: { learning_stage: "middle" } }),
    assertActive: async () => {},
    makeAnswer: (options) => async () => { workerUser = await options.requireUser(); return done; },
  });
  const response = await s.handlers.submit(event({ ...payload, subject: "general", learningStage: "university", system: "override" }));
  assert.equal(response.statusCode, 202);
  assert.equal(s.db.rows.get(id).request_payload.learningStage, "middle");
  assert.equal(s.db.rows.get(id).request_payload.system, undefined);
  await s.handlers.worker(workerEvent());
  assert.equal(workerUser.user_metadata.learning_stage, "middle");
  assert.equal(s.db.rows.get(id).status, "succeeded");
});

test("综合支持带图讲题检查，旧任务缺少学习阶段仍可运行", async () => {
  const checkedModes = [];
  const s = setup({ assertModeFeature: async (_client, _userId, mode) => { checkedModes.push(mode); } });
  assert.equal((await s.handlers.submit(event({ ...payload, subject: "general", mode: "explain" }))).statusCode, 202);
  assert.deepEqual(checkedModes, ["explain"]);
  delete s.db.rows.get(id).request_payload.learningStage;
  await s.handlers.worker(workerEvent());
  assert.equal(s.db.rows.get(id).status, "succeeded");
});

function entitlementQuery(result) {
  const query = {
    select() { return query; },
    eq() { return query; },
    not() { return query; },
    limit() { return query; },
    async maybeSingle() { return { data: result, error: null }; },
  };
  return query;
}

test("免费用户提交异步 explain 时在创建任务前被拒绝", async () => {
  const featureClient = {
    from(table) {
      if (table === "usage_entitlements") {
        return entitlementQuery({ user_id: "user-a", plan_key: "free", unlocked: false, period_ends_at: null });
      }
      if (table === "payment_orders") return entitlementQuery(null);
      assert.fail(`权限检查不应访问任务表 ${table}`);
    },
  };
  const handlers = createStudyJobHandlers({
    getClient: () => featureClient,
    requireUser: async () => ({ id: "user-a" }),
    getProductMode: async () => "subscriptions",
    assertModeFeature: assertStudyModeFeature,
    env,
  });

  const response = await handlers.submit(event({ ...payload, mode: "explain" }));
  const body = JSON.parse(response.body);
  assert.equal(response.statusCode, 403);
  assert.equal(body.reason, "feature_locked");
});

test("提交仅派发任务编号，重试同一编号不重复创建；worker只执行一次", async () => {
  const s = setup();
  assert.equal((await s.handlers.submit(event())).statusCode, 202);
  assert.equal(s.count(), 0);
  assert.deepEqual(JSON.parse(s.calls[0].init.body), { jobId: id });
  assert.equal((await s.handlers.submit(event())).statusCode, 202);
  assert.equal(s.calls.length, 1);
  await Promise.all([s.handlers.worker(workerEvent()), s.handlers.worker(workerEvent())]);
  assert.equal(s.count(), 1);
  assert.equal(s.db.rows.get(id).request_payload, null);
  const result = JSON.parse((await s.handlers.status(statusEvent())).body);
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.response, done);
});
test("错误worker密钥和其他账号都不能取走任务", async () => {
  const s = setup(); await s.handlers.submit(event());
  assert.equal((await s.handlers.worker(event())).statusCode, 403);
  const other = createStudyJobHandlers({ getClient: () => s.db.client, requireUser: async () => ({ id: "user-b" }), env });
  assert.equal((await other.status(statusEvent())).statusCode, 404);
  assert.equal(s.count(), 0);
});
test("配置缺失和错误模式在存图之前拒绝", async () => {
  const s = setup({ env: {} });
  assert.equal((await s.handlers.submit(event())).statusCode, 503);
  assert.equal(s.db.rows.size, 0);
  const valid = setup();
  assert.equal((await valid.handlers.submit(event({ ...payload, mode: "batch_check" }))).statusCode, 400);
  assert.equal(valid.db.rows.size, 0);
});
test("同一账号已有任务时不创建第二个付费任务", async () => {
  const s = setup(); await s.handlers.submit(event());
  const result = await s.handlers.submit(event({ ...payload, jobId: "22222222-2222-4222-8222-222222222222", recoveryProtocol: 1 }));
  assert.equal(result.statusCode, 202); assert.equal(s.db.rows.size, 1);
  assert.equal(JSON.parse(result.body).jobId, id);
  assert.equal(JSON.parse(result.body).resumed, true);
});
test("丢失派发回执仍返回原任务，状态轮询可重新派发", async () => {
  let time = Date.now(); let dispatches = 0;
  const s = setup({ now: () => time, fetchImpl: async () => { dispatches++; throw new Error("lost ack"); } });
  assert.equal((await s.handlers.submit(event())).statusCode, 202);
  time += 11_000;
  assert.equal((await s.handlers.status(statusEvent())).statusCode, 200);
  assert.equal(dispatches, 2);
});
test("写入最终回答失败时只重试保存，不重复调用模型", async () => {
  const s = setup(); await s.handlers.submit(event()); s.db.failWrites(2);
  await s.handlers.worker(workerEvent());
  assert.equal(s.count(), 1); assert.equal(s.db.rows.get(id).status, "succeeded");
});

test("provider 成功后第一次 finalization 写入失败，重试只恢复 durable receipt", async () => {
  const reservation = { reservationKey: "study-reservation-1", reservedCredits: 12 };
  const s = setup({ makeAnswer: (options) => lifecycleAnswer(options, { reservation }) });
  await s.handlers.submit(event());
  // finalization RPC 会短暂失败三次；receipt 与 billing marker 仍留在任务行。
  s.db.failFinalizationWrites(3);
  const first = await s.handlers.worker(workerEvent());
  assert.equal(JSON.parse(first.body).status, "finalization_pending");
  assert.equal(s.count(), 0, "测试 provider 在 receipt 回调前不会被重复调用");
  assert.deepEqual(s.db.rows.get(id).parsed_result, { content: providerResult.content });
  assert.equal(s.db.rows.get(id).billing_status, "settled");

  const second = await s.handlers.worker(workerEvent());
  assert.equal(JSON.parse(second.body).status, "succeeded");
  assert.equal(s.count(), 0, "worker retry 必须从 receipt finalize，不能再次调用 provider");
  assert.equal(s.db.rows.get(id).request_payload, null);
});

test("provider receipt 已存在时 worker retry 不再调用 provider", async () => {
  let called = 0;
  const s = setup({
    makeAnswer: () => async () => {
      called += 1;
      throw new Error("durable receipt should be enough");
    },
  });
  await s.handlers.submit(event());
  Object.assign(s.db.rows.get(id), {
    status: "running",
    provider: "deepseek",
    provider_model: "deepseek-flash",
    provider_request_id: "provider-request-1",
    provider_response_received_at: new Date().toISOString(),
    provider_started_at: new Date().toISOString(),
    provider_completed_at: new Date().toISOString(),
    provider_usage: providerResult.providerUsage,
    provider_usage_present: true,
    finish_reason: "stop",
    parsed_result: { content: providerResult.content },
    result_persisted_at: new Date().toISOString(),
    billing_status: "settled",
  });

  const result = await s.handlers.worker(workerEvent());
  assert.equal(JSON.parse(result.body).status, "succeeded");
  assert.equal(called, 0);
  assert.equal(s.db.rows.get(id).status, "succeeded");
});

test("provider receipt 已落库但 worker 在最终状态前中断，status refresh 可恢复答案", async () => {
  const s = setup({ makeAnswer: (options) => lifecycleAnswer(options) });
  await s.handlers.submit(event());
  // Equivalent to a worker crash/connection loss after the receipt write and
  // before the final job-state write: all finalization attempts in this
  // invocation fail, while the next HTTP refresh replays the durable receipt.
  s.db.failFinalizationWrites(3);
  const workerResult = await s.handlers.worker(workerEvent());
  assert.equal(JSON.parse(workerResult.body).status, "finalization_pending");
  assert.deepEqual(s.db.rows.get(id).parsed_result, { content: providerResult.content });
  const status = JSON.parse((await s.handlers.status(statusEvent())).body);
  assert.equal(status.status, "succeeded");
  assert.equal(status.providerRequestId, "provider-request-1");
  assert.equal(status.providerUsagePresent, true);
});

test("重复 finalization 只保留第一次 response，结果和 billing 不被改写", async () => {
  const s = setup({ makeAnswer: (options) => lifecycleAnswer(options) });
  await s.handlers.submit(event());
  await s.handlers.worker(workerEvent());
  const first = JSON.parse((await s.handlers.status(statusEvent())).body);
  const second = JSON.parse((await s.handlers.status(statusEvent())).body);
  assert.equal(first.status, "succeeded");
  assert.deepEqual(second.response, first.response);
  assert.equal(s.db.rows.get(id).billing_status, "not_required");
});

test("stale running job 有 durable receipt 时保留并完成，不降级成 provider failure", async () => {
  const s = setup();
  await s.handlers.submit(event());
  const stale = new Date(Date.now() - 14 * 60_000).toISOString();
  Object.assign(s.db.rows.get(id), {
    status: "running",
    heartbeat_at: stale,
    started_at: stale,
    provider_started_at: stale,
    provider_completed_at: stale,
    provider_response_received_at: stale,
    parsed_result: { content: providerResult.content },
    result_persisted_at: stale,
    provider_request_id: "provider-request-1",
    billing_status: "settled",
  });
  const status = JSON.parse((await s.handlers.status(statusEvent())).body);
  assert.equal(status.status, "succeeded");
  assert.equal(s.db.rows.get(id).request_payload, null);
});

test("stale running job 没有 receipt 但已过 provider boundary 时进入 needs_reconcile", async () => {
  const s = setup();
  await s.handlers.submit(event());
  const stale = new Date(Date.now() - 14 * 60_000).toISOString();
  Object.assign(s.db.rows.get(id), {
    status: "running",
    heartbeat_at: stale,
    started_at: stale,
    provider_started_at: stale,
    parsed_result: null,
  });
  const status = JSON.parse((await s.handlers.status(statusEvent())).body);
  assert.equal(status.status, "needs_reconcile");
  assert.equal(status.lastErrorCode, "provider_result_unknown");
  assert.equal(s.count(), 0);
});

test("pending billing operation 重放使用相同 reservation key，结算失败后仍能恢复", async () => {
  const s = setup({ makeAnswer: () => async () => { throw new Error("must not call provider"); } });
  await s.handlers.submit(event());
  const row = s.db.rows.get(id);
  const reservationKey = "study-reservation-replay";
  Object.assign(row, {
    status: "running",
    reservation_key: reservationKey,
    reserved_credits: 12,
    provider: "deepseek",
    provider_model: "deepseek-flash",
    provider_usage: providerResult.providerUsage,
    provider_usage_present: true,
    parsed_result: { content: providerResult.content },
    result_persisted_at: new Date().toISOString(),
    billing_status: "pending",
    request_payload: {
      ...row.request_payload,
      reservationSnapshot: { reservationKey, reservedCredits: 12 },
      usageSnapshot,
    },
  });
  const originalRpc = s.db.client.rpc;
  let settleCalls = 0;
  const settleKeys = [];
  s.db.client.rpc = async (name, args) => {
    if (name === "record_study_reply_provider_usage_if_owner") {
      return { data: [{ ok: true, status: "provider_completed", reservation_key: args.p_reservation_key }], error: null };
    }
    if (name === "settle_study_reply_token_usage_if_owner") {
      settleCalls += 1;
      settleKeys.push(args.p_reservation_key);
      // "temporary …" is a transient transport error. One helper call now
      // retries it twice (3 attempts). Exhaust that budget, then let replay recover.
      if (settleCalls <= 3) return { data: null, error: { message: "temporary billing outage" } };
      return {
        data: [{ ...tokenSettlementRow(), reservation_key: args.p_reservation_key }],
        error: null,
      };
    }
    return originalRpc(name, args);
  };

  const first = await s.handlers.worker(workerEvent());
  assert.equal(JSON.parse(first.body).status, "finalization_pending");
  assert.equal(s.db.rows.get(id).billing_status, "pending");
  assert.equal(settleCalls, 3);
  const second = await s.handlers.worker(workerEvent());
  assert.equal(JSON.parse(second.body).status, "succeeded");
  assert.equal(settleCalls, 4, "三次瞬态失败耗尽后，replay 仍用同一 reservation key 完成结算");
  assert.deepEqual(settleKeys, [reservationKey, reservationKey, reservationKey, reservationKey]);
  assert.equal(s.count(), 0);
});

test("provider receipt 已落库但 billing pending 时，HTTP status refresh 可完成恢复", async () => {
  const s = setup({ makeAnswer: () => async () => { throw new Error("must not call provider"); } });
  await s.handlers.submit(event());
  const row = s.db.rows.get(id);
  const reservationKey = "study-reservation-status-refresh";
  Object.assign(row, {
    status: "running",
    reservation_key: reservationKey,
    reserved_credits: 12,
    provider: "deepseek",
    provider_model: "deepseek-flash",
    provider_request_id: providerResult.providerRequestId,
    provider_usage: providerResult.providerUsage,
    provider_usage_present: true,
    finish_reason: providerResult.finishReason,
    parsed_result: { content: providerResult.content },
    // The worker crashed after persisting: it has been quiet past the grace.
    result_persisted_at: new Date(Date.now() - 60_000).toISOString(),
    heartbeat_at: new Date(Date.now() - 60_000).toISOString(),
    billing_status: "pending",
    request_payload: {
      ...row.request_payload,
      reservationSnapshot: { reservationKey, reservedCredits: 12 },
      usageSnapshot,
    },
  });
  const originalRpc = s.db.client.rpc;
  let settleCalls = 0;
  s.db.client.rpc = async (name, args) => {
    if (name === "record_study_reply_provider_usage_if_owner") {
      return { data: [{ ok: true, status: "provider_completed", reservation_key: args.p_reservation_key }], error: null };
    }
    if (name === "settle_study_reply_token_usage_if_owner") {
      settleCalls += 1;
      return { data: [{ ...tokenSettlementRow(), reservation_key: args.p_reservation_key }], error: null };
    }
    return originalRpc(name, args);
  };

  const status = JSON.parse((await s.handlers.status(statusEvent())).body);
  assert.equal(status.status, "succeeded");
  assert.equal(status.billingStatus, "settled");
  assert.equal(status.providerRequestId, providerResult.providerRequestId);
  assert.equal(settleCalls, 1);
  assert.equal(s.count(), 0);
});

test("durable over_budget marker replay 为失败结果，不会误交付答案", async () => {
  const s = setup({ makeAnswer: () => async () => { throw new Error("must not call provider"); } });
  await s.handlers.submit(event());
  Object.assign(s.db.rows.get(id), {
    status: "running",
    provider: "deepseek",
    provider_model: "deepseek-flash",
    parsed_result: { content: providerResult.content },
    result_persisted_at: new Date().toISOString(),
    billing_status: "over_budget",
  });

  const status = JSON.parse((await s.handlers.status(statusEvent())).body);
  assert.equal(status.status, "failed");
  assert.equal(status.response.statusCode, 429);
  assert.equal(JSON.parse(status.response.body).reason, "actual_usage_exceeds_balance");
  assert.equal(s.db.rows.get(id).request_payload, null);
  assert.equal(s.count(), 0);
});

test("study reply SQL 只保存 receipt 与生命周期，不复制价格额度套餐规则", () => {
  const sql = readFileSync(new URL("../supabase_study_reply_jobs_receipts.sql", import.meta.url), "utf8");
  assert.match(sql, /provider_request_id/);
  assert.match(sql, /billing_operation_id/);
  assert.match(sql, /finalization_error/);
  assert.doesNotMatch(sql, /\b(price_cents|quota_limit|plan_key|features|model_weight)\b/i);
});

test("后台权限错误完整送回客户端，不伪装成模型或网络失败", async () => {
  const forbidden = { statusCode: 403, body: JSON.stringify({ reason: "model_locked", error: "当前套餐未开放" }) };
  const s = setup({ makeAnswer: () => async () => forbidden }); await s.handlers.submit(event()); await s.handlers.worker(workerEvent());
  assert.deepEqual(JSON.parse((await s.handlers.status(statusEvent())).body).response, forbidden);
});
test("进程被强制终止后不会无限等待，也不会重调模型", async () => {
  const time = Date.now(); const s = setup({ now: () => time + 16 * 60_000 });
  s.db.rows.set(id, { id, user_id: "user-a", status: "running", started_at: new Date(time).toISOString(), request_payload: payload });
  const result = JSON.parse((await s.handlers.status(statusEvent())).body);
  assert.equal(result.status, "failed"); assert.equal(s.db.rows.get(id).request_payload, null); assert.equal(s.count(), 0);
});
function storage() { const entries = new Map(); return { getItem: k => entries.get(k), setItem: (k,v) => entries.set(k,v), removeItem: k => entries.delete(k), entries }; }

test("图片轮询跨过30秒仍收到回答，临时网络失败不重新提交", async () => {
  let time = 0, polls = 0, submits = 0, jobId;
  const result = await imageReplyJob(payload, "account-a", async (path, init) => {
    if (path.endsWith("submit")) { submits++; jobId = JSON.parse(init.body).jobId; return { jobId }; }
    polls++; if (polls === 2) throw Object.assign(new Error("offline"), { reason: "network_error" });
    return { jobId, status: time > 35_000 ? "succeeded" : "running", response: done };
  }, { now: () => time, pause: async ms => { time += ms; }, storage: storage() });
  assert.equal(result.content[0].text, "先观察题目条件。"); assert.equal(submits, 1); assert.ok(time > 30_000);
});
test("图片任务报告可观测生命周期，不用随机文案猜阶段", async () => {
  let polls = 0; let jobId;
  const progress = [];
  await imageReplyJob(payload, "account-a", async (path, init) => {
    if (path.endsWith("submit")) {
      jobId = JSON.parse(init.body).jobId;
      return { jobId };
    }
    polls += 1;
    return polls === 1
      ? { jobId, status: "running" }
      : { jobId, status: "succeeded", response: done };
  }, { pause: async () => {}, storage: storage(), onProgress: (phase) => progress.push(phase) });
  assert.deepEqual(progress, ["submitting", "queued", "running", "succeeded"]);
});
test("提交回执丢失时复用同一任务编号，不重新扣费", async () => {
  const ids = []; let jobId;
  await imageReplyJob(payload, "a", async (path, init) => {
    if (path.endsWith("submit")) { jobId = JSON.parse(init.body).jobId; ids.push(jobId); if (ids.length === 1) throw Object.assign(new Error(), { reason: "network_error" }); return { jobId }; }
    return { jobId, status: "succeeded", response: done };
  }, { pause: async () => {}, storage: storage() });
  assert.equal(ids.length, 2); assert.equal(ids[0], ids[1]);
});
test("后台最终失败和403不继续轮询，保留退款标记", async () => {
  let requests = 0, jobId;
  await assert.rejects(imageReplyJob(payload, "a", async (path, init) => {
    requests++; if (path.endsWith("submit")) { jobId = JSON.parse(init.body).jobId; return { jobId }; }
    return { jobId, status: "failed", response: { statusCode: 502, body: JSON.stringify({ error: "服务不可用", reason: "ai_provider_error", usageRefunded: true }) } };
  }, { pause: async () => {}, storage: storage() }), e => e.reason === "ai_provider_error" && e.usageRefunded);
  assert.equal(requests, 2);
});
test("缺少数据库升级立即反馈，不让用户等待16分钟", async () => {
  await assert.rejects(imageReplyJob(payload, "a", async () => { throw Object.assign(new Error(), { reason: "database_migration_required", status: 503 }); }, { pause: async () => { assert.fail("must not poll"); }, storage: storage() }), e => e.reason === "database_migration_required");
});
test("图片追问走后台，纯文字保持同步，结果格式兼容原页面", async () => {
  const paths = []; let jobId;
  const fetchImpl = async (path, init) => {
    paths.push(path);
    if (path.endsWith("submit")) { jobId = JSON.parse(init.body).jobId; return Response.json({ jobId }); }
    if (path.includes("status?")) return Response.json({ jobId, status: "succeeded", response: done });
    return Response.json(JSON.parse(done.body));
  };
  const followup = [photo, { role: "assistant", content: "之前回答" }, { role: "user", content: "为什么？" }];
  assert.ok(containsStudyImages(followup));
  for (const mode of ["solve", "explain"]) assert.equal((await askClaude(followup, "math", mode, "token", "default", { fetchImpl })).text, "先观察题目条件。");
  await askClaude([{ role: "user", content: "1+1" }], "math", "solve", "token", "default", { fetchImpl });
  assert.equal(paths.filter(p => p === "/api/ask-claude").length, 1);
});

test("图片题目结构识别阶段由客户端传到后台任务提交体", async () => {
  let jobId;
  let submitted;
  const fetchImpl = async (path, init) => {
    if (path.endsWith("submit")) {
      submitted = JSON.parse(init.body);
      jobId = submitted.jobId;
      return Response.json({ jobId });
    }
    return Response.json({ jobId, status: "succeeded", response: done });
  };

  const result = await askClaude([photo], "math", "solve", "token", "default", {
    fetchImpl,
    phase: "question_extraction",
  });

  assert.equal(result.text, "先观察题目条件。");
  assert.equal(submitted.phase, "question_extraction");
});

test("等待超时后再次查看仍使用原任务，缓存不含图片与账号凭据", async () => {
  const saved = storage(); let time = 0, previousId;
  await assert.rejects(imageReplyJob(payload, "private-token", async (path, init) => {
    if (path.endsWith("submit")) { previousId = JSON.parse(init.body).jobId; return { jobId: previousId }; }
    return { jobId: previousId, status: "running" };
  }, { now: () => time, pause: async () => { time += 17 * 60_000; }, storage: saved }), e => e.reason === "study_job_wait_timeout");
  assert.doesNotMatch(JSON.stringify([...saved.entries]), /private-token|photo|messages/);
  await imageReplyJob(payload, "private-token", async (path, init) => {
    if (path.endsWith("submit")) { assert.equal(JSON.parse(init.body).jobId, previousId); return { jobId: previousId }; }
    return { jobId: previousId, status: "succeeded", response: done };
  }, { now: () => time, storage: saved });
  assert.equal(saved.entries.size, 0);
});

test("定时清理移除过期图片和旧结果，保留仍在正常运行的任务", async () => {
  const db = database(); const time = Date.now();
  db.rows.set("old", { id: "old", status: "running", started_at: new Date(time - 16 * 60_000).toISOString(), heartbeat_at: new Date(time - 16 * 60_000).toISOString(), request_payload: payload });
  db.rows.set("active", { id: "active", status: "running", started_at: new Date(time - 60_000).toISOString(), heartbeat_at: new Date(time - 60_000).toISOString(), request_payload: payload });
  db.rows.set("finished", { id: "finished", status: "succeeded", finished_at: new Date(time - 25 * 60 * 60_000).toISOString() });
  await cleanupStudyJobs(db.client, time);
  assert.equal(db.rows.get("old").request_payload, null);
  assert.equal(db.rows.get("old").status, "failed");
  assert.equal(db.rows.get("active").status, "running");
  assert.equal(db.rows.has("finished"), false);
});
