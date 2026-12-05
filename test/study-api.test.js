import { readAppFile, readAppHostSources } from "./helpers/appSources.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  CHECK_USAGE_DEADLINE_MS,
  StudyApiError,
  UsageRequestError,
  USAGE_REQUEST_TIMEOUT_REASON,
  checkUsage,
  getLatestBatchCheckStatus,
  getBatchCheckStatus,
  submitBatchCheck,
  aiErrorMessage,
  isRetryableAiError,
} from "../src/ai/studyApi.ts";

function response(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

test("check-usage 永不 settle 时在总 deadline 后结束并返回可恢复错误", async () => {
  const startedAt = Date.now();
  await assert.rejects(
    () => checkUsage("access-token", {
      peek: true,
      timeoutMs: 20,
      fetchImpl: async () => new Promise(() => {}),
    }),
    (error) => error instanceof UsageRequestError
      && error.reason === USAGE_REQUEST_TIMEOUT_REASON
      && error.message === "权益同步超时，请稍后重试"
  );
  assert.ok(Date.now() - startedAt < 500);
  assert.equal(CHECK_USAGE_DEADLINE_MS, 12_000);

  const [app, entitlementProvider] = await Promise.all([
    readAppFile(),
    readFile(new URL("../src/account/EntitlementProvider.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(entitlementProvider, /signal: run\.controller\.signal/);
  assert.match(entitlementProvider, /USAGE_REQUEST_TIMEOUT_REASON/);
  assert.match(app, /onRetry=\{retryEntitlement\}/);
});

test("权益启动请求在 cleanup/token 变化后 abort，旧请求不能写回新 state", async () => {
  const provider = await readFile(
    new URL("../src/account/EntitlementProvider.tsx", import.meta.url),
    "utf8",
  );
  assert.match(provider, /const accountVersionRef = useRef<number>\(0\)/);
  assert.match(provider, /controller: new AbortController\(\)/);
  assert.match(provider, /createRun\(usageRunRef, accessToken, accountVersionRef\.current\)/);
  assert.match(provider, /if \(!isCurrent\(run\)\) return;/);
  assert.match(provider, /run\.controller\.abort\(\)/);
  assert.match(provider, /cancelRun\(usageRunRef\)/);
});

test("401 后 refresh 永不 settle 时仍受 check-usage 总 deadline 限制", async () => {
  let requestCount = 0;
  await assert.rejects(
    () => checkUsage("expired-token", {
      peek: true,
      timeoutMs: 20,
      getSession: () => new Promise(() => {}),
      fetchImpl: async () => {
        requestCount += 1;
        return response(401);
      },
    }),
    (error) => error instanceof UsageRequestError
      && error.reason === USAGE_REQUEST_TIMEOUT_REASON
  );
  assert.equal(requestCount, 1);
});

test("401 refresh 后用新 token 重试 200", async () => {
  const requests = [];
  let callCount = 0;
  const result = await checkUsage("expired-token", {
    peek: true,
    timeoutMs: 500,
    getSession: async () => ({ access_token: "fresh-token" }),
    fetchImpl: async (_input, init) => {
      requests.push(init.headers.Authorization);
      callCount += 1;
      return callCount === 1 ? response(401) : response(200, { ok: true });
    },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(requests, ["Bearer expired-token", "Bearer fresh-token"]);
});

test("check-usage 的 403 不 refresh", async () => {
  let refreshCount = 0;
  await assert.rejects(
    () => checkUsage("access-token", {
      getSession: async () => {
        refreshCount += 1;
        return { access_token: "unused-token" };
      },
      fetchImpl: async () => response(403, { error: "功能未开放", reason: "model_locked" }),
    }),
    (error) => error instanceof UsageRequestError
      && error.status === 403
      && error.reason === "model_locked"
  );
  assert.equal(refreshCount, 0);
});

test("check-usage 的 503 不 refresh", async () => {
  let refreshCount = 0;
  await assert.rejects(
    () => checkUsage("access-token", {
      getSession: async () => {
        refreshCount += 1;
        return { access_token: "unused-token" };
      },
      fetchImpl: async () => response(503, { error: "服务暂不可用", reason: "auth_service_unavailable" }),
    }),
    (error) => error instanceof UsageRequestError
      && error.status === 503
      && error.reason === "auth_service_unavailable"
  );
  assert.equal(refreshCount, 0);
});

test("前端批量检查 API 只提交任务，不等待模型结果", async () => {
  const requests = [];
  const result = await submitBatchCheck(
    [{ role: "user", content: "请找出做错的题" }],
    "math",
    "access-token",
    {
      fetchImpl: async (input, init) => {
        requests.push({ input, init });
        return response(200, {
          jobId: "11111111-1111-4111-8111-111111111111",
          status: "queued",
        });
      },
    }
  );

  assert.deepEqual(result, {
    jobId: "11111111-1111-4111-8111-111111111111",
    status: "queued",
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].input, "/api/batch-check-submit");
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.headers.Authorization, "Bearer access-token");
  assert.deepEqual(JSON.parse(requests[0].init.body), {
    subject: "math",
    mode: "batch_check",
    messages: [{ role: "user", content: "请找出做错的题" }],
  });
});

test("前端批量检查状态 API 使用任务 ID 查询并返回完成结果", async () => {
  const requests = [];
  const result = await getBatchCheckStatus(
    "22222222-2222-4222-8222-222222222222",
    "access-token",
    {
      fetchImpl: async (input, init) => {
        requests.push({ input, init });
        return response(200, {
          jobId: "22222222-2222-4222-8222-222222222222",
          status: "succeeded",
          result: { batchCheck: { complete: true, issues: [], allClear: true } },
          error: null,
        });
      },
    }
  );

  assert.equal(
    requests[0].input,
    "/api/batch-check-status?jobId=22222222-2222-4222-8222-222222222222"
  );
  assert.equal(requests[0].init.method, "GET");
  assert.equal(result.status, "succeeded");
  assert.equal(result.result.batchCheck.allClear, true);
});

test("前端可以在没有本地 jobId 时查询最近活动任务", async () => {
  const requests = [];
  const result = await getLatestBatchCheckStatus("access-token", {
    fetchImpl: async (input, init) => {
      requests.push({ input, init });
      return response(200, {
        jobId: "33333333-3333-4333-8333-333333333333",
        status: "running",
        subject: "physics",
        result: null,
        error: null,
      });
    },
  });

  assert.equal(requests[0].input, "/api/batch-check-status");
  assert.equal(requests[0].init.method, "GET");
  assert.equal(result.status, "running");
  assert.equal(result.subject, "physics");
});

test("批量检查 API 保留服务端错误 reason", async () => {
  await assert.rejects(
    () => submitBatchCheck([], "math", "access-token", {
      fetchImpl: async () => response(429, {
        error: "余额不足，请补充额度后重试",
        reason: "quota_exhausted",
      }),
    }),
    (error) => error instanceof StudyApiError
      && error.status === 429
      && error.reason === "quota_exhausted"
  );
});

test("批量检查内部状态错误统一转换成用户可读文案", () => {
  assert.equal(aiErrorMessage({ reason: "batch_check_not_found", message: "raw" }), "这次检查记录已经不存在，请重新检查一次");
  assert.equal(aiErrorMessage({ reason: "batch_check_status_invalid", message: "raw" }), "批量检查状态暂时无法读取，请稍后重试");
  assert.equal(aiErrorMessage({ reason: "worker_secret_missing", message: "raw" }), "批量检查服务暂时无法启动，请稍后重试");
  assert.equal(aiErrorMessage({ reason: "invalid_job_payload", message: "raw" }), "批量检查任务内容不正确，请重新发送");
});

test("认证服务暂时不可用时显示服务故障，而不是登录过期，并允许重试", () => {
  const error = { reason: "auth_service_unavailable", message: "账号服务暂时不可用，请稍后重试" };
  assert.equal(aiErrorMessage(error), "账号服务暂时不可用，请稍后重试");
  assert.equal(isRetryableAiError(error), true);
});
