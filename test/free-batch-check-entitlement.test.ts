import test from "node:test";
import assert from "node:assert/strict";
import { createBatchCheckSubmitHandler } from "../cloudflare/compat/batch-check-submit.js";
import { settleTokenUsage } from "../cloudflare/compat/_lib/deepseek-billing.js";
import { DEEPSEEK_V41_FLASH_MODEL } from "../shared/deepseekModels.ts";
import { resolveProviderTokenPricing } from "../shared/providerTokenBilling.ts";

type JsonObject = Record<string, unknown>;

type BatchCheckResponseBody = {
  jobId?: string;
  status?: string;
  reason?: string;
  error?: string;
};

type QueryResult = {
  data: unknown;
  error: unknown;
};

type QueryBuilder = {
  select: (...args: unknown[]) => QueryBuilder;
  eq: (...args: unknown[]) => QueryBuilder;
  not: (...args: unknown[]) => QueryBuilder;
  limit: (...args: unknown[]) => QueryBuilder;
  abortSignal: (...args: unknown[]) => QueryBuilder;
  maybeSingle: () => Promise<QueryResult>;
};

type InsertQuery = {
  select: (...args: unknown[]) => InsertQuery;
  maybeSingle: () => Promise<QueryResult>;
};

// 真实 supabase rpc 返回可 await 的查询构造器，且带 abortSignal；#185 起免费 / 过期套餐会走赠送投影 RPC 并链式调用 abortSignal。
type RpcQuery = Promise<QueryResult> & { abortSignal: (signal?: AbortSignal) => Promise<QueryResult> };

type MockClient = {
  rpc: (name: string, args: JsonObject) => RpcQuery | Promise<QueryResult>;
  from: (table: string) => QueryBuilder | { insert: (values: JsonObject) => InsertQuery };
};

type BatchJobInsert = {
  reservation_key: string | null;
  request_payload: {
    usageSnapshot: {
      planKey: string;
      features: {
        batchCheck: boolean;
        wrongBook: boolean;
      };
    };
  };
};

type SubmitCall =
  | { type: "rpc"; name: string; args: JsonObject }
  | { type: "insert"; values: JsonObject }
  | { type: "trigger"; url: string; options?: RequestInit };

type SubmitState = {
  client: MockClient;
  calls: SubmitCall[];
  reads: string[];
  inserted: BatchJobInsert | null;
};

const USER_ID = "11111111-1111-4111-8111-111111111111";
const JOB_ID = "33333333-3333-4333-8333-333333333333";

