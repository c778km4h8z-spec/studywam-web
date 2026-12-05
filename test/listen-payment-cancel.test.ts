import test from "node:test";
import assert from "node:assert/strict";
import { handleListenPaymentRequest } from "../cloudflare/api/handlers/listen-payment.ts";

const userId = "11111111-1111-4111-8111-111111111111";
const token = `h.${Buffer.from(JSON.stringify({ sub: userId })).toString("base64url")}.s`;
const env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SECRET_KEY: "dummy",
  SUPABASE_SERVICE_ROLE_KEY: "dummy",
} as never;

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

test("取消监听单：状态冲突返回 409，其他数据库错误仍返回 500", async () => {
  for (const message of ["invalid_order_state", "order_expired", "database failed"]) {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      const url = new URL(typeof input === "string" ? input : (input as Request).url);
      if (url.pathname.endsWith("/auth/v1/user")) {
        return json({ id: userId, email: "test@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" });
      }
      if (url.pathname.endsWith("/rest/v1/account_restrictions")) return json([]);
      if (url.pathname.endsWith("/rest/v1/payment_orders")) {
        return json([{ order_id: "A", user_id: userId, payment_kind: "listen", status: "created" }]);
      }
      if (url.pathname.endsWith("/rpc/cancel_payment_order")) {
        return json({ code: "P0001", message }, 400);
      }
      throw new Error(`unexpected ${url.pathname}`);
    }) as typeof fetch;
    try {
      const response = await handleListenPaymentRequest(new Request(
        "https://worker.test/api/listen-payment/order/A/cancel",
        { method: "POST", headers: { authorization: `Bearer ${token}` } },
      ), env);
      assert.equal(response.status, message === "database failed" ? 500 : 409);
      const body = await response.json() as { code: string; error: string };
      assert.equal(body.code, message === "database failed" ? "internal_error" : message);
      assert.ok(body.error);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});
