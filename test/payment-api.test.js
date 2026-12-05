import test from "node:test";
import assert from "node:assert/strict";
import { paymentRequest } from "../src/payment/api.ts";

function fakeResponse(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

test("付款请求收到 401 时刷新一次会话并用新 token 重试", async () => {
  const requests = [];
  let retryNoticeCount = 0;
  let refreshOptions = null;

  const data = await paymentRequest(
    "getMyOrders",
    { page: 1 },
    {
      accessToken: "expired-token",
      getSession: async (options) => {
        refreshOptions = options;
        return { access_token: "fresh-token" };
      },
      onAuthRetry: () => {
        retryNoticeCount += 1;
      },
      fetchImpl: async (_input, options) => {
        requests.push(options);
        return fakeResponse(requests.length === 1 ? 401 : 200, { orders: [] });
      },
    }
  );

  assert.deepEqual(data, { orders: [] });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].headers.Authorization, "Bearer expired-token");
  assert.equal(requests[1].headers.Authorization, "Bearer fresh-token");
  assert.deepEqual(refreshOptions, { force: true });
  assert.equal(retryNoticeCount, 1);
});

test("付款接口的 403 不会触发会话刷新", async () => {
  let refreshed = false;
  await assert.rejects(
    paymentRequest("getAdminStatus", {}, {
      accessToken: "valid-token",
      getSession: async () => {
        refreshed = true;
        return { access_token: "another-token" };
      },
      fetchImpl: async () => fakeResponse(403, { error: "无权访问", reason: "admin_required" }),
    }),
    (error) => {
      assert.equal(error.status, 403);
      assert.equal(error.reason, "admin_required");
      return true;
    }
  );
  assert.equal(refreshed, false);
});
