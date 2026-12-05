import test from "node:test";
import assert from "node:assert/strict";
import {
  addTokenBillingDiagnostics,
  callIdempotentTokenBillingRpc,
} from "../cloudflare/api/ai/idempotentTokenBillingRpc.ts";
import {
  markTokenProviderStarted,
  tokenBillingError,
  UsageHttpError,
  callDeepSeek,
} from "../cloudflare/api/ai/deepseek-billing.js";
import { invokeBatchCheckDeepSeek } from "../cloudflare/api/jobs/batchCheckModel.ts";
import { createBatchCheckWorkerHandler } from "../cloudflare/compat/batch-check-worker-background.js";
import { BATCH_CHECK_MAX_OUTPUT_TOKENS } from "../shared/batchCheckConfig.ts";
import { logBatchCheckEvent } from "../cloudflare/compat/_lib/batch-check-logging.js";

type AnyRecord = Record<string, any>;

const USER_ID = "11111111-1111-4111-8111-111111111111";
const JOB_ID = "33333333-3333-4333-8333-333333333333";
const RESERVATION_KEY = "batch-check-reservation";

test("idempotent billing RPC retries only transient errors with stable key, args, and bounded delays", async () => {
  const args = { p_reservation_key: RESERVATION_KEY, p_target_user_id: USER_ID };
  const seen: Array<{ name: string; args: Record<string, unknown> }> = [];
  const delays: number[] = [];
  const client = {
    async rpc(name: string, receivedArgs: Record<string, unknown>) {
      seen.push({ name, args: receivedArgs });
      if (seen.length < 3) {
        return { data: null, error: { code: "40001", message: "sensitive postgres details" }, status: 500 };
      }
      return { data: [{ ok: true, status: "reserved" }], error: null, status: 200 };
    },
  };

  const result = await callIdempotentTokenBillingRpc(client, "reserve_provider_token_usage", args, {
    delay: async (milliseconds) => { delays.push(milliseconds); },
  });

  assert.equal(result.error, null);
  assert.deepEqual(result.data, [{ ok: true, status: "reserved" }]);
  assert.deepEqual(delays, [200, 600]);
  assert.equal(seen.length, 3);
  assert.ok(seen.every((call) => call.name === "reserve_provider_token_usage" && call.args === args));
  assert.ok(seen.every((call) => call.args.p_reservation_key === RESERVATION_KEY));
});

test("PostgREST transient codes and response-level HTTP status retry; permanent SQLSTATEs do not", async () => {
  const retryDelays: number[] = [];
  let calls = 0;
  const retryable = await callIdempotentTokenBillingRpc(
    { rpc: async () => {
      calls += 1;
      if (calls === 1) return { data: null, error: { code: "PGRST003", message: "pool timeout" }, status: 504 };
      if (calls === 2) return { data: null, error: { message: "gateway unavailable" }, status: 503 };
      return { data: [{ ok: true }], error: null, status: 200 };
    } },
    "settle_deepseek_token_usage",
    { p_reservation_key: RESERVATION_KEY },
    { delay: async (ms) => { retryDelays.push(ms); } },
  );
  assert.equal(retryable.error, null);
  assert.equal(calls, 3);
  assert.deepEqual(retryDelays, [200, 600]);

  for (const code of ["42501", "23505", "PGRST202"]) {
    let permanentCalls = 0;
    const permanent = await callIdempotentTokenBillingRpc(
      { rpc: async () => {
        permanentCalls += 1;
        return { data: null, error: { code, message: "sensitive constraint or permission detail" }, status: 500 };
      } },
      "mark_deepseek_provider_started",
      { p_reservation_key: RESERVATION_KEY },
      { delay: async () => assert.fail("permanent error must not back off") },
    );
    assert.equal(permanentCalls, 1);
    assert.equal(permanent.error?.dbCode, code);
    assert.equal(permanent.error?.dbHttpStatus, 500);
    assert.equal(permanent.error?.migrationError, code === "PGRST202");
    assert.doesNotMatch(permanent.error?.message || "", /sensitive/);
  }
});

