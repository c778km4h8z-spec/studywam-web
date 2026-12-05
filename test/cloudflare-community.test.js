import test from "node:test";
import assert from "node:assert/strict";
import { createCommunityHandler } from "../cloudflare/api/handlers/community.ts";

const userId = "11111111-1111-4111-8111-111111111111";
const feedbackId = "22222222-2222-4222-8222-222222222222";
const baseUrl = "https://studywam-candidate.example/api/community";

function request(body, headers = { Authorization: "Bearer valid-token" }) {
  return new Request(baseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function createClient({
  authResult = { data: { user: { id: userId } }, error: null },
  authThrow,
  restriction = null,
  restrictionError = null,
  feedback = [],
  feedbackError = null,
  rpcResult = { data: null, error: null },
  rpcThrow,
} = {}) {
  const calls = { rpc: [], feedbackQuery: [] };
  const client = {
    calls,
    auth: {
      getUser: async () => {
        if (authThrow) throw authThrow;
        return authResult;
      },
    },
    rpc: async (name, args) => {
      calls.rpc.push([name, args]);
      if (rpcThrow) throw rpcThrow;
      return rpcResult;
    },
  };

  client.from = (table) => {
    if (table === "account_restrictions") {
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        maybeSingle: async () => ({ data: restriction, error: restrictionError }),
      };
    }
    assert.equal(table, "user_feedback");
    return {
      select() {
        return this;
      },
      eq(column, value) {
        calls.feedbackQuery.push([column, value]);
        return this;
      },
      order() {
        return this;
      },
      limit: async () => ({ data: feedback, error: feedbackError }),
    };
  };
  return client;
}

function env() {
  return {
    ASSETS: { fetch: async () => new Response("asset") },
    SUPABASE_URL: "https://supabase.example",
    SUPABASE_SECRET_KEY: "candidate-test-secret",
  };
}

async function read(response) {
  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    cacheControl: response.headers.get("cache-control"),
    body: await response.json(),
  };
}

test("community mine preserves the authenticated read contract", async () => {
  const feedback = [
    {
      id: feedbackId,
      category: "bug",
      message: "上传后没有收到回答",
      status: "open",
      created_at: "2026-09-12T00:00:00.000Z",
    },
  ];
  const client = createClient({ feedback });
  const handler = createCommunityHandler({ getClient: () => client });

  const result = await read(await handler(request({ action: "mine" }), env()));

  assert.deepEqual(result, {
    status: 200,
    contentType: "application/json; charset=utf-8",
    cacheControl: "no-store",
    body: { items: feedback },
  });
  assert.deepEqual(client.calls.feedbackQuery, [["user_id", userId]]);
});

test("community submit preserves validation, identity ownership, and RPC contract", async () => {
  const client = createClient();
  const handler = createCommunityHandler({ getClient: () => client });
  const body = {
    action: "submit",
    id: feedbackId,
    category: "suggestion",
    message: "希望反馈列表可以显示更多状态",
    userId: "attacker-id",
  };

  const response = await read(await handler(request(body), env()));

  assert.equal(response.status, 200);
  assert.equal(response.contentType, "application/json; charset=utf-8");
  assert.equal(response.cacheControl, "no-store");
  assert.deepEqual(response.body, { ok: true });
  assert.deepEqual(client.calls.rpc, [[
    "submit_user_feedback",
    {
      p_id: feedbackId,
      p_user: userId,
      p_category: "suggestion",
      p_message: "希望反馈列表可以显示更多状态",
    },
  ]]);

  const invalid = await read(await handler(
    request({ action: "submit", id: feedbackId, category: "bug", message: "短" }),
    env(),
  ));
  assert.equal(invalid.status, 400);
  assert.deepEqual(invalid.body, {
    error: "请选择反馈类型，并至少填写 5 字的具体说明",
    reason: "invalid_feedback",
  });
  assert.equal(client.calls.rpc.length, 1);
});

test("missing and invalid sessions keep distinct 401 contracts", async () => {
  const missing = createCommunityHandler({
    getClient: () => createClient(),
  });
  const missingResult = await read(await missing(
    request({ action: "mine" }, {}),
    env(),
  ));
  assert.equal(missingResult.status, 401);
  assert.deepEqual(missingResult.body, {
    error: "请先登录账号",
    reason: "auth_required",
  });

  const invalid = createCommunityHandler({
    getClient: () => createClient({
      authResult: {
        data: { user: null },
        error: { code: "invalid_jwt", message: "invalid" },
      },
    }),
  });
  const invalidResult = await read(await invalid(
    request({ action: "mine" }),
    env(),
  ));
  assert.equal(invalidResult.status, 401);
  assert.deepEqual(invalidResult.body, {
    error: "登录状态已经失效，请重新登录",
    reason: "invalid_session",
  });
});

test("temporary auth service failure remains 503 instead of becoming invalid session", async () => {
  const handler = createCommunityHandler({
    getClient: () => createClient({
      authThrow: Object.assign(new Error("network"), {
        name: "AuthRetryableFetchError",
      }),
    }),
  });

  const result = await read(await handler(request({ action: "mine" }), env()));

  assert.equal(result.status, 503);
  assert.deepEqual(result.body, {
    error: "账号服务暂时不可用，请稍后重试",
    reason: "auth_service_unavailable",
  });
});

test("Supabase errors preserve the feature storage contract and rate-limit semantics", async () => {
  const unavailable = createCommunityHandler({
    getClient: () => createClient({
      feedbackError: { message: "permission denied" },
    }),
  });
  const unavailableResult = await read(await unavailable(
    request({ action: "mine" }),
    env(),
  ));
  assert.equal(unavailableResult.status, 503);
  assert.deepEqual(unavailableResult.body, {
    error: "服务暂不可用，请稍后重试；首次上线需完成数据库升级",
    reason: "feature_storage_unavailable",
  });

  const limited = createCommunityHandler({
    getClient: () => createClient({
      rpcResult: {
        data: null,
        error: { message: "feedback_limit:3661" },
      },
    }),
  });
  const limitedResult = await read(await limited(
    request({
      action: "submit",
      id: feedbackId,
      category: "bug",
      message: "反馈具体说明",
    }),
    env(),
  ));
  assert.equal(limitedResult.status, 429);
  assert.deepEqual(limitedResult.body, {
    error: "反馈数量已达到上限，请等待 1 小时 2 分 后再试",
    reason: "feedback_limit",
  });
});

test("unexpected handler errors do not expose a stack or internal message", async () => {
  const handler = createCommunityHandler({
    getClient: () => {
      throw new Error("secret internal detail");
    },
  });

  const result = await read(await handler(request({ action: "mine" }), env()));

  assert.equal(result.status, 500);
  assert.deepEqual(result.body, {
    error: "服务暂不可用，请稍后重试",
    reason: "internal_error",
  });
  assert.doesNotMatch(JSON.stringify(result.body), /secret internal detail|stack/i);
});
