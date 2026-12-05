import test from "node:test";
import assert from "node:assert/strict";
import { handleVmqHeart, handleVmqPush, vmqHeartSignature, vmqPushSignature } from "../cloudflare/api/handlers/listen-payment.ts";
import { cleanupListenPushNonces } from "../cloudflare/api/jobs/scheduled.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";

const KEY = "test-key-123";
const ENV = {
  ASSETS: { fetch: async () => new Response("unused") },
  LISTEN_PAYMENT_KEY: KEY,
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SECRET_KEY: "dummy",
  SUPABASE_SERVICE_ROLE_KEY: "dummy",
} satisfies CloudflareEnv;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function pushRequest(price: string, t: string): Request {
  const sign = vmqPushSignature("1", price, t, KEY);
  return new Request(`https://worker.test/appPush?t=${t}&type=1&price=${price}&sign=${sign}`);
}

/** 内存版 PostgREST：待支付单、nonce 表、开通调用与审计日志。 */
function stubSupabase(opts: {
  nonceTableMissing?: boolean;
  failAt?: "heartbeat" | "lookup" | "nonce" | "activation";
  failureMessage?: string;
  logFailure?: "returned" | "thrown";
  countFailure?: boolean;
} = {}) {
  const state = {
    pending: [] as Array<Record<string, unknown>>,
    nonces: new Map<string, string | null>(),
    activations: [] as string[],
    logs: [] as Array<Record<string, unknown>>,
    countQueries: [] as string[],
    activatedRows: [] as Array<{ activated_at: string; payment_kind: string; listen_match_note: string; status?: string }>,
  };
  const activated = new Set<string>();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : (input as Request).url ?? String(input));
    const method = (init?.method || "GET").toUpperCase();
    const path = url.pathname;
    if (path.endsWith("/listener_heartbeats")) {
      if (opts.failAt === "heartbeat") return json({ code: "PGRST116", message: "private details" }, 400);
      return new Response(null, { status: 201 });
    }
    if (path.endsWith("/payment_orders")) {
      if (url.searchParams.get("select") === "order_id" && (init?.method || "GET").toUpperCase() === "HEAD") {
        state.countQueries.push(url.search);
        if (opts.countFailure) return json({ code: "PGRST116", message: "private details" }, 400);
        const cutoff = (url.searchParams.get("activated_at") || "").replace(/^gte\./, "");
        const count = state.activatedRows.filter((row) => row.payment_kind === "listen" &&
          row.listen_match_note.startsWith("exact reported=") && row.activated_at >= cutoff).length;
        return new Response(null, { status: 200, headers: { "content-range": `0-${Math.max(0, count - 1)}/${count}` } });
      }
      if (opts.failAt === "lookup") return json({ code: "PGRST116", message: "private details" }, 400);
      const bounds = url.searchParams.getAll("amount_cents");
      const gte = Number((bounds.find((v) => v.startsWith("gte.")) || "gte.0").slice(4));
      const lte = Number((bounds.find((v) => v.startsWith("lte.")) || "lte.0").slice(4));
      return json(state.pending.filter((o) => Number(o.amount_cents) >= gte && Number(o.amount_cents) <= lte));
    }
    if (path.endsWith("/listener_push_nonces")) {
      if (opts.failAt === "nonce") return json({ code: "PGRST116", message: "private details" }, 400);
      if (opts.nonceTableMissing) {
        return json({ code: "42P01", message: "relation \"public.listener_push_nonces\" does not exist" }, 404);
      }
      if (method === "POST") {
        const row = JSON.parse(String(init?.body)) as { nonce: string; order_id: string | null };
        if (!state.nonces.has(row.nonce)) state.nonces.set(row.nonce, row.order_id);
        return new Response(null, { status: 201 });
      }
      const nonce = (url.searchParams.get("nonce") || "").replace(/^eq\./, "");
      return json(state.nonces.has(nonce) ? [{ order_id: state.nonces.get(nonce) }] : []);
    }
    if (path.endsWith("/rpc/activate_listen_payment_order")) {
      if (opts.failAt === "activation") return json({ code: "P0001", message: opts.failureMessage || "invalid_order_state" }, 400);
      const args = JSON.parse(String(init?.body)) as { p_order_id: string };
      const alreadyApplied = activated.has(args.p_order_id);
      if (!alreadyApplied) {
        activated.add(args.p_order_id);
        state.activations.push(args.p_order_id);
        state.activatedRows.push({ activated_at: new Date().toISOString(), payment_kind: "listen", listen_match_note: "exact reported=990" });
      }
      return json({ alreadyApplied });
    }
    if (path.endsWith("/listener_push_log")) {
      state.logs.push(JSON.parse(String(init?.body)));
      if (opts.logFailure === "returned") return json({ code: "PGRST116", message: "private details" }, 400);
      if (opts.logFailure === "thrown") throw new Error("private details");
      return new Response(null, { status: 201 });
    }
    return json({ message: `unexpected ${method} ${path}` }, 500);
  }) as typeof fetch;
  return { state, restore: () => { globalThis.fetch = realFetch; } };
}

