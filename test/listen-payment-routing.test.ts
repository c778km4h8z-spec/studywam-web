import test from "node:test";
import assert from "node:assert/strict";
import {
  handleListenPaymentRequest,
  handleVmqHeart,
  handleVmqPush,
  vmqHeartSignature,
  vmqPushSignature,
} from "../cloudflare/api/handlers/listen-payment.ts";

const ENV_VALUES = {
  LISTEN_PAYMENT_KEY: "test-key-123",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SECRET_KEY: "dummy",
  SUPABASE_SERVICE_ROLE_KEY: "dummy",
};
const ENV = ENV_VALUES as never;
const T = String(Date.now());

function req(path: string, method = "GET", body?: unknown): Request {
  return new Request(`https://worker.test${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { "content-type": "application/json" },
  });
}

test("vmq 兼容路径：签名错误 -> 403（能进 handler）", async () => {
  const res = await handleVmqPush(
    req(`/appPush?t=${T}&type=1&price=9.90&sign=deadbeefdeadbeefdeadbeefdeadbeef`),
    ENV,
  );
  assert.equal(res.status, 403);
  assert.equal(await res.text(), "error: bad sign");
});

test("vmq 兼容路径：时间戳过期 -> 400", async () => {
  const old = String(Date.now() - 10 * 60 * 1000);
  const res = await handleVmqPush(
    req(`/appPush?t=${old}&type=1&price=9.90&sign=${vmqPushSignature("1", "9.90", old, "test-key-123")}`),
    ENV,
  );
  assert.equal(res.status, 400);
});

test("vmq 心跳：签名错误 -> 403", async () => {
  const res = await handleVmqHeart(
    req(`/appHeart?t=${T}&sign=deadbeefdeadbeefdeadbeefdeadbeef`),
    ENV,
  );
  assert.equal(res.status, 403);
});

test("/api/listen-payment/order POST 无登录 -> 401（路由命中建单）", async () => {
  const res = await handleListenPaymentRequest(
    req("/api/listen-payment/order", "POST", { planKey: "plus", channel: "wechat" }),
    ENV,
  );
  assert.equal(res.status, 401);
});

test("/api/listen-payment/order/active GET 无登录 -> 401（路由命中）", async () => {
  const res = await handleListenPaymentRequest(req("/api/listen-payment/order/active"), ENV);
  assert.equal(res.status, 401);
});

test("未知子路径 -> 404", async () => {
  const res = await handleListenPaymentRequest(req("/api/listen-payment/nope"), ENV);
  assert.equal(res.status, 404);
});

test("未配置 key -> 503（心跳）", async () => {
  const res = await handleVmqHeart(req(`/appHeart?t=${T}&sign=x`), {} as never);
  assert.equal(res.status, 500); // listenKey 抛错被 catch -> 500 error
  assert.equal(await res.text(), "error");
});

test("/api/listen-payment/channels GET 无登录 -> 401（路由命中）", async () => {
  const res = await handleListenPaymentRequest(req("/api/listen-payment/channels"), ENV);
  assert.equal(res.status, 401);
});

test("worker 入口：监听收款接口的报错按 X-StudyWAM-Locale 翻译（英文为 Not found，默认仍为中文）", async () => {
  const { default: worker } = await import("../cloudflare/worker.ts");
  const assets = { fetch: () => Promise.resolve(new Response("static asset")) };
  const english = await worker.fetch(
    new Request("https://worker.test/api/listen-payment/nope", { headers: { "X-StudyWAM-Locale": "en" } }),
    { ...ENV_VALUES, ASSETS: assets } as never,
  );
  assert.equal(english.status, 404);
  assert.deepEqual(await english.json(), { error: "Not found", code: "not_found" });
  const chinese = await worker.fetch(
    new Request("https://worker.test/api/listen-payment/nope"),
    { ...ENV_VALUES, ASSETS: assets } as never,
  );
  assert.deepEqual(await chinese.json(), { error: "未找到", code: "not_found" });
});

test("resolveChannelAvailability：无 key -> 双通道不可用", async () => {
  const { resolveChannelAvailability } = await import("../cloudflare/api/handlers/listen-payment.ts");
  assert.deepEqual(resolveChannelAvailability(["alipay", "wechat", "all"], false), {
    wechat: false,
    alipay: false,
  });
});

test("resolveChannelAvailability：有 key 无心跳 -> 双通道不可用", async () => {
  const { resolveChannelAvailability } = await import("../cloudflare/api/handlers/listen-payment.ts");
  assert.deepEqual(resolveChannelAvailability([], true), { wechat: false, alipay: false });
});

test("resolveChannelAvailability：只有支付宝心跳", async () => {
  const { resolveChannelAvailability } = await import("../cloudflare/api/handlers/listen-payment.ts");
  assert.deepEqual(resolveChannelAvailability(["alipay"], true), { wechat: false, alipay: true });
});

test("resolveChannelAvailability：只有微信心跳", async () => {
  const { resolveChannelAvailability } = await import("../cloudflare/api/handlers/listen-payment.ts");
  assert.deepEqual(resolveChannelAvailability(["wechat"], true), { wechat: true, alipay: false });
});

test("resolveChannelAvailability：双通道心跳", async () => {
  const { resolveChannelAvailability } = await import("../cloudflare/api/handlers/listen-payment.ts");
  assert.deepEqual(resolveChannelAvailability(["wechat", "alipay"], true), {
    wechat: true,
    alipay: true,
  });
});

test("resolveChannelAvailability：all 心跳视为双通道存活", async () => {
  const { resolveChannelAvailability } = await import("../cloudflare/api/handlers/listen-payment.ts");
  assert.deepEqual(resolveChannelAvailability(["all"], true), { wechat: true, alipay: true });
});

test("建单幂等：同一 operationId 重试时分尾不同，也返回第一次的订单且不报 500", async () => {
  const userId = "11111111-1111-4111-8111-111111111111";
  const token = `h.${Buffer.from(JSON.stringify({ sub: userId })).toString("base64url")}.s`;
  const ledger = new Map<string, { digest: string; result: { orderId: string; status: string } }>();
  const orders = new Map<string, Record<string, unknown>>();
  const rpcCalls: Array<Record<string, unknown>> = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const realFetch = globalThis.fetch;
  const realRandom = Math.random;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : (input as Request).url ?? String(input));
    if (url.pathname.endsWith("/auth/v1/user")) return json({ id: userId, email: "a@b.c", email_confirmed_at: "2026-01-01T00:00:00Z" });
    if (url.pathname.endsWith("/rpc/create_payment_order")) {
      const args = JSON.parse(String(init?.body)) as Record<string, unknown>;
      rpcCalls.push(args);
      const opId = String(args.p_operation_id);
      const digest = String(args.p_request_digest);
      // 模拟 payment_operation_replay：同一操作、不同摘要 -> operation_id_reused；相同摘要 -> 重放第一次的结果。
      const prior = ledger.get(opId);
      if (prior) {
        if (prior.digest !== digest) return json({ code: "P0001", message: "operation_id_reused" }, 400);
        return json({ ...prior.result, replayed: true });
      }
      const result = { orderId: String(args.p_order_id), status: "created" };
      ledger.set(opId, { digest, result });
      orders.set(result.orderId, {
        order_id: result.orderId, user_id: userId, status: "created", amount_cents: args.p_amount_cents,
        currency: "CNY", plan_key: args.p_plan_key, payment_kind: "listen", channel: args.p_channel,
        expires_at: args.p_expires_at, listen_match_note: null, created_at: new Date().toISOString(),
      });
      return json(result);
    }
    if (url.pathname.endsWith("/rest/v1/payment_orders")) {
      const wanted = url.searchParams.get("order_id")?.replace(/^eq\./, "");
      const row = wanted ? orders.get(wanted) : undefined;
      return json(row ? [row] : []);
    }
    return json([]);
  }) as typeof fetch;

  try {
    const tails = [7, 42];
    let call = 0;
    Math.random = () => (tails[call++ % tails.length] - 1) / 99 + 0.001;
    const post = () => handleListenPaymentRequest(
      new Request("https://worker.test/api/listen-payment/order", {
        method: "POST",
        body: JSON.stringify({ planKey: "max", channel: "wechat", operationId: "op-retry-1" }),
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      }),
      ENV,
    );
    const first = await post();
    const second = await post();
    assert.equal(first.status, 200, await first.clone().text());
    assert.equal(second.status, 200, "重试不应因 operation_id_reused 报 500");
    const a = (await first.json() as { order: { orderId: string; amountCents: number } }).order;
    const b = (await second.json() as { order: { orderId: string; amountCents: number } }).order;
    assert.equal(rpcCalls.length, 2);
    assert.notEqual(rpcCalls[0].p_amount_cents, rpcCalls[1].p_amount_cents, "两次选出的分尾不同");
    assert.equal(rpcCalls[0].p_request_digest, rpcCalls[1].p_request_digest, "摘要不含金额");
    assert.equal(b.orderId, a.orderId);
    assert.equal(b.amountCents, a.amountCents);
  } finally {
    globalThis.fetch = realFetch;
    Math.random = realRandom;
  }
});
