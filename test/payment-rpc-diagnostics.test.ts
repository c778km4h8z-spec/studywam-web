import test from "node:test";
import assert from "node:assert/strict";
import { createSupabasePaymentRepository } from "../cloudflare/compat/_lib/payment-repository.js";

test("未知的数据库错误：记录函数名与 Postgres 的报错，前端拿到的仍是 payment_rpc_failed", async () => {
  const logged: string[] = [];
  const original = console.error;
  console.error = (line: unknown) => { logged.push(String(line)); };
  try {
    const client = { rpc: async () => ({ data: null, error: { code: "42725", message: "function public.create_payment_order(...) is not unique", hint: "Could not choose a best candidate function." } }) };
    const repository = createSupabasePaymentRepository(client as never);
    const error = await repository.createPaymentOrder({ operationId: "op", requestDigest: "d", orderId: "o", userId: "u", amountCents: 4990, currency: "CNY", planKey: "max", paymentKind: "new", topupKey: null, expiresAt: "2099-01-01T00:00:00Z" }).catch((caught: unknown) => caught) as { reason: string; statusCode: number };
    assert.equal(error.reason, "payment_rpc_failed");
    assert.equal(error.statusCode, 500);
    const entry = JSON.parse(logged.at(-1)!);
    assert.equal(entry.rpc, "create_payment_order");
    assert.equal(entry.code, "42725");
    assert.match(entry.dbMessage, /not unique/);
    assert.equal(JSON.stringify(entry).includes("4990"), false, "No request values in the log");
  } finally { console.error = original; }
});

test("已知原因照旧映射、不额外记录", async () => {
  const logged: string[] = [];
  const original = console.error;
  console.error = (line: unknown) => { logged.push(String(line)); };
  try {
    const client = { rpc: async () => ({ data: null, error: { message: "pending_order_exists" } }) };
    const error = await createSupabasePaymentRepository(client as never).createPaymentOrder({} as never).catch((caught: unknown) => caught) as { reason: string };
    assert.equal(error.reason, "pending_order_exists");
    assert.equal(logged.length, 0);
  } finally { console.error = original; }
});

test("撞上「每人一笔进行中订单」索引按已有订单处理，页面显示那笔订单而不是内部错误", async () => {
  const client = { rpc: async () => ({ data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "payment_orders_one_active_subscription_per_user"' } }) };
  const error = await createSupabasePaymentRepository(client as never).createPaymentOrder({} as never).catch((caught: unknown) => caught) as { reason: string; statusCode: number };
  assert.equal(error.reason, "pending_order_exists");
  assert.equal(error.statusCode, 409);
});

test("加油包和同组订单的唯一索引冲突同样按已有订单处理", async () => {
  for (const name of ["payment_orders_one_active_topup_per_user", "payment_orders_one_open_per_group"]) {
    const client = { rpc: async () => ({ data: null, error: { code: "23505", message: `duplicate key value violates unique constraint "${name}"` } }) };
    const error = await createSupabasePaymentRepository(client as never).createPaymentOrder({} as never).catch((caught: unknown) => caught) as { reason: string };
    assert.equal(error.reason, "pending_order_exists", name);
  }
});