function order(orderId: string, cents: number) {
  return {
    order_id: orderId,
    user_id: "u",
    plan_key: "plus",
    amount_cents: cents,
    channel: "wechat",
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 600_000).toISOString(),
  };
}

test("主 key 与 previous key 均可验心跳和上报，错误签名 403", async () => {
  const { state, restore } = stubSupabase();
  const env = { ...ENV, LISTEN_PAYMENT_KEY_PREVIOUS: "old-key" } as never;
  try {
    for (const key of [KEY, "old-key"]) {
      const t = String(Date.now());
      const heart = await handleVmqHeart(new Request(`https://worker.test/appHeart?t=${t}&sign=${vmqHeartSignature(t, key)}`), env);
      assert.equal(heart.status, 200);
      state.pending.push(order(key, key === KEY ? 990 : 1990));
      const price = key === KEY ? "9.90" : "19.90";
      const sign = vmqPushSignature("1", price, t, key);
      const push = await handleVmqPush(new Request(`https://worker.test/appPush?t=${t}&type=1&price=${price}&sign=${sign}`), env);
      assert.equal(push.status, 200);
    }
    const t = String(Date.now());
    assert.equal((await handleVmqHeart(new Request(`https://worker.test/appHeart?t=${t}&sign=${"0".repeat(32)}`), env)).status, 403);
    assert.equal((await handleVmqPush(new Request(`https://worker.test/appPush?t=${t}&type=1&price=9.90&sign=${"0".repeat(32)}`), env)).status, 403);
    assert.deepEqual(state.activations, [KEY, "old-key"]);
  } finally { restore(); }
});

test("小时 cap 只统计 DB 精确开通，达到阈值需要人工；计数失败不开通", async () => {
  const { state, restore } = stubSupabase();
  try {
    state.activatedRows.push(
      { activated_at: new Date().toISOString(), payment_kind: "manual", listen_match_note: "exact reported=990" },
      { activated_at: new Date().toISOString(), payment_kind: "listen", listen_match_note: "manual" },
      { activated_at: new Date(Date.now() - 3_600_001).toISOString(), payment_kind: "listen", listen_match_note: "exact reported=990" },
      { activated_at: new Date().toISOString(), payment_kind: "listen", listen_match_note: "exact reported=990", status: "refunded" },
    );
    state.pending.push(order("A", 990));
    const env = { ...ENV, LISTEN_PAYMENT_ACTIVATION_HOURLY_CAP: "2" } as never;
    assert.equal((await handleVmqPush(pushRequest("9.90", String(Date.now())), env)).status, 200);
    assert.deepEqual(state.activations, ["A"]);
    assert.equal(state.activatedRows.filter((row) => row.payment_kind === "listen" && row.listen_match_note.startsWith("exact reported=") && row.activated_at >= new Date(Date.now() - 3_600_000).toISOString()).length, 2);
    assert.match(state.countQueries[0], /payment_kind=eq.listen/);
    assert.match(state.countQueries[0], /activated_at=gte./);
    assert.match(state.countQueries[0], /listen_match_note=like.exact/);
    assert.ok(!state.countQueries[0].includes("status="), "退款不应从历史成功开通量扣除");
    state.pending.splice(0, 1, order("B", 1990));
    const capped = await handleVmqPush(pushRequest("19.90", String(Date.now())), env);
    assert.equal(capped.status, 200);
    assert.equal(await capped.text(), "success");
    assert.deepEqual(state.activations, ["A"]);
    assert.ok(state.logs.some((log) => log.note === "needs_manual velocity_cap"));
  } finally { restore(); }
  const failed = stubSupabase({ countFailure: true });
  try {
    failed.state.pending.push(order("C", 990));
    assert.equal((await handleVmqPush(pushRequest("9.90", String(Date.now())), ENV)).status, 200);
    assert.deepEqual(failed.state.activations, []);
    assert.ok(failed.state.logs.some((log) => log.note === "needs_manual count_error"));
  } finally { failed.restore(); }
});

