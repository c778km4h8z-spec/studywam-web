// cloudflare/api/handlers/listen-payment.ts
// 监听式支付回调（vmq 协议兼容）。
//
// 服务端完全自研（Cloudflare Worker + Supabase），仅协议兼容开源 VmqApk 监控端：
//   心跳  GET /appHeart?t={毫秒时间戳}&sign=md5(t+key)            （30 秒一次）
//   上报  GET /appPush?t={t}&type={1|2}&price={金额}&sign=md5(str(type)+str(price)+t+key)
//   type=1 微信，type=2 支付宝；price 为 Java double.toString（常规两位小数）。
//   同时兼容 vmqphp 版路径 /index/index/appPush 与 /index/index/appHeart。
//
// 安全说明（v1 已知局限，见 scripts/payment-listen/README.md）：
//   App 写死 http:// 明文上报，签名是 MD5(key 拼接)。这是 vmq 开源协议的原生命名，
//   v1 接受该局限；key 只从 wrangler secret LISTEN_PAYMENT_KEY 读取，绝不进代码。
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import {
  CloudflareApiError,
  createWorkerSupabaseClient,
  requireVerifiedUser,
} from "../supabase.ts";
import { grantedSubscriptionPeriod, planForKey, planOnSale } from "../../../shared/billing.ts";
import { loadEffectiveEntitlement } from "../../compat/_lib/effective-entitlement.ts";
import { paymentServerCopy } from "../../../shared/copy/serverPayment.ts";
import { admitListenOrder } from "../listen-order-rate-limit.ts";

const LISTEN_PLAN_KEYS = new Set(["plus", "pro", "max"]);
const LISTEN_CHANNELS = new Set(["wechat", "alipay"]);
// vmq 上报 type → 通道
const TYPE_TO_CHANNEL: Record<string, string> = { "1": "wechat", "2": "alipay" };
// 监听单有效期 24h；签名时间戳 ±5 分钟防重放；心跳 120s 内算在线。
const ORDER_TTL_MS = 24 * 60 * 60 * 1000;
const TIMESTAMP_SKEW_MS = 5 * 60 * 1000;
const HEARTBEAT_ONLINE_MS = 120 * 1000;
// 通道可用判定：LISTEN_PAYMENT_KEY 已配置，且对应通道 5 分钟内有心跳。
// vmq 心跳（/appHeart）不带通道信息，记为 channel="all"；把它视为所有通道
// 的存活信号，因为同一台监控设备通常同时服务两个通道。
const CHANNEL_HEARTBEAT_MS = 5 * 60 * 1000;
// 近似匹配不再自动开通：同通道、|差额|≤1.00 元、建单 15 分钟内、唯一候选 → 只记
// "疑似匹配"审计日志，由人工处理。精确匹配保持自动开通。
// 残余风险（vmq 金额匹配方案固有）：用户输错金额、恰好等于另一笔待支付单金额时
// 仍可能误开通——随机分尾让该概率低一个数量级；钱不丢，都在收款账户里。
const APPROX_MAX_DIFF_CENTS = 100;
const APPROX_WINDOW_MS = 15 * 60 * 1000;

export function md5Hex(input: string): string {
  return createHash("md5").update(input, "utf8").digest("hex");
}

