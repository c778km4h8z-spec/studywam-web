import { maxGiftPurchasesQueued } from "../../shared/maxGift.ts";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createSupabasePaymentRepository } from "./_lib/payment-repository.js";
import {
  getSupabaseAdminClient,
  requireAdminUser,
  requireAuthenticatedUser,
} from "./_lib/supabase.js";
import {
  ADVANCE_CREDIT_TIERS,
  effectivePlanKeyAt,
  grantedSubscriptionPeriod,
  planForKey,
  topupForKey,
  upgradeAmountCents,
  planOnSale,
} from "../../shared/billing.ts";
import { isAllFreeProductMode } from "../../shared/productMode.ts";
import { readProductMode } from "./_lib/product-mode.ts";

import { accountServerCopy } from "../../shared/copy/serverAccount.ts";
import { paymentServerCopy } from "../../shared/copy/serverPayment.ts";
import { usageServerCopy } from "../../shared/copy/serverUsage.ts";
const ORDER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PROOF_BYTES = 2 * 1024 * 1024;
const ORDER_ID_PATTERN = /^MSC-\d{6}-[A-Z2-9]{6}$/;
const ADMIN_ACTIONS = new Set(["getAdminStatus", "listOrders", "getProof", "approve", "reject", "resetClaim"]);
const USER_ACTIONS = new Set([
  "submitPayment",
  "attachProof",
  "finalizePaymentSubmission",
  "getMyOrder",
  "getMyOrders",
  "getStatus",
  "activate",
  "cancelOrder",
]);
const ACTIVE_ORDER_STATUSES = new Set([
  "created",
  "pending_review",
  "approved",
  "code_issued",
]);
// 只有第一次订阅购买享受"提交即预支"；升级、续费/重复订阅、补充包和 legacy
// 订单都必须等管理员核对。旧版 returning 订单仍由回收逻辑兼容处理，但新代码不再产生。
const ADVANCE_ORDER_KINDS = new Set(["new"]);
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

class HttpError extends Error {
  constructor(statusCode, message, reason) {
    super(message);
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

function json(statusCode, data) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
    body: JSON.stringify(data),
  };
}

function parseBody(event) {
  try {
    return JSON.parse(event.body || "{}");
  } catch {
    throw new HttpError(400, accountServerCopy.requestFormatInvalid, "invalid_json");
  }
}

function nowISO(now) {
  return now().toISOString();
}

function hash(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function requireOperationId(body) {
  const operationId = typeof body.operationId === "string" ? body.operationId.trim() : "";
  if (!operationId || operationId.length > 128) {
    throw new HttpError(400, paymentServerCopy.retryIdMissing, "operation_id_required");
  }
  return operationId;
}

function requestDigest(action, payload) {
  return hash(JSON.stringify({ action, ...payload }));
}

function derivedOperationId(action, orderId) {
  return hash(`system:${action}:${orderId}`);
}

function stageOperationId(baseOperationId, stage, orderId) {
  return hash(`${baseOperationId}:${stage}:${orderId}`);
}

function plainSecretMatches(value, expected) {
  if (!value || !expected) return false;
  const actual = Buffer.from(String(value));
  const target = Buffer.from(String(expected));
  return actual.length === target.length && timingSafeEqual(actual, target);
}

function randomCode(randomBytesFn, length) {
  const bytes = randomBytesFn(length);
  return Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");
}

function makeOrderId(now, randomBytesFn) {
  const date = now().toISOString().slice(2, 10).replaceAll("-", "");
  return `MSC-${date}-${randomCode(randomBytesFn, 6)}`;
}

function makeDeterministicActivationCode(orderId, operationId, claimSecret) {
  const digest = createHmac("sha256", claimSecret)
    .update(`activation:${orderId}:${operationId}`)
    .digest();
  const code = randomCode((length) => digest.subarray(0, length), 8);
  return `MSC-${code.slice(0, 4)}-${code.slice(4)}`;
}

function requireOrderId(orderId) {
  if (typeof orderId !== "string" || !ORDER_ID_PATTERN.test(orderId)) {
    throw new HttpError(400, paymentServerCopy.badOrderId, "invalid_order_id");
  }
}

function isExpired(order, currentDate) {
  return Boolean(order?.expiresAt && new Date(order.expiresAt).getTime() <= currentDate.getTime());
}

function requireOrderOwner(order, user) {
  if (order.userId !== user.id) {
    throw new HttpError(403, paymentServerCopy.orderForbidden, "order_access_denied");
  }
}

function validateProofDataUrl(proofDataUrl) {
  if (typeof proofDataUrl !== "string") {
    throw new HttpError(400, paymentServerCopy.chooseProof, "missing_proof");
  }
  const match = proofDataUrl.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    throw new HttpError(400, paymentServerCopy.proofFormat, "invalid_proof_type");
  }
  const bytes = Buffer.from(match[2], "base64");
  if (!bytes.byteLength || bytes.byteLength > MAX_PROOF_BYTES) {
    throw new HttpError(413, paymentServerCopy.proofTooLarge, "proof_too_large");
  }
  return { bytes, contentType: `image/${match[1]}` };
}

