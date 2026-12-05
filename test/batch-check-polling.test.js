import test from "node:test";
import assert from "node:assert/strict";
import {
  nextBatchCheckNetworkRetryDelayMs,
  nextBatchCheckPollDelayMs,
  pollBatchCheckJob,
} from "../src/ai/batchCheckPolling.ts";

test("批量检查轮询从快速轮询逐步退到 3、8、10 秒", () => {
  assert.deepEqual(
    [1, 2, 3, 5, 6, 9].map(nextBatchCheckPollDelayMs),
    [1_500, 1_500, 3_000, 3_000, 8_000, 10_000]
  );
});

test("状态网络错误使用带抖动的指数退避，并封顶 10 秒", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 8].map((count) => nextBatchCheckNetworkRetryDelayMs(count, () => 0)),
    [1_500, 3_000, 6_000, 10_000, 10_000]
  );
  assert.equal(nextBatchCheckNetworkRetryDelayMs(1, () => 1), 1_750);
  assert.equal(nextBatchCheckNetworkRetryDelayMs(4, () => 1), 10_000);
});

test("轮询同一时间只等待一个状态请求，并在终态返回", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let calls = 0;
  const result = await pollBatchCheckJob({
    deadlineAt: Date.now() + 1_000,
    getStatus: async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      calls += 1;
      await Promise.resolve();
      inFlight -= 1;
      return { status: calls === 1 ? "succeeded" : "running" };
    },
  });

  assert.equal(result.status?.status, "succeeded");
  assert.equal(calls, 1);
  assert.equal(maxInFlight, 1);
});

test("临时会话刷新失败会退避后继续轮询，恢复后清除重连提示", async () => {
  let calls = 0;
  let recovered = 0;
  const deadlineAt = Date.now() + 4_000;
  const result = await pollBatchCheckJob({
    deadlineAt,
    getStatus: async () => {
      calls += 1;
      if (calls === 1) {
        const error = new Error("temporary auth refresh failure");
        error.reason = "auth_session_expired";
        error.status = 401;
        error.retryable = true;
        throw error;
      }
      return { status: "succeeded" };
    },
    onRecovered: () => {
      recovered += 1;
    },
  });

  assert.equal(result.status?.status, "succeeded");
  assert.equal(calls, 2);
  assert.equal(recovered, 1);
});

test("永久会话失效不会被轮询器吞掉", async () => {
  const error = new Error("expired");
  error.reason = "auth_session_expired";
  error.status = 401;
  error.retryable = false;

  await assert.rejects(
    () => pollBatchCheckJob({
      deadlineAt: Date.now() + 1_000,
      getStatus: async () => { throw error; },
    }),
    (caught) => caught === error
  );
});