test("ledger business rows are returned once without retrying and wrapped logs keep safe diagnostics", async () => {
  let calls = 0;
  const business = await callIdempotentTokenBillingRpc(
    { rpc: async () => {
      calls += 1;
      return {
        data: [{ ok: false, status: "released", reason: "reservation_not_active" }],
        error: null,
      };
    } },
    "mark_deepseek_provider_started",
    { p_reservation_key: RESERVATION_KEY },
  );
  assert.equal(calls, 1);
  assert.equal(business.error, null);

  let captured = "";
  const originalError = console.error;
  console.error = (...values: unknown[]) => { captured = String(values[1] || ""); };
  try {
    const finalFailure = await callIdempotentTokenBillingRpc(
      { rpc: async () => ({ data: null, error: { message: "raw private database body" }, status: 503 }) },
      "settle_deepseek_token_usage",
      { p_reservation_key: RESERVATION_KEY },
      { delay: async () => {} },
    );
    assert.equal(finalFailure.error?.dbHttpStatus, 503, "Supabase response-level status is retained");
    let wrappedError: AnyRecord | null = null;
    assert.throws(() => tokenBillingError(finalFailure.error), (error: unknown) => {
      const wrapped = error as AnyRecord;
      wrappedError = wrapped;
      assert.ok(error instanceof UsageHttpError);
      assert.equal(wrapped.billingRpc, "settle_deepseek_token_usage");
      assert.equal(wrapped.dbCode, undefined);
      assert.equal(wrapped.dbHttpStatus, 503);
      assert.doesNotMatch(wrapped.message, /raw private database body/);
      return true;
    });
    addTokenBillingDiagnostics(wrappedError!, {}, null, {
      status: "provider_completed",
      reason: "actual_charge_exceeds_reservation",
    });
    logBatchCheckEvent("error", "billing_recovery_pending", {
      error: wrappedError,
    });
  } finally {
    console.error = originalError;
  }
  const logged = JSON.parse(captured) as AnyRecord;
  assert.equal(logged.billingRpc, "settle_deepseek_token_usage");
  assert.equal(logged.dbCode, null);
  assert.equal(logged.dbHttpStatus, 503);
  assert.equal(logged.ledgerStatus, "provider_completed");
  assert.equal(logged.ledgerReason, "actual_charge_exceeds_reservation");
  assert.doesNotMatch(captured, /raw private database body/);
});

function batchWorkerClient() {
  const job: AnyRecord = {
    id: JOB_ID,
    user_id: USER_ID,
    reservation_key: RESERVATION_KEY,
    billing_operation_id: "batch-check-operation",
    status: "queued",
    attempt_count: 0,
    request_payload: {
      subject: "math",
      mode: "batch_check",
      provider: "deepseek",
      providerModel: "deepseek-flash",
      messages: [{ role: "user", content: "请检查这份作业" }],
      maxTokens: BATCH_CHECK_MAX_OUTPUT_TOKENS,
      reservationSnapshot: { reservedCredits: 100 },
      usageSnapshot: { quotaLimit: 300, quotaUsed: 10, topupBalance: 0, modelUsage: {} },
    },
  };
  const calls: Array<{ name: string; args: AnyRecord }> = [];
  const client = {
    async rpc(name: string, args: AnyRecord) {
      calls.push({ name, args });
      if (name === "claim_batch_check_job") {
        job.status = "running";
        job.attempt_count = 1;
        return { data: [job], error: null };
      }
      if (name === "mark_deepseek_provider_started") {
        return { data: [{ ok: true, status: "provider_started", reservation_key: args.p_reservation_key }], error: null };
      }
      if (name === "record_batch_check_provider_usage_if_owner") {
        return { data: [{ ok: true, status: "provider_completed" }], error: null };
      }
      if (name === "persist_batch_check_provider_result") {
        return { data: [{ ...job, provider_usage: args.p_provider_usage, parsed_result: args.p_parsed_result }], error: null };
      }
      if (name === "settle_batch_check_token_usage_if_owner") {
        return { data: [{ ok: true, status: "settled", charged_credits: 1, released_credits: 99, quota_used: 11, topup_balance: 0, used_count: 1, model_usage: { default: 1 } }], error: null };
      }
      if (name === "release_batch_check_token_usage_if_owner") {
        return { data: [{ ok: true, status: "released", reservation_key: args.p_reservation_key }], error: null };
      }
      if (name === "mark_batch_check_billing_finalized") {
        return { data: [{ ...job, billing_status: args.p_billing_status }], error: null };
      }
      if (name === "finalize_batch_check_job") {
        return { data: [{ ...job, status: "succeeded" }], error: null };
      }
      throw new Error(`Unexpected RPC ${name}`);
    },
    from(table: string) {
      if (table === "account_restrictions") {
        const query = { select() { return query; }, eq() { return query; }, maybeSingle: async () => ({ data: null, error: null }) };
        return query;
      }
      assert.equal(table, "batch_check_jobs");
      let update: AnyRecord = {};
      const query: AnyRecord = {
        update(values: AnyRecord) { update = values; return query; },
        eq() { return query; },
        in() { return query; },
        is() { return query; },
        select() { return query; },
        async maybeSingle() { return { data: { ...job, ...update }, error: null }; },
      };
      return query;
    },
  };
  return { client, calls };
}