function paymentAmount(getPaymentAmountCents) {
  const amount = Number.parseInt(String(getPaymentAmountCents() || ""), 10);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new HttpError(503, paymentServerCopy.amountUnconfigured, "payment_price_unconfigured");
  }
  return amount;
}

const SUBSCRIPTION_PLAN_KEYS = new Set(["plus", "pro", "max"]);

async function currentPlan(client, userId, now) {
  const { data, error } = await client
    .from("usage_entitlements")
    .select("unlocked,plan_key,period_ends_at,period_started_at,quota_used,used_count,model_usage,advance_granted_at,max_gift_ends_at,max_gift_queue_ends_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return { key: maxGiftPurchasesQueued(data?.max_gift_ends_at, data?.max_gift_queue_ends_at, now)
    ? "free" : effectivePlanKeyAt(data || {}, now), row: data || null };
}

// 只有全新订阅订单（paymentKind === "new"）批准时才跳过一次性激活链接直接开通；
// 升级/补充包/旧版订单用户已经有真实权限在用，不存在"卡在等激活码"的问题，
// 继续走原来的claim link流程，行为不变。这跟"这一单能不能预支"是两件事，
// 预支范围看下面的 advanceTierFor，不要混在一起判断。
function skipsClaimLinkOnApprove(order) {
  return order.paymentKind === "new" && Boolean(order.planKey);
}