test("同 isolate 并发精确上报在 cap1 下最多开通一单", async () => {
  const { state, restore } = stubSupabase();
  try {
    state.pending.push(order("A", 990), order("B", 1990));
    const env = { ...ENV, LISTEN_PAYMENT_ACTIVATION_HOURLY_CAP: "1" } as never;
    const t = String(Date.now());
    const responses = await Promise.all([
      handleVmqPush(pushRequest("9.90", t), env),
      handleVmqPush(pushRequest("19.90", t), env),
    ]);
    assert.deepEqual(await Promise.all(responses.map((response) => response.text())), ["success", "success"]);
    assert.equal(state.activations.length, 1);
    assert.equal(state.logs.filter((log) => log.note === "needs_manual velocity_cap").length, 1);
  } finally { restore(); }
});

test("alreadyApplied 不耗费小时预算，后续新单仍可开通", async () => {
  const { state, restore } = stubSupabase();
  try {
    state.pending.push(order("A", 990), order("B", 1990), order("C", 2990));
    const env = { ...ENV, LISTEN_PAYMENT_ACTIVATION_HOURLY_CAP: "2" } as never;
    const t = String(Date.now());
    const first = await handleVmqPush(pushRequest("9.90", t), env);
    const duplicate = await handleVmqPush(pushRequest("9.90", t), env);
    const second = await handleVmqPush(pushRequest("19.90", t), env);
    const third = await handleVmqPush(pushRequest("29.90", t), env);
    assert.deepEqual(await Promise.all([first.text(), duplicate.text(), second.text(), third.text()]),
      ["success", "success", "success", "success"]);
    assert.deepEqual(state.activations, ["A", "B"]);
    assert.ok(state.logs.some((log) => log.note === "duplicate push (already activated)"));
    assert.ok(state.logs.some((log) => log.note === "needs_manual velocity_cap"));
  } finally { restore(); }
});

test("近似金额只记疑似审计，不开通", async () => {
  const { state, restore } = stubSupabase();
  try {
    state.pending.push(order("A", 990));
    const response = await handleVmqPush(pushRequest("9.91", String(Date.now())), ENV);
    assert.equal(response.status, 200);
    assert.deepEqual(state.activations, []);
    assert.ok(state.logs.some((log) => String(log.note).startsWith("suspected approx match")));
  } finally { restore(); }
});

test("上报时间早于订单创建超过五分钟，转人工且不 RPC", async () => {
  const { state, restore } = stubSupabase();
  try {
    state.pending.push({ ...order("A", 990), created_at: new Date(Date.now() + 2 * 60 * 1000).toISOString() });
    const t = String(Date.now() - 4 * 60 * 1000);
    assert.equal((await handleVmqPush(pushRequest("9.90", t), ENV)).status, 200);
    assert.deepEqual(state.activations, []);
    assert.ok(state.logs.some((log) => log.note === "needs_manual timestamp"));
  } finally { restore(); }
});