const workerEvent = {
  httpMethod: "POST",
  headers: { "x-studywam-worker-secret": "test-worker-secret" },
  body: JSON.stringify({ jobId: JOB_ID }),
};

test("injected Cloudflare model path sends medium with 32K once and leaves truncation as a whole-task failure", async () => {
  for (const truncated of [false, true]) {
    const state = batchWorkerClient();
    const requests: AnyRecord[] = [];
    const fetchImpl = async (_url: string, options: AnyRecord) => {
      requests.push(JSON.parse(options.body));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "provider-request-safe-id",
          choices: [{
            finish_reason: truncated ? "length" : "stop",
            message: { content: truncated ? "partial list" : JSON.stringify({ status: "complete", allClear: true, imageCount: 0, issues: [], unreadable: [] }) },
          }],
          usage: { prompt_tokens: 100, completion_tokens: 30 },
        }),
      };
    };
    const createWorkerHandler = createBatchCheckWorkerHandler as unknown as (
      options: Record<string, unknown>,
    ) => (event: Record<string, unknown>) => Promise<AnyRecord>;
    const handler = createWorkerHandler({
      getClient: () => state.client as any,
      expectedWorkerSecret: "test-worker-secret",
      fetchImpl: fetchImpl as any,
      providerRetryDelayMs: 0,
      callModel: (messages: unknown[], system: string, options: Record<string, unknown>) =>
        invokeBatchCheckDeepSeek(callDeepSeek as any, messages, system, options, "test-deepseek-key"),
    });

    const response = await handler(workerEvent);
    assert.equal(requests.length, 1, "neither truncation nor empty-output retry should make a second provider request");
    assert.equal(requests[0].reasoning_effort, "medium");
    assert.equal(requests[0].max_tokens, BATCH_CHECK_MAX_OUTPUT_TOKENS);
    assert.equal(requests[0].model, "deepseek-flash");
    if (truncated) {
      assert.equal(response.statusCode, 202);
      assert.equal(JSON.parse(response.body).status, "failed");
      assert.ok(state.calls.some((call) => call.name === "release_batch_check_token_usage_if_owner"));
      assert.equal(state.calls.some((call) => call.name === "persist_batch_check_provider_result"), false);
    } else {
      assert.equal(response.statusCode, 202);
      assert.equal(JSON.parse(response.body).status, "succeeded");
      assert.ok(state.calls.some((call) => call.name === "settle_batch_check_token_usage_if_owner"));
    }
  }
});

test("mark-provider-started retries a transient SQLSTATE without changing reservation key", async () => {
  const calls: Array<{ name: string; args: AnyRecord }> = [];
  const client = {
    async rpc(name: string, args: AnyRecord) {
      calls.push({ name, args });
      if (calls.length === 1) return { data: null, error: { code: "40P01", message: "deadlock" } };
      return { data: [{ ok: true, status: "provider_started" }], error: null };
    },
  };
  const reservation = { reservationKey: RESERVATION_KEY, status: "reserved" };
  await markTokenProviderStarted(client, USER_ID, reservation);
  assert.equal(calls.length, 2);
  assert.equal(reservation.status, "provider_started");
  assert.equal(calls[0].args.p_reservation_key, calls[1].args.p_reservation_key);
});