// 判定这一单能不能预支：只有第一次订阅购买才可以。资格同时由三道条件保护：
//   1. 订单必须是 new 订阅；升级和补充包永远等管理员核对；
//   2. rejected_count > 0 的账号不再预支；
//   3. advance_granted_at 或 activated 历史存在时，说明账号已经完成过一次付款/预支，
//      一生只发一次，不会靠“取消再下单”重复领取。
async function advanceTierFor(client, userId, selection) {
  if (
    !ADVANCE_ORDER_KINDS.has(selection.paymentKind) ||
    !SUBSCRIPTION_PLAN_KEYS.has(selection.planKey)
  ) {
    return null;
  }
  const { data: entitlementRow, error: entitlementError } = await client
    .from("usage_entitlements")
    .select("rejected_count,advance_granted_at,max_gift_ends_at,max_gift_queue_ends_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (entitlementError) throw entitlementError;
  if (entitlementRow?.max_gift_ends_at) return null;
  if (Number(entitlementRow?.rejected_count || 0) > 0) return null;
  if (entitlementRow?.advance_granted_at) return null;

  const { data: activatedOrder, error: historyError } = await client
    .from("payment_orders")
    .select("order_id")
    .eq("user_id", userId)
    .eq("status", "activated")
    .limit(1)
    .maybeSingle();
  if (historyError) throw historyError;
  return activatedOrder ? null : "new";
}

// 订单详情页/恢复订单时，如果这笔订单领到了预支，附带告诉前端预支额度的用量，
// 方便显示"已为你开通 N 次体验额度，已用 M 次"这类文案。topup 类订单没有
// quota_limit/quota_used 这种"上限-已用"结构，只报告余额，前端按 topupKey 分开展示。
async function advanceStatusFor(client, order) {
  if (!order.advanceTier || order.status !== "pending_review" || isExpired(order, new Date())) return null;
  const isTopup = order.paymentKind === "topup";
  const { data, error } = await client
    .from("usage_entitlements")
    .select("quota_limit,quota_used,topup_balance,advance_model_access")
    .eq("user_id", order.userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const targetPlan = order.planKey ? planForKey(order.planKey) : null;
  const isFirstSubscription =
    order.advanceTier === "new" &&
    order.paymentKind === "new" &&
    targetPlan &&
    SUBSCRIPTION_PLAN_KEYS.has(targetPlan.key);
  const currentUsed = Number(data.quota_used) || 0;
  const advanceUsed = isFirstSubscription
    ? Math.max(0, currentUsed - Number(order.advanceQuotaUsed ?? currentUsed))
    : currentUsed;

  return {
    tier: order.advanceTier,
    planKey: targetPlan?.key || null,
    planLabel: targetPlan?.label || null,
    fullPlanAccess: isFirstSubscription,
    allowedModels: ["default"],
    allModels: false,
    limit: isTopup ? null : isFirstSubscription ? ADVANCE_CREDIT_TIERS.new.limit : Number(data.quota_limit) || 0,
    used: isTopup ? null : isFirstSubscription ? Math.min(advanceUsed, ADVANCE_CREDIT_TIERS.new.limit) : currentUsed,
    topupBalance: isTopup ? Number(data.topup_balance) || 0 : null,
  };
}

async function paymentSelection(client, user, body, now, getPaymentAmountCents) {
  // 补充包是一次性购买，跟当前订阅方案无关，谁都能买，可以重复购买叠加。
  if (body.topupKey) {
    const topup = topupForKey(body.topupKey);
    if (!topup) throw new HttpError(400, paymentServerCopy.badTopup, "invalid_topup");
    return { amountCents: topup.priceCents, planKey: null, topupKey: topup.key, paymentKind: "topup" };
  }

  // 保留旧版无 planKey 调用的兼容入口；新的订阅界面始终传 planKey。
  if (!body.planKey) {
    return {
      amountCents: paymentAmount(getPaymentAmountCents),
      planKey: null,
      topupKey: null,
      paymentKind: "legacy",
    };
  }

  const targetPlanKey = String(body.planKey).trim().toLowerCase();
  if (!SUBSCRIPTION_PLAN_KEYS.has(targetPlanKey)) {
    throw new HttpError(400, paymentServerCopy.badPlan, "invalid_plan");
  }
  // Plus and Pro are no longer sold, new or as an upgrade target; Max is (an upgrade from either to Max still is).
  if (!planOnSale(targetPlanKey)) {
    throw new HttpError(409, paymentServerCopy.planRetired, "plan_retired");
  }
  const paymentKind = body.paymentKind === "upgrade" ? "upgrade" : "new";
  const current = await currentPlan(client, user.id, now);
  if (current.key === "lifetime") {
    throw new HttpError(409, paymentServerCopy.alreadyLifetime, "lifetime_already_active");
  }
  if (SUBSCRIPTION_PLAN_KEYS.has(current.key)) {
    const currentPrice = planForKey(current.key).priceCents;
    const targetPrice = planForKey(targetPlanKey).priceCents;
    if (targetPrice <= currentPrice) {
      throw new HttpError(409, paymentServerCopy.noDowngrade, "invalid_upgrade");
    }
    if (paymentKind !== "upgrade") {
      throw new HttpError(409, paymentServerCopy.useUpgrade, "invalid_upgrade");
    }
  }
  let amountCents = planForKey(targetPlanKey).priceCents;

  if (paymentKind === "upgrade") {
    if (!SUBSCRIPTION_PLAN_KEYS.has(current.key) || current.key === targetPlanKey) {
      throw new HttpError(409, paymentServerCopy.upgradeNotEligible, "invalid_upgrade");
    }
    amountCents = upgradeAmountCents(current.key, targetPlanKey);
    if (!amountCents) throw new HttpError(409, paymentServerCopy.upgradeNotAllowed, "invalid_upgrade");
  }

  return { amountCents, planKey: targetPlanKey, topupKey: null, paymentKind };
}

async function advanceRequestFor(client, order) {
  const tier = await advanceTierFor(client, order.userId, {
    paymentKind: order.paymentKind,
    planKey: order.planKey,
  });
  return {
    advanceTier: tier,
    advanceQuota: tier ? ADVANCE_CREDIT_TIERS[tier]?.limit || null : null,
  };
}

async function subscriptionGrantPayload(client, order, activatedAt) {
  const targetPlan = planForKey(order.planKey);
  const { key: currentPlanKey, row: current } = await currentPlan(
    client,
    order.userId,
    new Date(activatedAt),
  );
  const currentPeriodActive =
    SUBSCRIPTION_PLAN_KEYS.has(currentPlanKey)
    && current?.period_ends_at
    && new Date(current.period_ends_at).getTime() > new Date(activatedAt).getTime();
  const { startedAt: periodStartedAt, endsAt: periodEndsAt } = grantedSubscriptionPeriod({
    paymentKind: order.paymentKind,
    activatedAt,
    orderCreatedAt: order.createdAt,
    currentPeriodActive: Boolean(currentPeriodActive),
    currentPeriodStartedAt: current?.period_started_at,
    currentPeriodEndsAt: current?.period_ends_at,
  });

  return {
    grantKind: "plan",
    grantPlanKey: targetPlan.key,
    grantQuotaLimit: targetPlan.quotaLimit,
    grantPeriodStartedAt: periodStartedAt,
    grantPeriodEndsAt: periodEndsAt,
    grantUnlocked: false,
    grantTopupAmount: null,
  };
}

async function grantPayloadForOrder(client, order, activatedAt) {
  if (order.paymentKind === "topup") {
    const topup = topupForKey(order.topupKey);
    if (!topup) throw new HttpError(409, paymentServerCopy.topupMissing, "invalid_topup");
    return {
      grantKind: "topup",
      grantPlanKey: null,
      grantQuotaLimit: null,
      grantPeriodStartedAt: null,
      grantPeriodEndsAt: null,
      grantUnlocked: false,
      grantTopupAmount: topup.quotaAmount,
    };
  }
  if (order.paymentKind === "legacy" || !order.planKey) {
    return {
      grantKind: "lifetime",
      grantPlanKey: "lifetime",
      grantQuotaLimit: null,
      grantPeriodStartedAt: null,
      grantPeriodEndsAt: null,
      grantUnlocked: true,
      grantTopupAmount: null,
    };
  }
  return subscriptionGrantPayload(client, order, activatedAt);
}

async function cleanupProof(repository, order) {
  if (!order?.proofPath || order.proofDeletedAt) return;
  try {
    await repository.deleteProof(order.proofPath);
    await repository.markPaymentProofDeleted(order.orderId);
  } catch (error) {
    try {
      await repository.recordPaymentProofCleanupFailure(order.orderId);
    } catch (metadataError) {
      console.error("[manual-payment] proof cleanup metadata failed", {
        errorName: metadataError instanceof Error ? metadataError.name : "Error",
      });
    }
    console.error("[manual-payment] proof cleanup deferred", {
      errorName: error instanceof Error ? error.name : "Error",
    });
  }
}

function claimTokenFor(order, claimSecret) {
  if (!claimSecret) throw new HttpError(503, paymentServerCopy.claimUnconfigured, "claim_secret_unconfigured");
  if (!order.reviewedAt) throw new HttpError(409, paymentServerCopy.noReviewTime, "invalid_order_state");
  const reviewedAt = new Date(order.reviewedAt);
  if (Number.isNaN(reviewedAt.getTime())) {
    throw new HttpError(409, paymentServerCopy.badReviewTime, "invalid_order_state");
  }
  // Postgres 会把同一时刻序列化成不同但等价的文本（例如 Z 与 +00:00）。
  // HMAC 必须使用统一格式，否则签发前保存的哈希与读取订单后生成的链接会不一致。
  const canonicalReviewedAt = reviewedAt.toISOString();
  return createHmac("sha256", claimSecret)
    .update(`${order.orderId}:${order.userId}:${canonicalReviewedAt}`)
    .digest("hex");
}

function publicOrder(order, claimSecret) {
  return {
    orderId: order.orderId,
    status: order.status,
    amountCents: order.amountCents,
    currency: order.currency,
    planKey: order.planKey || null,
    topupKey: order.topupKey || null,
    paymentKind: order.paymentKind || "legacy",
    ...(order.maxGiftQueued ? { maxGiftQueued: true } : {}),
    createdAt: order.createdAt,
    proofRegistered: Boolean(order.proofPath && !order.proofDeletedAt),
    proofSubmittedAt: order.proofSubmittedAt || null,
    reviewedAt: order.reviewedAt || null,
    codeIssuedAt: order.codeIssuedAt || null,
    activatedAt: order.activatedAt || null,
    expiresAt: order.expiresAt,
    rejectionReason: order.rejectionReason || "",
    claimToken: order.status === "approved" ? claimTokenFor(order, claimSecret) : null,
  };
}

// 我的页面只需要展示付款记录，不应把激活链接、凭证路径或任何鉴权材料返回给浏览器。
// 这个摘要也不复用 publicOrder，避免以后给 publicOrder 增字段时意外扩大泄露面。
function publicOrderHistory(order) {
  return {
    orderId: order.orderId,
    status: order.status,
    amountCents: order.amountCents,
    currency: order.currency,
    planKey: order.planKey || null,
    topupKey: order.topupKey || null,
    paymentKind: order.paymentKind || "legacy",
    ...(order.maxGiftQueued ? { maxGiftQueued: true } : {}),
    createdAt: order.createdAt,
    proofRegistered: Boolean(order.proofPath && !order.proofDeletedAt),
    proofSubmittedAt: order.proofSubmittedAt || null,
    reviewedAt: order.reviewedAt || null,
    activatedAt: order.activatedAt || null,
    expiresAt: order.expiresAt,
    rejectionReason: order.rejectionReason || "",
  };
}

function adminOrder(order) {
  return {
    orderId: order.orderId,
    userId: order.userId,
    status: order.status,
    amountCents: order.amountCents,
    currency: order.currency,
    planKey: order.planKey || null,
    topupKey: order.topupKey || null,
    paymentKind: order.paymentKind || "legacy",
    ...(order.maxGiftQueued ? { maxGiftQueued: true } : {}),
    createdAt: order.createdAt,
    proofSubmittedAt: order.proofSubmittedAt || null,
    reviewedAt: order.reviewedAt || null,
    codeIssuedAt: order.codeIssuedAt || null,
    activatedAt: order.activatedAt || null,
    expiresAt: order.expiresAt,
    rejectionReason: order.rejectionReason || "",
    hasProof: Boolean(order.proofPath && !order.proofDeletedAt),
    advanceTier: order.advanceTier || null,
  };
}

async function loadOrder(repository, orderId) {
  requireOrderId(orderId);
  const order = await repository.get(orderId);
  if (!order) throw new HttpError(404, paymentServerCopy.orderNotFound, "order_not_found");
  return order;
}

// 管理员后台的“直接开通订阅”复用这一段：周期接续、已用额度保留、
// 预支模型权限回收的规则必须跟人工审核通过时完全一致，不能各写一份。
export async function grantPlanAccess(client, order, activatedAt) {
  const targetPlan = planForKey(order.planKey);
  const { key: currentPlanKey, row: current } = await currentPlan(
    client,
    order.userId,
    new Date(activatedAt)
  );
  const currentPeriodActive =
    SUBSCRIPTION_PLAN_KEYS.has(currentPlanKey) &&
    current?.period_ends_at &&
    new Date(current.period_ends_at).getTime() > new Date(activatedAt).getTime();
  // 预支期间用户已经在用额度了，审核通过只是把上限从预支档位抬到套餐完整额度，
  // 中间用掉多少要原样接续，不能清零；只有真正全新、从没预支过的账号才从 0 开始。
  const hasAdvanceUsage = !currentPeriodActive && Boolean(current?.advance_granted_at);
  const preserveUsage = currentPeriodActive || hasAdvanceUsage;
  const { startedAt: periodStartedAt, endsAt: periodEndsAt } = grantedSubscriptionPeriod({
    paymentKind: order.paymentKind,
    activatedAt,
    orderCreatedAt: order.createdAt,
    currentPeriodActive: Boolean(currentPeriodActive),
    currentPeriodStartedAt: current?.period_started_at,
    currentPeriodEndsAt: current?.period_ends_at,
  });
  const quotaUsed = preserveUsage ? Number(current.quota_used ?? current.used_count ?? 0) : 0;
  const usedCount = preserveUsage ? Number(current.used_count ?? 0) : 0;
  const modelUsage = preserveUsage && current.model_usage && typeof current.model_usage === "object"
    ? current.model_usage
    : {};

  const { error } = await client.from("usage_entitlements").upsert(
    {
      user_id: order.userId,
      unlocked: false,
      free_limit: 30,
      plan_key: order.planKey,
      quota_limit: targetPlan.quotaLimit,
      quota_used: quotaUsed,
      used_count: usedCount,
      model_usage: modelUsage,
      period_started_at: periodStartedAt,
      period_ends_at: periodEndsAt,
      subscription_order_id: order.orderId,
      activated_at: activatedAt,
      activation_order_id: order.orderId,
      // 真实套餐权限已经到位，预支阶段临时开的全模型权限不用再留着——
      // 不然一个只批准到 plus 的账号会永久保留 Sonnet/Opus 权限，这是个洞。
      advance_model_access: false,
    },
    { onConflict: "user_id" }
  );
  if (error) throw error;
}

export function createManualPaymentHandler({
  getClient = getSupabaseAdminClient,
  getRepository = (client) => createSupabasePaymentRepository(client),
  requireUser = requireAuthenticatedUser,
  requireAdmin = requireAdminUser,
  getPaymentAmountCents = () => process.env.PAYMENT_AMOUNT_CENTS || "",
  getClaimSecret = () =>
    process.env.PAYMENT_TOKEN_SECRET ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    "",
  now = () => new Date(),
  randomBytesFn = randomBytes,
  getProductMode = readProductMode,
} = {}) {
  return async (event) => {
    if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

    try {
      const body = parseBody(event);
      const action = body.action;
      if (typeof action !== "string") {
        throw new HttpError(400, paymentServerCopy.actionMissing, "missing_action");
      }

      const client = getClient();
      const repository = getRepository(client);
      const claimSecret = getClaimSecret();
      let user = null;

      if (ADMIN_ACTIONS.has(action)) user = await requireAdmin(event, client);
      else if (USER_ACTIONS.has(action)) user = await requireUser(event, client);

      if (action === "submitPayment") {
        const productMode = await getProductMode(client);
        if (isAllFreeProductMode(productMode)) {
          throw new HttpError(
            409,
            paymentServerCopy.allFreeNoPurchase,
            "payments_paused"
          );
        }
        const operationId = requireOperationId(body);
        const selection = await paymentSelection(client, user, body, now(), getPaymentAmountCents);
        const existing = await repository.findActiveForUser(user.id, {
          topup: selection.paymentKind === "topup",
        });
        if (existing && ACTIVE_ORDER_STATUSES.has(existing.status) && isExpired(existing, now())) {
          await repository.expirePaymentOrder({
            operationId: stageOperationId(operationId, "expire-existing", existing.orderId),
            requestDigest: requestDigest("expire", { orderId: existing.orderId }),
            orderId: existing.orderId,
          });
        }

        const orderId = makeOrderId(now, randomBytesFn);
        const createdAt = nowISO(now);
        const expiresAt = new Date(new Date(createdAt).getTime() + ORDER_TTL_MS).toISOString();
        const createResult = await repository.createPaymentOrder({
          operationId,
          requestDigest: requestDigest("create", {
            amountCents: selection.amountCents,
            currency: "CNY",
            planKey: selection.planKey,
            topupKey: selection.topupKey,
            paymentKind: selection.paymentKind,
          }),
          orderId,
          userId: user.id,
          amountCents: selection.amountCents,
          currency: "CNY",
          planKey: selection.planKey,
          topupKey: selection.topupKey || null,
          paymentKind: selection.paymentKind,
          expiresAt,
        });

        const stableOrderId = createResult?.orderId || orderId;
        let order = await loadOrder(repository, stableOrderId);

        // Compatibility for an older client that still sends the screenshot
        // with submitPayment.  The server still executes the v2 sequence and
        // never grants advance before finalize commits.
        if (body.proofDataUrl) {
          const proof = validateProofDataUrl(body.proofDataUrl);
          await repository.uploadProof({
            userId: user.id,
            orderId: order.orderId,
            bytes: proof.bytes,
            contentType: proof.contentType,
          });
          await repository.registerPaymentProof({
            operationId: stageOperationId(operationId, "register-proof", order.orderId),
            requestDigest: requestDigest("register-proof", {
              orderId: order.orderId,
              proofDigest: hash(body.proofDataUrl),
            }),
            orderId: order.orderId,
            userId: user.id,
          });
          const advance = await advanceRequestFor(client, order);
          await repository.finalizePaymentSubmission({
            operationId: stageOperationId(operationId, "finalize", order.orderId),
            requestDigest: requestDigest("finalize", { orderId: order.orderId }),
            orderId: order.orderId,
            userId: user.id,
            ...advance,
          });
          order = await loadOrder(repository, order.orderId);
        }

        return json(201, {
          ok: true,
          order: publicOrder(order, claimSecret),
          advanceGranted: false,
          advance: await advanceStatusFor(client, order),
        });
      }

      if (action === "getAdminStatus") {
        return json(200, { ok: true, isAdmin: true });
      }

      if (action === "attachProof") {
        const operationId = requireOperationId(body);
        const order = body.orderId
          ? await loadOrder(repository, body.orderId)
          : await repository.findActiveForUser(user.id, { topup: Boolean(body.topup) });
        if (!order) throw new HttpError(404, paymentServerCopy.noOrderForProof, "order_not_found");
        requireOrderOwner(order, user);
        if (order.status !== "created") {
          throw new HttpError(409, paymentServerCopy.proofOnlyCreated, "invalid_order_state");
        }

        const proof = validateProofDataUrl(body.proofDataUrl);
        await repository.uploadProof({
          userId: user.id,
          orderId: order.orderId,
          bytes: proof.bytes,
          contentType: proof.contentType,
        });
        await repository.registerPaymentProof({
          operationId,
          requestDigest: requestDigest("register-proof", {
            orderId: order.orderId,
            proofDigest: hash(body.proofDataUrl),
          }),
          orderId: order.orderId,
          userId: user.id,
        });
        const updated = await loadOrder(repository, order.orderId);
        return json(200, {
          ok: true,
          order: publicOrder(updated, claimSecret),
          advance: null,
        });
      }

      if (action === "finalizePaymentSubmission") {
        const operationId = requireOperationId(body);
        const order = await loadOrder(repository, body.orderId);
        requireOrderOwner(order, user);
        const advance = await advanceRequestFor(client, order);
        const finalizeResult = await repository.finalizePaymentSubmission({
          operationId,
          requestDigest: requestDigest("finalize", { orderId: order.orderId }),
          orderId: order.orderId,
          userId: user.id,
          ...advance,
        });
        const updated = await loadOrder(repository, order.orderId);
        return json(200, {
          ok: true,
          order: publicOrder(updated, claimSecret),
          advanceGranted: Boolean(finalizeResult?.advanceGranted),
          advance: await advanceStatusFor(client, updated),
        });
      }

      if (action === "getMyOrder") {
        // 页面加载时用这个只读检查有没有正在进行的订单，不会创建任何记录。
        const order = await repository.findActiveForUser(user.id, { topup: Boolean(body.topup) });
        return json(200, {
          ok: true,
          order: order ? publicOrder(order, claimSecret) : null,
          advance: order ? await advanceStatusFor(client, order) : null,
        });
      }

      if (action === "getMyOrders") {
        const orders = await repository.listForUser(user.id, 50);
        return json(200, { ok: true, orders: orders.map(publicOrderHistory) });
      }

      if (action === "getStatus") {
        const order = await loadOrder(repository, body.orderId);
        requireOrderOwner(order, user);
        if (isExpired(order, now()) && ACTIVE_ORDER_STATUSES.has(order.status)) {
          await repository.expirePaymentOrder({
            operationId: derivedOperationId("expire", order.orderId),
            requestDigest: requestDigest("expire", { orderId: order.orderId }),
            orderId: order.orderId,
          });
          const expired = await loadOrder(repository, order.orderId);
          return json(200, {
            ok: true,
            order: publicOrder(expired, claimSecret),
            advance: await advanceStatusFor(client, expired),
          });
        }
        return json(200, {
          ok: true,
          order: publicOrder(order, claimSecret),
          advance: await advanceStatusFor(client, order),
        });
      }

      if (action === "cancelOrder") {
        const operationId = requireOperationId(body);
        // 不传 orderId 时默认取消当前用户对应分组（订阅/补充包）里正在进行的
        // 那一笔，方便前端在"你有一笔订单正在核对中"提示旁边直接放取消按钮。
        const order = body.orderId
          ? await loadOrder(repository, body.orderId)
          : await repository.findActiveForUser(user.id, { topup: Boolean(body.topup) });
        if (!order) throw new HttpError(404, paymentServerCopy.noOrderToCancel, "order_not_found");
        requireOrderOwner(order, user);
        if (!["created", "pending_review"].includes(order.status)) {
          throw new HttpError(409, paymentServerCopy.cannotCancel, "invalid_order_state");
        }
        await repository.cancelPaymentOrder({
          operationId,
          requestDigest: requestDigest("cancel", { orderId: order.orderId }),
          orderId: order.orderId,
          userId: user.id,
        });
        const updated = await loadOrder(repository, order.orderId);
        return json(200, { ok: true, order: publicOrder(updated, claimSecret) });
      }

      if (action === "redeemClaim") {
        const operationId = requireOperationId(body);
        const order = await loadOrder(repository, body.orderId);
        const expectedToken = claimTokenFor(order, claimSecret);
        if (!plainSecretMatches(body.claimToken, expectedToken)) {
          throw new HttpError(403, paymentServerCopy.claimInvalid, "invalid_claim");
        }
        if (order.status === "approved" && isExpired(order, now())) {
          throw new HttpError(410, paymentServerCopy.claimExpired, "order_expired");
        }

        const activationCode = makeDeterministicActivationCode(
          order.orderId,
          operationId,
          claimSecret,
        );
        await repository.redeemPaymentClaim({
          operationId,
          requestDigest: requestDigest("redeem-claim", {
            orderId: order.orderId,
            claimTokenHash: hash(body.claimToken),
          }),
          orderId: order.orderId,
          claimTokenHash: hash(body.claimToken),
          activationCodeHash: hash(activationCode),
        });
        return json(200, { ok: true, orderId: order.orderId, activationCode });
      }

      if (action === "activate") {
        const operationId = requireOperationId(body);
        const order = await loadOrder(repository, body.orderId);
        requireOrderOwner(order, user);
        const activationCode = String(body.activationCode || "").trim().toUpperCase();
        const grantPayload = await grantPayloadForOrder(client, order, nowISO(now));
        await repository.activatePaymentOrder({
          operationId,
          requestDigest: requestDigest("activate", {
            orderId: order.orderId,
            activationCodeHash: hash(activationCode),
          }),
          orderId: order.orderId,
          userId: user.id,
          activationCodeHash: hash(activationCode),
          ...grantPayload,
        });
        if (order.paymentKind === "topup") {
          const topup = topupForKey(order.topupKey);
          if (topup) {
            const { error: topupTrackingError } = await client.rpc("note_topup_grant", {
              p_order_id: order.orderId,
              p_target_user_id: order.userId,
              p_amount: topup.quotaAmount,
            });
            if (topupTrackingError) throw topupTrackingError;
          }
        }
        const updated = await loadOrder(repository, order.orderId);
        await cleanupProof(repository, updated);
        const isTopupOrder = updated.paymentKind === "topup";
        const isSubscriptionOrder = !isTopupOrder && Boolean(updated.planKey && updated.paymentKind !== "legacy");
        const responseExtras = {
          unlocked: !isSubscriptionOrder && !isTopupOrder,
          planKey: isTopupOrder ? null : updated.planKey || "lifetime",
          topupKey: isTopupOrder ? updated.topupKey || null : null,
        };
        return json(200, {
          ok: true,
          ...responseExtras,
          order: publicOrder(updated, claimSecret),
        });
      }

      if (action === "listOrders") {
        const orders = await repository.listRecent(200);
        return json(200, { ok: true, orders: orders.map(adminOrder) });
      }

      if (action === "getProof") {
        const order = await loadOrder(repository, body.orderId);
        if (!order.proofPath || order.proofDeletedAt) {
          throw new HttpError(404, paymentServerCopy.proofNotFound, "proof_not_found");
        }
        const proofUrl = await repository.createProofUrl(order.proofPath);
        return json(200, { ok: true, proofUrl });
      }

      if (action === "approve") {
        const operationId = requireOperationId(body);
        const order = await loadOrder(repository, body.orderId);
        const reviewedAt = nowISO(now);
        const directActivate = skipsClaimLinkOnApprove(order);
        const grantPayload = directActivate
          ? await subscriptionGrantPayload(client, order, reviewedAt)
          : {};
        const claimToken = directActivate
          ? null
          : claimTokenFor({ ...order, reviewedAt }, claimSecret);
        await repository.approvePaymentOrder({
          operationId,
          requestDigest: requestDigest("approve", {
            orderId: order.orderId,
            directActivate,
          }),
          orderId: order.orderId,
          adminId: user.id,
          reviewedAt,
          directActivate,
          claimTokenHash: claimToken ? hash(claimToken) : null,
          ...grantPayload,
        });
        const updated = await loadOrder(repository, order.orderId);
        if (updated.status === "activated") await cleanupProof(repository, updated);
        return json(200, { ok: true, order: adminOrder(updated) });
      }

      if (action === "reject") {
        const operationId = requireOperationId(body);
        const order = await loadOrder(repository, body.orderId);
        const reason = String(
          body.reason || paymentServerCopy.proofUnconfirmed
        ).slice(0, 120);
        await repository.rejectPaymentOrder({
          operationId,
          requestDigest: requestDigest("reject", { orderId: order.orderId, reason }),
          orderId: order.orderId,
          adminId: user.id,
          reason,
        });
        const updated = await loadOrder(repository, order.orderId);
        return json(200, { ok: true, order: adminOrder(updated) });
      }

      if (action === "resetClaim") {
        const operationId = requireOperationId(body);
        const order = await loadOrder(repository, body.orderId);
        const reviewedAt = nowISO(now);
        const claimToken = claimTokenFor({ ...order, reviewedAt }, claimSecret);
        await repository.resetPaymentClaim({
          operationId,
          requestDigest: requestDigest("reset-claim", { orderId: order.orderId }),
          orderId: order.orderId,
          adminId: user.id,
          reviewedAt,
          claimTokenHash: hash(claimToken),
        });
        const updated = await loadOrder(repository, order.orderId);
        return json(200, { ok: true, order: adminOrder(updated) });
      }

      throw new HttpError(400, paymentServerCopy.unknownAction, "unknown_action");
    } catch (error) {
      if (!error.statusCode) console.error("[manual-payment]", error);
      const migrationError = /plan_key|payment_kind|period_ends_at|quota_used|topup_key|topup_balance|grant_topup_balance|advance_granted_at|rejected_count|advance_tier|advance_baseline|advance_quota_used|advance_model_unlocked|advance_model_access|self_cancel_advance_count|order_group|closed_reason|proof_delete_due_at|proof_delete_attempts|advance_reverted_at|payment_orders|payment_operations|entitlement_grants|create_payment_order|register_payment_proof|finalize_payment_submission|operation_id|schema cache/i.test(
        error.message || ""
      );
      return json(error.statusCode || 500, {
        error: migrationError
          ? usageServerCopy.quotaMigrationPending
          // An unrecognised database failure shows a readable message, not the internal code.
          : error.statusCode && error.reason !== "payment_rpc_failed"
            ? error.message
            : paymentServerCopy.serverBusy,
        reason: migrationError ? "database_migration_required" : error.reason || "internal_error",
      });
    }
  };
}

export const handler = createManualPaymentHandler();
