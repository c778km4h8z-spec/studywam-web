import test from "node:test";
import assert from "node:assert/strict";
import {
  createAppSettingsRequestHandler,
  createManualPaymentRequestHandler,
} from "../cloudflare/api/handlers/billing-admin.ts";
import { createFullCommunityRequestHandler } from "../cloudflare/api/handlers/community.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";

const baseEnv: CloudflareEnv = {
  ASSETS: { fetch: async () => new Response("asset") },
};

function post(path: string, body: unknown, token = "admin-token") {
  return new Request(`https://candidate.example/api/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function json(response: Response) {
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

function denied(message = "这个账号没有管理员权限") {
  return Object.assign(new Error(message), { statusCode: 403, reason: "admin_required" });
}

test("Cloudflare app settings preserves server-side admin authorization", async () => {
  let mode = "subscriptions";
  const allowed = createAppSettingsRequestHandler({
    getClient: () => ({}),
    requireAdmin: async () => ({ id: "admin-1" }),
    getMode: async () => mode,
    setMode: async (_client: unknown, next: string) => { mode = next; return mode; },
  });
  const changed = await json(await allowed(
    post("app-settings", { action: "setProductMode", mode: "all_free" }),
    baseEnv,
  ));
  assert.equal(changed.status, 200);
  assert.equal(changed.body.mode, "all_free");

  const blocked = createAppSettingsRequestHandler({
    getClient: () => ({}),
    requireAdmin: async () => { throw denied(); },
  });
  const result = await json(await blocked(
    post("app-settings", { action: "getAdminState" }, "user-token"),
    baseEnv,
  ));
  assert.deepEqual(result, {
    status: 403,
    body: { error: "这个账号没有管理员权限", reason: "admin_required" },
  });
});

test("Cloudflare legacy adapters preserve 401 for missing sessions", async () => {
  const appSettings = createAppSettingsRequestHandler({ getClient: () => ({}) });
  const payment = createManualPaymentRequestHandler({
    getClient: () => ({}),
    getRepository: () => ({}),
    getClaimSecret: () => "test-claim-secret-that-is-long-enough",
  });

  const appResult = await json(await appSettings(
    post("app-settings", { action: "getAdminState" }, ""),
    baseEnv,
  ));
  const paymentResult = await json(await payment(
    post("manual-payment", { action: "getMyOrders" }, ""),
    baseEnv,
  ));

  assert.equal(appResult.status, 401);
  assert.equal(appResult.body.reason, "auth_required");
  assert.equal(paymentResult.status, 401);
  assert.equal(paymentResult.body.reason, "auth_required");
});

test("Cloudflare payment admin guard keeps non-admin users out", async () => {
  const handler = createManualPaymentRequestHandler({
    getClient: () => ({}),
    getRepository: () => ({}),
    requireAdmin: async () => { throw denied("这个账号没有付款审核权限"); },
    getClaimSecret: () => "test-claim-secret-that-is-long-enough",
    getProductMode: async () => "subscriptions",
  });
  const result = await json(await handler(
    post("manual-payment", { action: "getAdminStatus" }, "user-token"),
    baseEnv,
  ));
  assert.deepEqual(result, {
    status: 403,
    body: { error: "这个账号没有付款审核权限", reason: "admin_required" },
  });
});

test("Cloudflare payment admin status retains the legacy response", async () => {
  const handler = createManualPaymentRequestHandler({
    getClient: () => ({}),
    getRepository: () => ({}),
    requireAdmin: async () => ({ id: "admin-1" }),
    getClaimSecret: () => "test-claim-secret-that-is-long-enough",
    getProductMode: async () => "subscriptions",
  });
  const result = await json(await handler(
    post("manual-payment", { action: "getAdminStatus" }),
    baseEnv,
  ));
  assert.deepEqual(result, { status: 200, body: { ok: true, isAdmin: true } });
});

test("Cloudflare community mutations require an authenticated database admin", async () => {
  const handler = createFullCommunityRequestHandler({
    getClient: () => ({}),
    requireAdmin: async () => { throw denied(); },
  });
  const result = await json(await handler(
    post("community", { action: "inbox" }, "user-token"),
    baseEnv,
  ));
  assert.deepEqual(result, {
    status: 403,
    body: { error: "这个账号没有管理员权限", reason: "admin_required" },
  });
});

test("payment claim secret fails with 503 and never falls back to Supabase keys", async (t) => {
  const logs: string[] = [];
  t.mock.method(console, "error", (line: unknown) => { logs.push(String(line)); });
  const supabaseKey = "supabase-service-role-test-key";
  const handler = createManualPaymentRequestHandler({
    getClient: () => ({}),
    requireAdmin: async () => ({ id: "admin-1" }),
    getProductMode: async () => "subscriptions",
  });
  const result = await json(await handler(
    post("manual-payment", { action: "getAdminStatus" }),
    { ...baseEnv, SUPABASE_SECRET_KEY: supabaseKey, SUPABASE_SERVICE_ROLE_KEY: supabaseKey },
  ));
  assert.equal(result.status, 503);
  assert.equal(result.body.reason, "payment_token_secret_missing");
  assert.equal(logs.length, 1);
  assert.match(logs[0], /payment_token_secret_missing/);
  assert.equal(logs[0].includes(supabaseKey), false);
});

test("payment claim secret is accepted when PAYMENT_TOKEN_SECRET is set", async () => {
  const handler = createManualPaymentRequestHandler({
    getClient: () => ({}),
    requireAdmin: async () => ({ id: "admin-1" }),
    getProductMode: async () => "subscriptions",
  });
  const result = await json(await handler(
    post("manual-payment", { action: "getAdminStatus" }),
    { ...baseEnv, PAYMENT_TOKEN_SECRET: "candidate-claim-secret", SUPABASE_SECRET_KEY: "supabase-service-role-test-key" },
  ));
  assert.deepEqual(result, { status: 200, body: { ok: true, isAdmin: true } });
});