test("建单早于上报与五分钟容差内的签名均可开通", async () => {
  const { state, restore } = stubSupabase();
  try {
    state.pending.push({ ...order("A", 990), created_at: new Date(Date.now() - 60_000).toISOString() },
      { ...order("B", 1990), created_at: new Date(Date.now() + 60_000).toISOString() });
    const t = String(Date.now());
    assert.equal((await handleVmqPush(pushRequest("9.90", t), ENV)).status, 200);
    assert.equal((await handleVmqPush(pushRequest("19.90", t), ENV)).status, 200);
    assert.deepEqual(state.activations, ["A", "B"]);
  } finally { restore(); }
});

test("同一条上报发两次到同一订单：只开通一次，两次都回 success", async () => {
  const { state, restore } = stubSupabase();
  try {
    state.pending.push(order("A", 990));
    const t = String(Date.now());
    const first = await handleVmqPush(pushRequest("9.90", t), ENV);
    const second = await handleVmqPush(pushRequest("9.90", t), ENV);
    assert.equal(await first.text(), "success");
    assert.equal(await second.text(), "success");
    assert.deepEqual(state.activations, ["A"]);
    assert.ok(state.logs.some((l) => l.note === "duplicate push (already activated)"));
    assert.ok(!state.logs.some((l) => l.note === "replayed push ignored"));
  } finally {
    restore();
  }
});

test("验签后各阶段失败写入现有审计列，匹配订单在 nonce 和激活错误时保留", async () => {
  for (const [stage, message] of [
    ["heartbeat", undefined], ["lookup", undefined], ["nonce", undefined],
    ["activation", "order_expired"], ["activation", "invalid_order_state"],
  ] as const) {
    const { state, restore } = stubSupabase({ failAt: stage, failureMessage: message });
    const originalError = console.error;
    const diagnostics: unknown[][] = [];
    console.error = (...args: unknown[]) => { diagnostics.push(args); };
    try {
      state.pending.push(order("A", 990));
      const res = await handleVmqPush(pushRequest("9.90", String(Date.now())), ENV);
      assert.equal(res.status, 500, stage);
      assert.equal(state.logs.length, 1, stage);
      assert.deepEqual(Object.keys(state.logs[0]).sort(),
        ["channel", "reported_amount_cents", "listener_type", "matched_order_id", "note"].sort());
      assert.equal(state.logs[0].matched_order_id, stage === "nonce" || stage === "activation" ? "A" : null);
      assert.match(String(state.logs[0].note), new RegExp(`failed ${stage === "lookup" ? "order lookup" : stage}`));
      if (message) assert.ok(String(state.logs[0].note).includes(message));
      assert.ok(!JSON.stringify(state.logs[0]).includes("private details"));
      const diagnostic = JSON.stringify(diagnostics);
      assert.ok(diagnostic.includes(message ? "P0001" : "PGRST116"));
      if (message) assert.ok(diagnostic.includes(message));
      assert.ok(!diagnostic.includes("private details"));
      assert.ok(!diagnostic.includes(KEY));
    } finally {
      console.error = originalError;
      restore();
    }
  }
});

test("签名无效不写到达审计", async () => {
  const { state, restore } = stubSupabase();
  try {
    const res = await handleVmqPush(new Request(
      `https://worker.test/appPush?t=${Date.now()}&type=1&price=9.90&sign=${"0".repeat(32)}`,
    ), ENV);
    assert.equal(res.status, 403);
    assert.equal(state.logs.length, 0);
  } finally { restore(); }
});