export function verifySignature(provided: string, expected: string): boolean {
  if (!/^[0-9a-fA-F]{32}$/.test(provided)) return false;
  const a = Buffer.from(provided.toLowerCase(), "utf8");
  const b = Buffer.from(expected.toLowerCase(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function jsonResponse(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

// vmq 监控端只打日志，不解析 body；按 vmqphp 习惯回纯文本 "success"。
function vmqResponse(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

function listenKeys(env: CloudflareEnv): string[] {
  const key = (env.LISTEN_PAYMENT_KEY || "").trim();
  if (!key) {
    throw new CloudflareApiError(503, paymentServerCopy.listenUnconfigured, "listen_key_unconfigured");
  }
  const previous = (env.LISTEN_PAYMENT_KEY_PREVIOUS || "").trim();
  return previous ? [key, previous] : [key];
}

function validWithAnyKey(sign: string, keys: string[], signature: (key: string) => string): boolean {
  let valid = false;
  // Compare against every configured key even after a match.
  for (const key of keys) valid = verifySignature(sign, signature(key)) || valid;
  return valid;
}

function hourlyCap(env: CloudflareEnv): number {
  const raw = env.LISTEN_PAYMENT_ACTIVATION_HOURLY_CAP?.trim();
  const parsed = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 12;
}

async function activatedListenCount(client: SupabaseClient): Promise<number> {
  const { count, error } = await client.from("payment_orders")
    .select("order_id", { count: "exact", head: true })
    .eq("payment_kind", "listen")
    .like("listen_match_note", "exact reported=%")
    .gte("activated_at", new Date(Date.now() - 60 * 60 * 1000).toISOString());
  if (error || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
    throw error ?? new Error("activation count unavailable");
  }
  return count;
}

let activationTail: Promise<void> = Promise.resolve();
async function serializedActivation<T>(action: () => Promise<T>): Promise<T> {
  const prior = activationTail;
  let release!: () => void;
  activationTail = new Promise<void>((resolve) => { release = resolve; });
  await prior;
  try { return await action(); }
  finally { release(); }
}

export function freshTimestamp(t: string): boolean {
  if (!/^\d{1,20}$/.test(t)) return false;
  const ms = Number(t);
  return Number.isFinite(ms) && Math.abs(Date.now() - ms) <= TIMESTAMP_SKEW_MS;
}

// price 是 Java Double.toString：常规 "9.90" / "19.9" / "10"。只接受正数、至多两位小数。
export function parsePriceCents(price: string): number | null {
  if (!/^\d+(\.\d{1,2})?$/.test(price)) return null;
  const cents = Math.round(Number(price) * 100);
  return Number.isFinite(cents) && cents > 0 ? cents : null;
}

function makeOrderId(): string {
  const date = new Date().toISOString().slice(2, 10).replaceAll("-", "");
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(6);
  let suffix = "";
  for (const byte of bytes) suffix += alphabet[byte % alphabet.length];
  return `MSC-${date}-${suffix}`;
}

function requestDigest(parts: Array<string | number>): string {
  return createHash("sha256").update(parts.join("|"), "utf8").digest("hex");
}

async function heartbeatTouch(
  client: SupabaseClient,
  channel: string,
): Promise<void> {
  const { error } = await client.from("listener_heartbeats").upsert(
    { channel, last_seen_at: new Date().toISOString() },
    { onConflict: "channel" },
  );
  if (error) throw error;
}

async function listenerOnline(client: SupabaseClient): Promise<boolean> {
  const since = new Date(Date.now() - HEARTBEAT_ONLINE_MS).toISOString();
  const { data, error } = await client
    .from("listener_heartbeats")
    .select("channel")
    .gt("last_seen_at", since)
    .limit(1);
  if (error) return false;
  return (data?.length ?? 0) > 0;
}

// 纯函数：根据心跳表里的通道名判定各通道是否可用，便于单测。
// keyConfigured 为 false 时全部不可用；"all" 心跳视为所有通道存活。
export function resolveChannelAvailability(
  heartbeatChannels: string[],
  keyConfigured: boolean,
): { wechat: boolean; alipay: boolean } {
  if (!keyConfigured) return { wechat: false, alipay: false };
  const alive = new Set(heartbeatChannels);
  const anyAlive = alive.has("all");
  return {
    wechat: anyAlive || alive.has("wechat"),
    alipay: anyAlive || alive.has("alipay"),
  };
}

async function getListenChannels(request: Request, env: CloudflareEnv): Promise<Response> {
  const client = createWorkerSupabaseClient(env);
  await requireVerifiedUser(request, client, env);
  const keyConfigured = (env.LISTEN_PAYMENT_KEY || "").trim().length > 0;
  let heartbeatChannels: string[] = [];
  if (keyConfigured) {
    const since = new Date(Date.now() - CHANNEL_HEARTBEAT_MS).toISOString();
    const { data, error } = await client
      .from("listener_heartbeats")
      .select("channel")
      .gt("last_seen_at", since);
    if (!error) {
      heartbeatChannels = (data ?? []).map((row) => String((row as { channel: string }).channel));
    }
  }
  return jsonResponse(200, {
    ok: true,
    channels: resolveChannelAvailability(heartbeatChannels, keyConfigured),
  });
}

type PendingListenOrder = {
  order_id: string;
  user_id: string;
  plan_key: string | null;
  amount_cents: number;
  channel: string | null;
  created_at: string;
  expires_at: string | null;
};

async function findPendingListenOrders(
  client: SupabaseClient,
  channel: string,
  minCents: number,
  maxCents: number,
  createdAfter: string | null,
): Promise<PendingListenOrder[]> {
  let query = client
    .from("payment_orders")
    .select("order_id,user_id,plan_key,amount_cents,channel,created_at,expires_at")
    .eq("payment_kind", "listen")
    .eq("channel", channel)
    .eq("status", "created")
    .gte("amount_cents", minCents)
    .lte("amount_cents", maxCents)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(5);
  if (createdAfter) query = query.gt("created_at", createdAfter);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as PendingListenOrder[];
}

async function logPush(
  client: SupabaseClient,
  entry: {
    channel: string;
    reported_amount_cents: number;
    listener_type: number;
    matched_order_id: string | null;
    note: string;
  },
): Promise<void> {
  try {
    const { error } = await client.from("listener_push_log").insert(entry);
    if (error) throw error;
  } catch (error) {
    // 审计日志写失败不影响开通主流程，只打日志。
    console.error("[listen-payment] push log failed", {
      ...safePaymentError(error),
    });
  }
}

// PostgREST 的自由文本可能包含请求数据或数据库细节，只输出可识别的短错误码。
function safePaymentError(error: unknown): { code: string; message: string } {
  const value = error && typeof error === "object" ? error as { code?: unknown; message?: unknown } : {};
  const code = typeof value.code === "string" && /^[A-Z0-9_]{1,16}$/.test(value.code)
    ? value.code : error instanceof Error ? "exception" : "unknown";
  const message = typeof value.message === "string" &&
    ["order_expired", "invalid_order_state"].includes(value.message)
    ? value.message : "redacted";
  return { code, message };
}

async function activateOrder(
  client: SupabaseClient,
  order: PendingListenOrder,
  reportedCents: number,
): Promise<{ alreadyApplied: boolean }> {
  const plan = order.plan_key ? planForKey(order.plan_key) : null;
  if (!plan || !LISTEN_PLAN_KEYS.has(plan.key) || plan.priceCents <= 0) {
    throw new CloudflareApiError(409, paymentServerCopy.listenOrderPlanInvalid, "invalid_plan");
  }
  // 30 天从到账开通起算（2026-10-17 用户决定），与人工审核一致。
  const { startedAt: periodStartedAt, endsAt: periodEndsAt } = grantedSubscriptionPeriod({
    paymentKind: "new",
    activatedAt: new Date(),
    currentPeriodActive: false,
  });
  // v1 只做精确匹配的自动开通；近似匹配只记审计日志，不进这里。
  const note = `exact reported=${reportedCents}`;
  const { data, error } = await client.rpc("activate_listen_payment_order", {
    p_order_id: order.order_id,
    p_kind: "plan",
    p_plan_key: plan.key,
    p_quota_limit: plan.quotaLimit,
    p_period_started_at: periodStartedAt,
    p_period_ends_at: periodEndsAt,
    p_unlocked: false,
    p_match_note: note,
  });
  if (error) throw error;
  return { alreadyApplied: Boolean((data as { alreadyApplied?: boolean } | null)?.alreadyApplied) };
}

/**
 * 把这条上报的签名（nonce）和它匹配到的订单绑定记下来，返回绑定的订单是否与本次一致。
 * 主键冲突时什么也不做（先到先得），再读回这一行；插入或读回失败直接抛错。
 */
async function claimPushNonce(
  client: SupabaseClient,
  nonce: string,
  orderId: string | null,
): Promise<boolean> {
  const { error: insertError } = await client
    .from("listener_push_nonces")
    .upsert({ nonce, order_id: orderId }, { onConflict: "nonce", ignoreDuplicates: true });
  if (insertError) throw insertError;
  const { data, error } = await client
    .from("listener_push_nonces")
    .select("order_id")
    .eq("nonce", nonce)
    .limit(1);
  if (error) throw error;
  const row = (data ?? [])[0] as { order_id: string | null } | undefined;
  if (!row) throw new Error("push nonce missing after insert");
  return (row.order_id ?? null) === orderId;
}

// ---------- vmq 兼容端点（无用户态，靠 key 签名鉴权） ----------

export function vmqHeartSignature(t: string, key: string): string {
  return md5Hex(`${t}${key}`);
}

export function vmqPushSignature(type: string, price: string, t: string, key: string): string {
  // 必须用 query 原始字符串拼接：Java 侧是 str(type)+str(price)+t+key。
  return md5Hex(`${type}${price}${t}${key}`);
}

export async function handleVmqHeart(
  request: Request,
  env: CloudflareEnv,
): Promise<Response> {
  try {
    const keys = listenKeys(env);
    const url = new URL(request.url);
    const t = url.searchParams.get("t") || "";
    const sign = url.searchParams.get("sign") || "";
    if (!freshTimestamp(t)) return vmqResponse(400, "error: bad t");
    // 心跳签名：md5(t + key)
    if (!validWithAnyKey(sign, keys, (key) => vmqHeartSignature(t, key))) {
      return vmqResponse(403, "error: bad sign");
    }
    const client = createWorkerSupabaseClient(env);
    await heartbeatTouch(client, "all");
    return vmqResponse(200, "success");
  } catch (error) {
    console.error("[listen-payment] heart failed", {
      errorName: error instanceof Error ? error.name : "Error",
    });
    return vmqResponse(500, "error");
  }
}

export async function handleVmqPush(
  request: Request,
  env: CloudflareEnv,
): Promise<Response> {
  let audit: {
    client: SupabaseClient; channel: string; cents: number; type: number;
    matchedOrderId: string | null; stage: string;
  } | null = null;
  try {
    const keys = listenKeys(env);
    const url = new URL(request.url);
    const t = url.searchParams.get("t") || "";
    const type = url.searchParams.get("type") || "";
    const price = url.searchParams.get("price") || "";
    const sign = url.searchParams.get("sign") || "";
    if (!freshTimestamp(t)) return vmqResponse(400, "error: bad t");
    const channel = TYPE_TO_CHANNEL[type];
    if (!channel) return vmqResponse(400, "error: bad type");
    const cents = parsePriceCents(price);
    if (cents === null) return vmqResponse(400, "error: bad price");
    // 上报签名：md5(str(type) + str(price) + t + key)，必须用 query 原始字符串。
    if (!validWithAnyKey(sign, keys, (key) => vmqPushSignature(type, price, t, key))) {
      return vmqResponse(403, "error: bad sign");
    }

    const client = createWorkerSupabaseClient(env);
    audit = { client, channel, cents, type: Number(type), matchedOrderId: null, stage: "heartbeat" };
    // 每次上报都刷新该通道心跳（App 在双通道共用一台手机时同样有效）。
    await heartbeatTouch(client, channel);

    // 1) 精确匹配：(amount_cents, channel) 命中唯一待支付监听单 → 自动开通。
    audit.stage = "order lookup";
    const exact = await findPendingListenOrders(client, channel, cents, cents, null);
    // 防重放：分尾会在订单开通后复用，加上 5 分钟的时间窗口，截获的已签名上报就能被
    // 重放到另一张金额相同的新订单上。把签名（nonce）和匹配到的订单绑定后记下来：
    // 手机没收到 success 而原样重发时订单相同，照常处理（开通幂等）；订单不同才是重放。
    // 记录失败（含表不存在）返回 500、不开通，宁可让付款走人工确认。
    const matchedOrderId = exact.length === 1 ? exact[0].order_id : null;
    audit.matchedOrderId = matchedOrderId;
    audit.stage = "nonce";
    const sameBinding = await claimPushNonce(client, sign.toLowerCase(), matchedOrderId);
    if (!sameBinding) {
      await logPush(client, {
        channel,
        reported_amount_cents: cents,
        listener_type: Number(type),
        matched_order_id: matchedOrderId,
        note: "replayed push ignored",
      });
      return vmqResponse(200, "success");
    }
    if (exact.length === 1) {
      const order = exact[0];
      audit.stage = "activation";
      const result = await serializedActivation(async () => {
        const createdAt = Date.parse(order.created_at);
        if (Number.isFinite(createdAt) && Number(t) < createdAt - TIMESTAMP_SKEW_MS) return "timestamp" as const;
        try {
          if (await activatedListenCount(client) >= hourlyCap(env)) return "cap" as const;
        } catch (error) {
          console.error("[listen-payment] activation count failed", safePaymentError(error));
          return "count_error" as const;
        }
        return await activateOrder(client, order, cents);
      });
      if (typeof result === "string") {
        await logPush(client, {
          channel, reported_amount_cents: cents, listener_type: Number(type),
          matched_order_id: order.order_id,
          note: `needs_manual ${result === "cap" ? "velocity_cap" : result}`,
        });
        return vmqResponse(200, "success");
      }
      const { alreadyApplied } = result;
      await logPush(client, {
        channel,
        reported_amount_cents: cents,
        listener_type: Number(type),
        matched_order_id: order.order_id,
        note: alreadyApplied ? "duplicate push (already activated)" : "exact activated",
      });
      return vmqResponse(200, "success");
    }

    // 2) 近似匹配不再自动开通：只记"疑似匹配"审计日志，由人工处理。
    //    残余风险（vmq 金额匹配方案固有）：用户输错金额、恰好等于另一笔待支付单
    //    的金额时仍可能误开通——随机分尾让该概率低一个数量级；钱不丢，都在收款账户里。
    const createdAfter = new Date(Date.now() - APPROX_WINDOW_MS).toISOString();
    audit.stage = "order lookup";
    const candidates = await findPendingListenOrders(
      client,
      channel,
      cents - APPROX_MAX_DIFF_CENTS,
      cents + APPROX_MAX_DIFF_CENTS,
      createdAfter,
    );
    if (candidates.length === 1) {
      await logPush(client, {
        channel,
        reported_amount_cents: cents,
        listener_type: Number(type),
        matched_order_id: candidates[0].order_id,
        note: `suspected approx match (not auto-activated): reported=${cents}, order_amount=${candidates[0].amount_cents}`,
      });
    } else {
      await logPush(client, {
        channel,
        reported_amount_cents: cents,
        listener_type: Number(type),
        matched_order_id: null,
        note: exact.length > 1 ? "unmatched: multiple exact candidates" : "unmatched: no candidate",
      });
    }
    // 对监听端永远回 success，不暴露服务端细节。
    return vmqResponse(200, "success");
  } catch (error) {
    if (audit) {
      const safe = safePaymentError(error);
      await logPush(audit.client, {
        channel: audit.channel,
        reported_amount_cents: audit.cents,
        listener_type: audit.type,
        matched_order_id: audit.matchedOrderId,
        note: `failed ${audit.stage}: ${safe.code}${safe.message === "redacted" ? "" : ` ${safe.message}`}`,
      });
    }
    console.error("[listen-payment] push failed", {
      ...safePaymentError(error),
    });
    return vmqResponse(500, "error");
  }
}

// ---------- /api/listen-payment/*（登录用户） ----------

type ListenOrderView = {
  orderId: string;
  status: string;
  amountCents: number;
  currency: string;
  planKey: string | null;
  channel: string | null;
  expiresAt: string | null;
  matchNote: string | null;
};

function toOrderView(row: Record<string, unknown>): ListenOrderView {
  return {
    orderId: String(row.order_id),
    status: String(row.status),
    amountCents: Number(row.amount_cents),
    currency: String(row.currency || "CNY"),
    planKey: (row.plan_key as string | null) ?? null,
    channel: (row.channel as string | null) ?? null,
    expiresAt: (row.expires_at as string | null) ?? null,
    matchNote: (row.listen_match_note as string | null) ?? null,
  };
}

// 金额 = 套餐价 + 随机分尾（1~99 分）。
// 先做轻量预检降低碰撞概率；并发建单的竞态靠 DB 唯一约束
// payment_orders_listen_amount_uniq 兜底（见 createListenOrder 的重试）。
async function pickListenAmount(
  client: SupabaseClient,
  channel: string,
  planCents: number,
): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const tail = 1 + Math.floor(Math.random() * 99);
    const candidate = planCents + tail;
    const taken = await findPendingListenOrders(client, channel, candidate, candidate, null);
    if (taken.length === 0) return candidate;
  }
  throw new CloudflareApiError(503, paymentServerCopy.listenBusy, "amount_collision");
}

// 识别新加的 (channel, amount_cents) 部分唯一索引冲突（并发建单竞态）。
function isListenAmountConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code === "23505") return true;
  return typeof message === "string" && message.includes("payment_orders_listen_amount_uniq");
}

// 没配置 LISTEN_PAYMENT_KEY 时建出的监听单永远等不到到账，还会占住"进行中订单"挡住人工购买，所以直接拒绝建单（#46）。
export function listenPaymentEnabled(env: CloudflareEnv): boolean {
  return Boolean((env.LISTEN_PAYMENT_KEY || "").trim());
}

async function createListenOrder(request: Request, env: CloudflareEnv): Promise<Response> {
  if (!listenPaymentEnabled(env)) {
    return jsonResponse(503, { error: paymentServerCopy.listenUnavailable, code: "listen_payment_unavailable" });
  }
  const client = createWorkerSupabaseClient(env);
  const user = await requireVerifiedUser(request, client, env);
  const rate = admitListenOrder(user.id, request.headers.get("CF-Connecting-IP"));
  if (rate !== "ok") return jsonResponse(rate === "limit" ? 429 : 503, {
    error: rate === "limit" ? paymentServerCopy.listenRateLimited : paymentServerCopy.listenBusy,
    code: rate === "limit" ? "listen_order_rate_limited" : "listen_order_rate_unavailable",
  });
  let body: { planKey?: string; channel?: string; operationId?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse(400, { error: paymentServerCopy.listenBadRequest, code: "bad_request" });
  }
  const planKey = String(body.planKey || "").trim().toLowerCase();
  const channel = String(body.channel || "").trim().toLowerCase();
  const plan = planForKey(planKey);
  if (!LISTEN_PLAN_KEYS.has(planKey) || plan.priceCents <= 0) {
    return jsonResponse(400, { error: paymentServerCopy.listenPlanInvalid, code: "invalid_plan" });
  }
  if (!LISTEN_CHANNELS.has(channel)) {
    return jsonResponse(400, { error: paymentServerCopy.listenChannelInvalid, code: "invalid_channel" });
  }
  // New orders are for plans on sale only; orders already created for Plus or Pro are still fulfilled (LISTEN_PLAN_KEYS).
  if (!planOnSale(planKey)) {
    return jsonResponse(409, { error: paymentServerCopy.planRetired, code: "plan_retired" });
  }
  // A listen order is a new full-price subscription and its activation replaces the period: only an account with no
  // paid access may start one. Lifetime access would be overwritten by a 30-day plan, and a running subscription would
  // lose its remaining days (and pay full price instead of the upgrade difference); those go through manual payment.
  let current: Awaited<ReturnType<typeof loadEffectiveEntitlement>>;
  try { current = await loadEffectiveEntitlement(client, user.id); }
  catch { return jsonResponse(503, { error: paymentServerCopy.listenBusy, code: "entitlement_unavailable" }); }
  const currentPlan = String(current.effectivePlanKey || "free");
  if (currentPlan === "lifetime" || current.row?.unlocked === true) {
    return jsonResponse(409, { error: paymentServerCopy.alreadyLifetime, code: "lifetime_already_active" });
  }
  if (currentPlan !== "free") {
    return jsonResponse(409, { error: paymentServerCopy.useUpgrade, code: "invalid_upgrade" });
  }

  const orderId = makeOrderId();
  const operationId = String(body.operationId || "").trim() || randomUUID();
  const expiresAt = new Date(Date.now() + ORDER_TTL_MS).toISOString();
  const insertOrder = (amountCents: number) =>
    client.rpc("create_payment_order", {
      p_operation_id: operationId,
      // 摘要不含 amountCents：分尾每次随机挑，客户端用同一 operationId 重试会换分尾，
      // 放进摘要会被 payment_operation_replay 判成 operation_id_reused（500）。
      // 不含金额时重放直接返回第一次的订单（原金额）。
      p_request_digest: requestDigest([operationId, user.id, planKey, channel]),
      p_order_id: orderId,
      p_user_id: user.id,
      p_amount_cents: amountCents,
      p_currency: "CNY",
      p_plan_key: planKey,
      p_payment_kind: "listen",
      p_topup_key: null,
      p_expires_at: expiresAt,
      p_channel: channel,
    });

  let amountCents = await pickListenAmount(client, channel, plan.priceCents);
  let rpcResult = await insertOrder(amountCents);
  if (rpcResult.error && isListenAmountConflict(rpcResult.error)) {
    // 并发建单撞上唯一约束：换分尾重试一次。失败的尝试未落幂等台账
    // （record 只在 insert 成功后执行），同一 operationId + 新 digest 可安全重放。
    amountCents = await pickListenAmount(client, channel, plan.priceCents);
    rpcResult = await insertOrder(amountCents);
  }
  const { data, error } = rpcResult;
  if (error) {
    const message = error.message || "";
    if (message.includes("pending_order_exists")) {
      return jsonResponse(409, { error: paymentServerCopy.listenPendingOrder, code: "pending_order_exists" });
    }
    if (isListenAmountConflict(error)) {
      return jsonResponse(503, { error: paymentServerCopy.listenBusy, code: "amount_collision" });
    }
    throw error;
  }

  // 重放时 data.orderId 是第一次建的订单，不是本次新生成的 orderId。
  const resultOrderId = (data as { orderId?: string } | null)?.orderId;
  const created = resultOrderId ? await loadOwnOrder(client, user.id, resultOrderId) : null;
  return jsonResponse(200, {
    ok: true,
    order: created ? toOrderView(created) : { orderId, amountCents, channel, planKey, status: "created" },
    listenerOnline: await listenerOnline(client),
  });
}

async function loadOwnOrder(
  client: SupabaseClient,
  userId: string,
  orderId: string,
): Promise<Record<string, unknown> | null> {
  const { data, error } = await client
    .from("payment_orders")
    .select("order_id,user_id,status,amount_cents,currency,plan_key,payment_kind,channel,expires_at,listen_match_note,created_at")
    .eq("order_id", orderId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return (data as Record<string, unknown> | null) ?? null;
}

async function getActiveListenOrder(request: Request, env: CloudflareEnv): Promise<Response> {
  const client = createWorkerSupabaseClient(env);
  const user = await requireVerifiedUser(request, client, env);
  const { data, error } = await client
    .from("payment_orders")
    .select("order_id,user_id,status,amount_cents,currency,plan_key,payment_kind,channel,expires_at,listen_match_note,created_at")
    .eq("user_id", user.id)
    .eq("payment_kind", "listen")
    .eq("status", "created")
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  const row = (data as Record<string, unknown> | null) ?? null;
  return jsonResponse(200, {
    ok: true,
    order: row ? toOrderView(row) : null,
    listenerOnline: await listenerOnline(client),
  });
}

async function getListenOrder(request: Request, env: CloudflareEnv, orderId: string): Promise<Response> {
  const client = createWorkerSupabaseClient(env);
  const user = await requireVerifiedUser(request, client, env);
  const row = await loadOwnOrder(client, user.id, orderId);
  if (!row) return jsonResponse(404, { error: paymentServerCopy.listenOrderMissing, code: "order_not_found" });
  return jsonResponse(200, {
    ok: true,
    order: toOrderView(row),
    listenerOnline: await listenerOnline(client),
  });
}

async function cancelListenOrder(request: Request, env: CloudflareEnv, orderId: string): Promise<Response> {
  const client = createWorkerSupabaseClient(env);
  const user = await requireVerifiedUser(request, client, env);
  const row = await loadOwnOrder(client, user.id, orderId);
  if (!row) return jsonResponse(404, { error: paymentServerCopy.listenOrderMissing, code: "order_not_found" });
  // 监听通道只取消自己的监听单；人工单走原有取消通道。
  if (String(row.payment_kind ?? "listen") !== "listen") {
    return jsonResponse(409, { error: paymentServerCopy.listenWrongOrderKind, code: "invalid_order_kind" });
  }
  const operationId = randomUUID();
  const { error } = await client.rpc("cancel_payment_order", {
    p_operation_id: operationId,
    p_request_digest: requestDigest([operationId, user.id, orderId, "cancel-listen"]),
    p_order_id: orderId,
    p_user_id: user.id,
  });
  if (error) {
    if (error.message === "invalid_order_state" || error.message === "order_expired") {
      return jsonResponse(409, { error: paymentServerCopy.cannotCancel, code: error.message });
    }
    throw error;
  }
  return jsonResponse(200, { ok: true, orderId });
}

export async function handleListenPaymentRequest(
  request: Request,
  env: CloudflareEnv,
): Promise<Response> {
  try {
    const pathname = new URL(request.url).pathname;
    const rest =
      pathname.replace(/^\/(api|\.netlify\/functions)\/listen-payment/, "") || "/";
    const method = request.method.toUpperCase();

    if (method === "POST" && rest === "/order") {
      return await createListenOrder(request, env);
    }
    if (method === "GET" && rest === "/channels") {
      return await getListenChannels(request, env);
    }
    if (method === "GET" && rest === "/order/active") {
      return await getActiveListenOrder(request, env);
    }
    const orderMatch = rest.match(/^\/order\/([^/]+)(\/cancel)?$/);
    if (orderMatch) {
      const orderId = decodeURIComponent(orderMatch[1]);
      if (method === "GET" && !orderMatch[2]) {
        return await getListenOrder(request, env, orderId);
      }
      if (method === "POST" && orderMatch[2] === "/cancel") {
        return await cancelListenOrder(request, env, orderId);
      }
    }
    return jsonResponse(404, { error: paymentServerCopy.listenNotFound, code: "not_found" });
  } catch (error) {
    if (error instanceof CloudflareApiError) {
      return jsonResponse(error.status || 500, { error: error.message, code: error.reason });
    }
    console.error("[listen-payment] api failed", {
      errorName: error instanceof Error ? error.name : "Error",
    });
    return jsonResponse(500, { error: paymentServerCopy.listenBusy, code: "internal_error" });
  }
}