function queryResult(data: unknown, error: unknown = null): QueryBuilder {
  const query: QueryBuilder = {
    select: () => query,
    eq: () => query,
    not: () => query,
    limit: () => query,
    abortSignal: () => query,
    maybeSingle: async () => ({ data, error }),
  };
  return query;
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

function isJsonObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function bodyOf(response: { body: string }): BatchCheckResponseBody {
  const parsed: unknown = JSON.parse(response.body);
  if (!isJsonObject(parsed)) throw new Error("expected a JSON object response");
  const body: BatchCheckResponseBody = {};
  if (typeof parsed.jobId === "string") body.jobId = parsed.jobId;
  if (typeof parsed.status === "string") body.status = parsed.status;
  if (typeof parsed.reason === "string") body.reason = parsed.reason;
  if (typeof parsed.error === "string") body.error = parsed.error;
  return body;
}

function insertedJobFrom(values: JsonObject): BatchJobInsert {
  const payload = values.request_payload;
  if (!isJsonObject(payload)) throw new Error("missing request payload");
  const usageSnapshot = payload.usageSnapshot;
  if (!isJsonObject(usageSnapshot)) throw new Error("missing usage snapshot");
  const features = usageSnapshot.features;
  if (!isJsonObject(features)) throw new Error("missing feature snapshot");
  if (
    typeof usageSnapshot.planKey !== "string"
    || typeof features.batchCheck !== "boolean"
    || typeof features.wrongBook !== "boolean"
  ) {
    throw new Error("invalid batch-check entitlement snapshot");
  }
  return {
    reservation_key: typeof values.reservation_key === "string" ? values.reservation_key : null,
    request_payload: {
      usageSnapshot: {
        planKey: usageSnapshot.planKey,
        features: {
          batchCheck: features.batchCheck,
          wrongBook: features.wrongBook,
        },
      },
    },
  };
}

function submitClient({ planKey = "free", quotaUsed = 5 }: { planKey?: string; quotaUsed?: number } = {}): SubmitState {
  const quotaLimit = planKey === "free" ? 30 : 400;
  const exhausted = quotaUsed >= quotaLimit;
  const calls: SubmitCall[] = [];
  const reads: string[] = [];
  let inserted: BatchJobInsert | null = null;
  const entitlement = {
    user_id: USER_ID,
    plan_key: planKey,
    unlocked: false,
    quota_limit: quotaLimit,
    quota_used: quotaUsed,
    period_ends_at: planKey === "free" ? null : "2099-01-01T00:00:00.000Z",
  };
  const usage = {
    ok: !exhausted,
    access_mode: planKey === "free" ? "free" : "subscription",
    unlocked: false,
    plan_key: planKey,
    plan_label: planKey === "free" ? "免费" : "Pro",
    quota_limit: quotaLimit,
    quota_used: quotaUsed,
    remaining: Math.max(0, quotaLimit - quotaUsed),
    topup_balance: 0,
    model_usage: {},
    period_ends_at: entitlement.period_ends_at,
    model_allowed: true,
    reason: exhausted ? "quota_exhausted" : null,
  };
  const client: MockClient = {
    rpc: (name: string, args: JsonObject) => {
      if (name === "max_gift_project_entitlement") {
        const projected = Promise.resolve<QueryResult>({ data: entitlement, error: null });
        return Object.assign(projected, { abortSignal: () => projected });
      }
      calls.push({ type: "rpc", name, args });
      if (name === "reserve_provider_token_usage") {
        return Promise.resolve<QueryResult>({
          data: [{
            ...usage,
            reservation_key: args.p_reservation_key,
            reserved_credits: 1,
          }],
          error: null,
        });
      }
      return Promise.reject(new Error(`unexpected rpc ${name}`));
    },
    from(table: string) {
      reads.push(table);
      if (table === "usage_entitlements") return queryResult(entitlement);
      if (table === "payment_orders") return queryResult(null);
      if (table === "batch_check_jobs") {
        return {
          insert(values: JsonObject) {
            inserted = insertedJobFrom(values);
            calls.push({ type: "insert", values });
            const insertQuery: InsertQuery = {
              select: () => insertQuery,
              maybeSingle: async () => ({ data: { id: JOB_ID }, error: null }),
            };
            return insertQuery;
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
  return {
    client,
    calls,
    reads,
    get inserted(): BatchJobInsert | null { return inserted; },
  };
}

function handlerFor(state: SubmitState) {
  return createBatchCheckSubmitHandler({
    getClient: () => state.client,
    requireUser: async () => ({ id: USER_ID }),
    unlimitedMode: false,
    getProductMode: async () => "subscriptions",
    workerSecret: "test-worker-secret",
    deploymentEnv: { URL: "https://study-wam.netlify.app" },
    deepseekApiKey: "test-deepseek-key",
    tokenPricingForModel: (model: unknown) => resolveProviderTokenPricing("deepseek", model, {}),
    fetchImpl: async (input: string | URL | Request, options?: RequestInit) => {
      state.calls.push({ type: "trigger", url: String(input), options });
      return new Response(null, { status: 202 });
    },
  });
}

test("真实 subscriptions 链路允许有额度的 Free 找错，并在 provider 前预扣统一 credits", async () => {
  const state = submitClient({ planKey: "free", quotaUsed: 5 });
  const response = await handlerFor(state)(requestWithImage());
  const body = bodyOf(response);

  assert.equal(response.statusCode, 200);
  assert.notEqual(body.reason, "feature_locked");
  assert.notEqual(body.reason, "plan_locked");
  assert.deepEqual(body, { jobId: JOB_ID, status: "queued" });
  const inserted = state.inserted;
  assert.ok(inserted);
  assert.equal(inserted.request_payload.usageSnapshot.planKey, "free");
  assert.equal(inserted.request_payload.usageSnapshot.features.batchCheck, true);
  assert.equal(inserted.request_payload.usageSnapshot.features.wrongBook, false);
  assert.equal(typeof inserted.reservation_key, "string");
  assert.ok(state.calls.some((call) => call.type === "rpc" && call.name === "reserve_provider_token_usage"));
  assert.ok(state.calls.some((call) => call.type === "trigger"));
  assert.ok(state.reads.includes("usage_entitlements"));
});

test("Free 额度耗尽时由统一 usage gate 拒绝，而不是 feature gate", async () => {
  const state = submitClient({ planKey: "free", quotaUsed: 30 });
  const response = await handlerFor(state)(requestWithImage());
  const body = bodyOf(response);

  assert.equal(response.statusCode, 429);
  assert.equal(body.reason, "quota_exhausted");
  if (typeof body.error !== "string") throw new Error("quota response omitted its error message");
  assert.match(body.error, /免费 AI 用量已用完/);
  assert.equal(state.inserted, null);
  assert.equal(state.calls.filter((call) => call.type === "trigger").length, 0);
  assert.ok(state.calls.some((call) => call.type === "rpc" && call.name === "reserve_provider_token_usage"));
  assert.notEqual(body.reason, "feature_locked");
  assert.notEqual(body.reason, "plan_locked");
});

test("Paid batch-check 继续通过同一 capability 与 usage 链路", async () => {
  const state = submitClient({ planKey: "pro", quotaUsed: 5 });
  const response = await handlerFor(state)(requestWithImage());

  assert.equal(response.statusCode, 200);
  assert.ok(state.inserted);
  assert.equal(state.inserted.request_payload.usageSnapshot.planKey, "pro");
  assert.equal(state.inserted.request_payload.usageSnapshot.features.batchCheck, true);
  assert.equal(state.inserted.request_payload.usageSnapshot.features.wrongBook, true);
});

test("Free 找错的 vision usage 仍进入既有 normalization、record 与 settlement", async () => {
  const calls: Array<{ name: string; args: JsonObject }> = [];
  const client: Pick<MockClient, "rpc"> = {
    rpc: async (name: string, args: JsonObject) => {
      calls.push({ name, args });
      if (name === "record_deepseek_provider_usage") {
        return { data: [{ ok: true, status: "provider_completed" }], error: null };
      }
      if (name === "settle_deepseek_token_usage") {
        return {
          data: [{
            ok: true,
            status: "settled",
            charged_credits: 1,
            released_credits: 0,
            quota_used: 6,
            topup_balance: 0,
            used_count: 6,
            model_usage: { default: 1 },
          }],
          error: null,
        };
      }
      throw new Error(`unexpected rpc ${name}`);
    },
  };
  const reservation = {
    reservationKey: "free-batch-check-reservation",
    reservedCredits: 1,
    status: "provider_started",
    usage: {
      planKey: "free",
      quotaLimit: 30,
      quotaUsed: 5,
      remaining: 25,
      topupBalance: 0,
      topupGranted: 0,
      usedCount: 5,
      modelUsage: {},
    },
  };
  const pricing = resolveProviderTokenPricing("deepseek", DEEPSEEK_V41_FLASH_MODEL, {});
  const result = await settleTokenUsage(
    client,
    USER_ID,
    reservation,
    {
      prompt_tokens: 500,
      completion_tokens: 100,
      prompt_tokens_details: { image_tokens: 100 },
    },
    1,
    { pricing },
  );

  assert.equal(result.status, "settled");
  assert.equal(reservation.status, "provider_completed");
  assert.equal(result.billing.imageTokens, 100);
  assert.equal(result.billing.chargedCredits, 1);
  const record = calls.find((call) => call.name === "record_deepseek_provider_usage");
  const settlement = calls.find((call) => call.name === "settle_deepseek_token_usage");
  assert.ok(record);
  assert.ok(settlement);
  assert.equal(record.args.p_image_tokens, 100);
  assert.equal(settlement.args.p_image_tokens, 100);
  assert.equal(settlement.args.p_charged_credits, 1);
});