test("审计返回错误或抛错只记安全诊断，不改变成功或原始失败", async () => {
  for (const logFailure of ["returned", "thrown"] as const) {
    const { state, restore } = stubSupabase({ logFailure });
    const originalError = console.error;
    const diagnostics: unknown[][] = [];
    console.error = (...args: unknown[]) => { diagnostics.push(args); };
    try {
      state.pending.push(order("A", 990));
      const success = await handleVmqPush(pushRequest("9.90", String(Date.now())), ENV);
      assert.equal(success.status, 200);
      assert.deepEqual(state.activations, ["A"]);
      assert.equal(state.logs.length, 1);
      const diagnostic = JSON.stringify(diagnostics);
      assert.ok(diagnostic.includes("push log failed"));
      assert.ok(diagnostic.includes(logFailure === "returned" ? "PGRST116" : "unknown"), diagnostic);
      assert.ok(!diagnostic.includes("private details"));
      assert.ok(!diagnostic.includes(KEY));
    } finally {
      console.error = originalError;
      restore();
    }
  }
  const { state, restore } = stubSupabase({ failAt: "nonce", logFailure: "returned" });
  try {
    state.pending.push(order("A", 990));
    const failure = await handleVmqPush(pushRequest("9.90", String(Date.now())), ENV);
    assert.equal(failure.status, 500);
  } finally { restore(); }
});

test("重放：同一金额的新待支付单出现后再发同一条上报 -> 不开通、记日志、仍回 success", async () => {
  const { state, restore } = stubSupabase();
  try {
    state.pending.push(order("A", 990));
    const t = String(Date.now());
    await handleVmqPush(pushRequest("9.90", t), ENV);
    state.pending.splice(0, state.pending.length, order("B", 990));
    const res = await handleVmqPush(pushRequest("9.90", t), ENV);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "success");
    assert.deepEqual(state.activations, ["A"]);
    const replay = state.logs.find((l) => l.note === "replayed push ignored");
    assert.ok(replay);
    assert.equal(replay.matched_order_id, "B");
  } finally {
    restore();
  }
});

test("nonce 表缺失（插入报错）：返回 500，不开通", async () => {
  const { state, restore } = stubSupabase({ nonceTableMissing: true });
  try {
    state.pending.push(order("A", 990));
    const res = await handleVmqPush(pushRequest("9.90", String(Date.now())), ENV);
    assert.equal(res.status, 500);
    assert.deepEqual(state.activations, []);
  } finally {
    restore();
  }
});

test("两条不同的已签名上报互不影响，各自开通", async () => {
  const { state, restore } = stubSupabase();
  try {
    state.pending.push(order("A", 990), order("C", 1990));
    const t = String(Date.now());
    const a = await handleVmqPush(pushRequest("9.90", t), ENV);
    const c = await handleVmqPush(pushRequest("19.90", t), ENV);
    assert.equal(await a.text(), "success");
    assert.equal(await c.text(), "success");
    assert.deepEqual([...state.activations].sort(), ["A", "C"]);
    assert.equal(state.nonces.size, 2);
  } finally {
    restore();
  }
});

test("无匹配的上报也记 nonce（order_id 为空），之后不能被重放到精确匹配单", async () => {
  const { state, restore } = stubSupabase();
  try {
    const t = String(Date.now());
    await handleVmqPush(pushRequest("9.90", t), ENV);
    assert.equal([...state.nonces.values()][0], null);
    state.pending.push(order("B", 990));
    const res = await handleVmqPush(pushRequest("9.90", t), ENV);
    assert.equal(await res.text(), "success");
    assert.deepEqual(state.activations, []);
  } finally {
    restore();
  }
});

test("定时清理：删除 1 天前的 nonce；失败只记日志不抛错", async () => {
  const calls: Array<{ table: string; column: string; value: string }> = [];
  const client = (error: unknown) => ({
    from: (table: string) => ({
      delete: () => ({
        lt: async (column: string, value: string) => {
          calls.push({ table, column, value });
          return { error };
        },
      }),
    }),
  }) as never;
  const now = new Date("2026-10-20T12:00:00Z");
  await cleanupListenPushNonces(client(null), now);
  assert.deepEqual(calls, [{ table: "listener_push_nonces", column: "created_at", value: "2026-10-19T12:00:00.000Z" }]);
  await assert.doesNotReject(cleanupListenPushNonces(client(new Error("boom")), now));
});
