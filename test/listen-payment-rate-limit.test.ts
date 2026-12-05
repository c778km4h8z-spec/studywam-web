import test from "node:test";
import assert from "node:assert/strict";
import { admitListenOrder } from "../cloudflare/api/listen-order-rate-limit.ts";
import { handleListenPaymentRequest } from "../cloudflare/api/handlers/listen-payment.ts";

test("用户八次、IP 二十次十分钟滑窗，窗口结束恢复；无 IP 共用桶", () => {
  const now = Date.now();
  for (let i = 0; i < 8; i++) assert.equal(admitListenOrder("limit-user", `ip-${i}`, now), "ok");
  assert.equal(admitListenOrder("limit-user", "new-ip", now), "limit");
  assert.equal(admitListenOrder("limit-user", "new-ip", now + 600_001), "ok");
  for (let i = 0; i < 20; i++) assert.equal(admitListenOrder(`ip-user-${i}`, "shared-ip", now), "ok");
  assert.equal(admitListenOrder("ip-user-over", "shared-ip", now), "limit");
  assert.equal(admitListenOrder("ip-user-over", "shared-ip", now + 600_001), "ok");
  for (let i = 0; i < 20; i++) assert.equal(admitListenOrder(`unknown-user-${i}`, null, now), "ok");
  assert.equal(admitListenOrder("unknown-over", null, now), "limit");
});

test("鉴权后建单限流 429，拒绝时不调用建单 RPC", async () => {
  const userId = "99999999-9999-4999-8999-999999999999";
  const token = `h.${Buffer.from(JSON.stringify({ sub: userId })).toString("base64url")}.s`;
  const env = {
    LISTEN_PAYMENT_KEY: "test-key", SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SECRET_KEY: "dummy", SUPABASE_SERVICE_ROLE_KEY: "dummy",
  } as never;
  let rpcCount = 0;
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : (input as Request).url);
    if (url.pathname.endsWith("/auth/v1/user")) return new Response(JSON.stringify({ id: userId, email: "a@b.c", email_confirmed_at: "2026-01-01T00:00:00Z" }), { headers: { "content-type": "application/json" } });
    if (url.pathname.endsWith("/rpc/create_payment_order")) rpcCount++;
    return new Response(JSON.stringify([]), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    for (let i = 0; i < 8; i++) assert.equal(admitListenOrder(userId, "1.2.3.4"), "ok");
    const response = await handleListenPaymentRequest(new Request("https://worker.test/api/listen-payment/order", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "CF-Connecting-IP": "1.2.3.4", "content-type": "application/json" },
      body: JSON.stringify({ planKey: "max", channel: "wechat" }),
    }), env);
    assert.equal(response.status, 429);
    assert.equal((await response.json() as { code: string }).code, "listen_order_rate_limited");
    assert.equal(rpcCount, 0);
  } finally { globalThis.fetch = oldFetch; }
});

test("IP 超过二十次后建单接口 429，拒绝时不调用建单 RPC", async () => {
  const userId = "88888888-8888-4888-8888-888888888888";
  const token = `h.${Buffer.from(JSON.stringify({ sub: userId })).toString("base64url")}.s`;
  const ip = "203.0.113.80";
  for (let i = 0; i < 20; i++) assert.equal(admitListenOrder(`ip-api-${i}`, ip), "ok");
  let rpcCount = 0;
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = new URL(typeof input === "string" ? input : (input as Request).url);
    if (url.pathname.endsWith("/auth/v1/user")) return new Response(JSON.stringify({ id: userId, email: "a@b.c", email_confirmed_at: "2026-01-01T00:00:00Z" }), { headers: { "content-type": "application/json" } });
    if (url.pathname.endsWith("/rpc/create_payment_order")) rpcCount++;
    return new Response(JSON.stringify([]), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const response = await handleListenPaymentRequest(new Request("https://worker.test/api/listen-payment/order", {
      method: "POST", headers: { authorization: `Bearer ${token}`, "CF-Connecting-IP": ip,
        "content-type": "application/json" },
      body: JSON.stringify({ planKey: "max", channel: "wechat" }),
    }), { LISTEN_PAYMENT_KEY: "test-key", SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "dummy" } as never);
    assert.equal(response.status, 429);
    assert.equal(rpcCount, 0);
  } finally { globalThis.fetch = oldFetch; }
});
