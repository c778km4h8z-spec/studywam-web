import test from "node:test";
import assert from "node:assert/strict";
import { createManualPaymentHandler } from "../cloudflare/compat/manual-payment.js";
import { MemoryPaymentRepository } from "./support-memory-payment-repository.js";

// Supabase 的查询构造器每一步都返回自身，末端（maybeSingle / await）才真正取值。
// 预支额度上线后 manual-payment 会走 select/update/upsert 好几种链，测试里统一用
// 这个假构造器顶住，避免每个用例各写一份。
function chain(result) {
  const builder = {
    select: () => builder,
    eq: () => builder,
    is: () => builder,
    not: () => builder,
    limit: () => builder,
    maybeSingle: async () => result,
    single: async () => result,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return builder;
}

function authError(statusCode, message, reason) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.reason = reason;
  return error;
}

function tokenOf(event) {
  return String(event.headers?.authorization || "").replace(/^Bearer /, "");
}

let operationSequence = 0;
function request(action, body = {}, token = "") {
  const writeActions = new Set([
    "submitPayment",
    "attachProof",
    "finalizePaymentSubmission",
    "cancelOrder",
    "activate",
    "approve",
    "reject",
    "resetClaim",
    "redeemClaim",
  ]);
  const payload = {
    action,
    ...(writeActions.has(action) && !body.operationId
      ? { operationId: `test-operation-${++operationSequence}` }
      : {}),
    ...body,
  };
  return {
    httpMethod: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: JSON.stringify(payload),
  };
}

function bodyOf(response) {
  return JSON.parse(response.body);
}

function createTestManualPaymentHandler(options) {
  return createManualPaymentHandler({
    getProductMode: async () => "subscriptions",
    ...options,
  });
}

test("账号订单可跨设备恢复，且只有管理员确认后才能签发并激活", async () => {
  const entitlements = new Map();
  const repository = new MemoryPaymentRepository({ entitlements });
  const client = {
    from(table) {
      assert.equal(table, "usage_entitlements");
      return {
        upsert: async (row) => {
          entitlements.set(row.user_id, { ...(entitlements.get(row.user_id) || {}), ...row });
          return { error: null };
        },
      };
    },
  };
  const users = {
    "user-token": { id: "11111111-1111-4111-8111-111111111111" },
    "other-token": { id: "22222222-2222-4222-8222-222222222222" },
    "admin-token": { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
  };
  const requireUser = async (event) => {
    const user = users[tokenOf(event)];
    if (!user) throw authError(401, "请先登录账号", "auth_required");
    return user;
  };
  const requireAdmin = async (event) => {
    if (tokenOf(event) !== "admin-token") {
      throw authError(403, "这个账号没有付款审核权限", "admin_required");
    }
    return users["admin-token"];
  };
  const now = () => new Date("2026-08-30T08:00:00.000Z");
  const handler = createTestManualPaymentHandler({
    getClient: () => client,
    getRepository: () => repository,
    requireUser,
    requireAdmin,
    getPaymentAmountCents: () => "9900",
    getClaimSecret: () => "test-claim-secret-that-is-long-enough",
    now,
  });

  const noSession = await handler(request("submitPayment"));
  assert.equal(noSession.statusCode, 401);

  // v2：点「我已付款」只建立订单；凭证登记和提交审核是后续两个明确阶段。
  const proofDataUrl = `data:image/jpeg;base64,${Buffer.from("proof").toString("base64")}`;
  const createdResponse = await handler(request("submitPayment", { proofDataUrl }, "user-token"));
  assert.equal(createdResponse.statusCode, 201, createdResponse.body);
  const created = bodyOf(createdResponse);
  assert.match(created.order.orderId, /^MSC-260830-[A-Z2-9]{6}$/);
  assert.equal(created.order.amountCents, 9900);
  assert.equal(created.order.status, "pending_review");

  const adminStatus = await handler(request("getAdminStatus", {}, "admin-token"));
  assert.equal(adminStatus.statusCode, 200);
  assert.equal(bodyOf(adminStatus).isAdmin, true);
  const deniedAdminStatus = await handler(request("getAdminStatus", {}, "user-token"));
  assert.equal(deniedAdminStatus.statusCode, 403);

  const historyResponse = await handler(request("getMyOrders", {}, "user-token"));
  assert.equal(historyResponse.statusCode, 200);
  const historyOrder = bodyOf(historyResponse).orders[0];
  assert.equal(historyOrder.orderId, created.order.orderId);
  assert.equal("userId" in historyOrder, false);
  assert.equal("claimToken" in historyOrder, false);
  assert.equal("proofPath" in historyOrder, false);

  // 不依赖浏览器 deviceId 或 localStorage；换设备打开是只读查询就能恢复，
  // 而且这一步不会再凭空创建订单。
  const restoredResponse = await handler(request("getMyOrder", {}, "user-token"));
  assert.equal(restoredResponse.statusCode, 200);
  assert.equal(bodyOf(restoredResponse).order.orderId, created.order.orderId);

  // 已经在核对中的订单不能被再点一次「我已付款」顶掉重开。
  const duplicate = await handler(request("submitPayment", {}, "user-token"));
  assert.equal(duplicate.statusCode, 409);
  assert.equal(bodyOf(duplicate).reason, "pending_order_exists");

  const otherUserStatus = await handler(
    request("getStatus", { orderId: created.order.orderId }, "other-token")
  );
  assert.equal(otherUserStatus.statusCode, 403);

  const deniedList = await handler(request("listOrders", {}, "user-token"));
  assert.equal(deniedList.statusCode, 403);

  const proofResponse = await handler(
    request("getProof", { orderId: created.order.orderId }, "admin-token")
  );
  assert.equal(proofResponse.statusCode, 200);
  assert.match(bodyOf(proofResponse).proofUrl, /^https:\/\/proof\.test\//);

  const approvedResponse = await handler(
    request("approve", { orderId: created.order.orderId }, "admin-token")
  );
  assert.equal(bodyOf(approvedResponse).order.status, "approved");

  const statusResponse = await handler(
    request("getStatus", { orderId: created.order.orderId }, "user-token")
  );
  const approved = bodyOf(statusResponse).order;
  assert.equal(approved.status, "approved");
  assert.match(approved.claimToken, /^[a-f0-9]{64}$/);

  const claimResponse = await handler(
    request("redeemClaim", { orderId: created.order.orderId, claimToken: approved.claimToken })
  );
  const claim = bodyOf(claimResponse);
  assert.match(claim.activationCode, /^MSC-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

  const repeatedClaim = await handler(
    request("redeemClaim", { orderId: created.order.orderId, claimToken: approved.claimToken })
  );
  assert.equal(repeatedClaim.statusCode, 410);

  // 已经取过码后，管理员重新签发链接；数据库时间格式变化后新链接仍应可兑换。
  const resetClaimResponse = await handler(
    request("resetClaim", { orderId: created.order.orderId }, "admin-token")
  );
  assert.equal(bodyOf(resetClaimResponse).order.status, "approved");

  const reissuedStatusResponse = await handler(
    request("getStatus", { orderId: created.order.orderId }, "user-token")
  );
  const reissuedOrder = bodyOf(reissuedStatusResponse).order;
  assert.match(reissuedOrder.claimToken, /^[a-f0-9]{64}$/);

  const reissuedClaimResponse = await handler(
    request("redeemClaim", {
      orderId: created.order.orderId,
      claimToken: reissuedOrder.claimToken,
    })
  );
  const reissuedClaim = bodyOf(reissuedClaimResponse);
  assert.match(reissuedClaim.activationCode, /^MSC-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

  const wrongCode = await handler(
    request(
      "activate",
      { orderId: created.order.orderId, activationCode: "MSC-WRNG-CODE" },
      "user-token"
    )
  );
  assert.equal(wrongCode.statusCode, 400);

  const activatedResponse = await handler(
    request(
      "activate",
      { orderId: created.order.orderId, activationCode: reissuedClaim.activationCode },
      "user-token"
    )
  );
  assert.equal(bodyOf(activatedResponse).unlocked, true);
  assert.equal(entitlements.get(users["user-token"].id).unlocked, true);
  assert.equal(
    entitlements.get(users["user-token"].id).activation_order_id,
    created.order.orderId
  );
  assert.equal(repository.proofs.size, 0);
});

test("创建订单响应丢失后用同一操作编号重试会返回原订单", async () => {
  const repository = new MemoryPaymentRepository();
  const user = { id: "11111111-1111-4111-8111-111111111111" };
  const handler = createTestManualPaymentHandler({
    getClient: () => ({}),
    getRepository: () => repository,
    requireUser: async () => user,
    getPaymentAmountCents: () => "990",
    getClaimSecret: () => "test-claim-secret-that-is-long-enough",
    now: () => new Date("2026-08-30T08:00:00.000Z"),
  });

  const first = await handler(
    request("submitPayment", { operationId: "lost-response-operation" }, "user-token")
  );
  const second = await handler(
    request("submitPayment", { operationId: "lost-response-operation" }, "user-token")
  );
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(second.statusCode, 201, second.body);
  assert.equal(bodyOf(second).order.orderId, bodyOf(first).order.orderId);
  assert.equal(repository.orders.size, 1);
});

// v2：建单、登记凭证、最终提交审核彼此分开；登记凭证不会提前改变审核状态。
test("订单可以先登记付款截图，再明确提交审核", async () => {
  const repository = new MemoryPaymentRepository();
  const user = { id: "11111111-1111-4111-8111-111111111111" };
  const handler = createTestManualPaymentHandler({
    getClient: () => ({}),
    getRepository: () => repository,
    requireUser: async () => user,
    requireAdmin: async () => ({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }),
    getPaymentAmountCents: () => "990",
    getClaimSecret: () => "test-claim-secret-that-is-long-enough",
    now: () => new Date("2026-08-30T08:00:00.000Z"),
  });

  // 先建立订单，但还没有提交审核。
  const created = bodyOf(await handler(request("submitPayment", {}, "user-token"))).order;
  assert.equal(created.status, "created");
  assert.equal(created.proofSubmittedAt, null);

  const proofDataUrl = `data:image/jpeg;base64,${Buffer.from("proof").toString("base64")}`;
  const attached = await handler(
    request("attachProof", { orderId: created.orderId, proofDataUrl }, "user-token")
  );
  assert.equal(attached.statusCode, 200, attached.body);
  const updated = bodyOf(attached).order;
  assert.equal(updated.orderId, created.orderId, "补传不该另开一笔订单");
  assert.equal(updated.status, "created");
  assert.equal(updated.proofSubmittedAt, null, "登记凭证不等于提交审核");
  assert.equal(repository.proofs.size, 1);

  // 不传 orderId 也能补到自己当前这笔，前端不用先去查订单号
  const again = await handler(request("attachProof", { proofDataUrl }, "user-token"));
  assert.equal(again.statusCode, 200, again.body);
  assert.equal(repository.proofs.size, 1, "重复上传应覆盖同一张，不是越堆越多");

  const finalized = await handler(
    request("finalizePaymentSubmission", { orderId: created.orderId }, "user-token")
  );
  assert.equal(finalized.statusCode, 200, finalized.body);
  assert.equal(bodyOf(finalized).order.status, "pending_review");
  assert.ok(bodyOf(finalized).order.proofSubmittedAt, "最终提交之后才记录审核提交时间");
});

test("补传凭证只认自己的订单，也不能补到已经审核完的订单上", async () => {
  const repository = new MemoryPaymentRepository();
  const users = {
    "user-token": { id: "11111111-1111-4111-8111-111111111111" },
    "other-token": { id: "22222222-2222-4222-8222-222222222222" },
  };
  const handler = createTestManualPaymentHandler({
    getClient: () => ({}),
    getRepository: () => repository,
    requireUser: async (event) => users[tokenOf(event)],
    requireAdmin: async () => ({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }),
    getPaymentAmountCents: () => "990",
    getClaimSecret: () => "test-claim-secret-that-is-long-enough",
    now: () => new Date("2026-08-30T08:00:00.000Z"),
  });

  const proofDataUrl = `data:image/jpeg;base64,${Buffer.from("proof").toString("base64")}`;
  const created = bodyOf(await handler(request("submitPayment", {}, "user-token"))).order;

  const otherUser = await handler(
    request("attachProof", { orderId: created.orderId, proofDataUrl }, "other-token")
  );
  assert.equal(otherUser.statusCode, 403);

  await handler(request("attachProof", { orderId: created.orderId, proofDataUrl }, "user-token"));
  await handler(
    request("finalizePaymentSubmission", { orderId: created.orderId }, "user-token")
  );
  await handler(request("approve", { orderId: created.orderId }, "admin-token"));
  const tooLate = await handler(
    request("attachProof", { orderId: created.orderId, proofDataUrl }, "user-token")
  );
  assert.equal(tooLate.statusCode, 409);
  assert.equal(bodyOf(tooLate).reason, "invalid_order_state");
});

// 新规则是一生只发一次预支：点错了马上取消可以回收临时上限，但不会增加
// self_cancel_advance_count，也不会改变“已经领过一次”的标记。
test("预支额度一次没用就取消，不计入自助取消次数", async () => {
  const repositoryEntitlements = new Map();
  const repository = new MemoryPaymentRepository({ entitlements: repositoryEntitlements });
  const user = { id: "11111111-1111-4111-8111-111111111111" };
  let entitlement = {
    plan_key: "free",
    quota_limit: 3,
    quota_used: 2,
    topup_balance: 0,
    rejected_count: 0,
    self_cancel_advance_count: 0,
  };
  repositoryEntitlements.set(user.id, entitlement);
  const updates = [];
  const client = {
    from(table) {
      if (table === "payment_orders") return chain({ data: null, error: null });
      assert.equal(table, "usage_entitlements");
      return {
        ...chain({ data: entitlement, error: null }),
        upsert: async () => ({ error: null }),
        update: (values) => {
          updates.push(values);
          entitlement = { ...entitlement, ...values };
          return chain({ data: { user_id: user.id }, error: null });
        },
      };
    },
  };
  const handler = createTestManualPaymentHandler({
    getClient: () => client,
    getRepository: () => repository,
    requireUser: async () => user,
    getPaymentAmountCents: () => "990",
    getClaimSecret: () => "test-claim-secret-that-is-long-enough",
    now: () => new Date("2026-08-30T08:00:00.000Z"),
  });

  const created = bodyOf(
    await handler(request("submitPayment", { planKey: "max", paymentKind: "new" }, "user-token"))
  );
  assert.equal(created.advanceGranted, false, "建单阶段不能提前发放预支额度");
  await handler(
    request("attachProof", {
      orderId: created.order.orderId,
      proofDataUrl: `data:image/jpeg;base64,${Buffer.from("proof").toString("base64")}`,
    }, "user-token")
  );
  const finalized = bodyOf(
    await handler(
      request("finalizePaymentSubmission", { orderId: created.order.orderId }, "user-token")
    )
  );
  assert.equal(finalized.advanceGranted, true);
  // 发放时把当时的 quota_used 记进订单，取消时才有得比
  assert.equal(repository.orders.get(created.order.orderId).advanceQuotaUsed, 2);

  // 一次都没再用（quota_used 还是 2）就取消
  const cancelled = await handler(request("cancelOrder", {}, "user-token"));
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.ok(
    !updates.some((values) => "self_cancel_advance_count" in values),
    "没消耗过预支就取消，不该记进自助取消次数"
  );
  assert.ok(
    !updates.some((values) => "rejected_count" in values),
    "更不该动 rejected_count"
  );
});

test("首次预支取消后不会再次领取，且不再维护旧套利计数", async () => {
  const repositoryEntitlements = new Map();
  const repository = new MemoryPaymentRepository({ entitlements: repositoryEntitlements });
  const user = { id: "11111111-1111-4111-8111-111111111111" };
  let entitlement = {
    plan_key: "free",
    quota_limit: 3,
    quota_used: 2,
    topup_balance: 0,
    rejected_count: 0,
    self_cancel_advance_count: 0,
  };
  repositoryEntitlements.set(user.id, entitlement);
  const updates = [];
  const client = {
    from(table) {
      if (table === "payment_orders") return chain({ data: null, error: null });
      assert.equal(table, "usage_entitlements");
      return {
        ...chain({ data: entitlement, error: null }),
        upsert: async () => ({ error: null }),
        update: (values) => {
          updates.push(values);
          entitlement = { ...entitlement, ...values };
          return chain({ data: { user_id: user.id }, error: null });
        },
      };
    },
  };
  const handler = createTestManualPaymentHandler({
    getClient: () => client,
    getRepository: () => repository,
    requireUser: async () => user,
    getPaymentAmountCents: () => "990",
    getClaimSecret: () => "test-claim-secret-that-is-long-enough",
    now: () => new Date("2026-08-30T08:00:00.000Z"),
  });

  const created = bodyOf(
    await handler(request("submitPayment", { planKey: "max", paymentKind: "new" }, "user-token"))
  ).order;
  await handler(
    request("attachProof", {
      orderId: created.orderId,
      proofDataUrl: `data:image/jpeg;base64,${Buffer.from("proof").toString("base64")}`,
    }, "user-token")
  );
  await handler(
    request("finalizePaymentSubmission", { orderId: created.orderId }, "user-token")
  );
  // 模拟用户真的拿预支额度问了几道题
  Object.assign(entitlement, { quota_used: 6 });

  await handler(request("cancelOrder", {}, "user-token"));
  assert.equal(Boolean(entitlement.advance_granted_at), true, "取消不能清除一生一次标记");
  assert.equal(entitlement.quota_limit, 3, "取消后应收回尚未正式生效的临时上限");
  assert.equal(
    updates.some((values) => "self_cancel_advance_count" in values),
    false,
    "新规则不再靠自助取消次数判断资格"
  );

  const second = bodyOf(
    await handler(request("submitPayment", { planKey: "max", paymentKind: "new" }, "user-token"))
  );
  assert.equal(second.advanceGranted, false, "同一账号第二次新订阅不能再次预支");
  assert.equal(second.advance, null);
});

test("未配置真实付款金额时拒绝创建订单", async () => {
  const handler = createTestManualPaymentHandler({
    getClient: () => ({}),
    getRepository: () => new MemoryPaymentRepository(),
    requireUser: async () => ({ id: "11111111-1111-4111-8111-111111111111" }),
    getPaymentAmountCents: () => "",
    getClaimSecret: () => "test-secret",
  });

  const response = await handler(request("submitPayment", {}, "user-token"));
  assert.equal(response.statusCode, 503);
  assert.equal(bodyOf(response).reason, "payment_price_unconfigured");
});

test("被退回的订单仍能在历史记录中按同一账号查看", async () => {
  const repository = new MemoryPaymentRepository();
  const users = {
    user: { id: "11111111-1111-4111-8111-111111111111" },
    admin: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
  };
  const handler = createTestManualPaymentHandler({
    getClient: () => ({}),
    getRepository: () => repository,
    requireUser: async () => users.user,
    requireAdmin: async () => users.admin,
    getPaymentAmountCents: () => "990",
    getClaimSecret: () => "test-claim-secret",
    now: () => new Date("2026-08-30T08:00:00.000Z"),
  });

  const proofDataUrl = `data:image/jpeg;base64,${Buffer.from("proof").toString("base64")}`;
  const created = bodyOf(await handler(request("submitPayment", { proofDataUrl }, "user-token"))).order;
  await handler(request("reject", { orderId: created.orderId, reason: "截图不清楚" }, "admin-token"));

  const active = bodyOf(await handler(request("getMyOrder", {}, "user-token"))).order;
  assert.equal(active, null, "退回单不应继续占用当前活动订单槽位");
  const history = bodyOf(await handler(request("getMyOrders", {}, "user-token"))).orders;
  const restored = history.find((item) => item.orderId === created.orderId);
  assert.equal(restored.status, "rejected");
  assert.equal(restored.rejectionReason, "截图不清楚");
});

test("订阅订单使用服务器定价，并按当前方案收取升级补差价", async () => {
  const repository = new MemoryPaymentRepository();
  const user = { id: "11111111-1111-4111-8111-111111111111" };
  let entitlement = {
    unlocked: false,
    plan_key: "free",
    period_ends_at: null,
    period_started_at: null,
    quota_used: 0,
    used_count: 0,
    model_usage: {},
  };
  const client = {
    from(table) {
      // 预支资格要查"这个账号有没有成功付过款"，这里固定成没有（新用户档）。
      if (table === "payment_orders") return chain({ data: null, error: null });
      assert.equal(table, "usage_entitlements");
      return {
        ...chain({ data: entitlement, error: null }),
        upsert: async () => ({ error: null }),
        update: () => chain({ data: { user_id: user.id }, error: null }),
      };
    },
  };
  const handler = createTestManualPaymentHandler({
    getClient: () => client,
    getRepository: () => repository,
    requireUser: async () => user,
    getPaymentAmountCents: () => "999999",
    getClaimSecret: () => "test-claim-secret-that-is-long-enough",
    now: () => new Date("2026-08-30T08:00:00.000Z"),
    randomBytesFn: (length) => Buffer.alloc(length, 1),
  });

  // Plus and Pro are no longer sold (2026-10-17): new orders are for Max only.
  for (const planKey of ["plus", "pro"]) {
    const retired = await handler(request("submitPayment", { planKey, paymentKind: "new" }, "user-token"));
    assert.equal(retired.statusCode, 409, retired.body);
    assert.equal(bodyOf(retired).reason, "plan_retired");
  }
  const fresh = bodyOf(await handler(request("submitPayment", { planKey: "max", paymentKind: "new" }, "user-token")));
  assert.equal(fresh.order.amountCents, 4990);
  assert.equal(fresh.order.planKey, "max");
  assert.equal(fresh.order.paymentKind, "new");

  // 一个账号同时只能有一笔在核对中的订阅订单，换套餐前要先自己取消。
  await handler(request("cancelOrder", {}, "user-token"));

  // A Plus holder keeps the plan until it ends; upgrading goes to Max only, for the difference.
  entitlement = {
    ...entitlement,
    plan_key: "plus",
    period_ends_at: "2026-09-30T08:00:00.000Z",
  };
  const toPro = await handler(request("submitPayment", { planKey: "pro", paymentKind: "upgrade" }, "user-token"));
  assert.equal(toPro.statusCode, 409, toPro.body);
  const fromPlus = bodyOf(await handler(request("submitPayment", { planKey: "max", paymentKind: "upgrade" }, "user-token")));
  assert.equal(fromPlus.order.amountCents, 4000);
  assert.equal(fromPlus.order.planKey, "max");
  assert.equal(fromPlus.order.paymentKind, "upgrade");

  await handler(request("cancelOrder", {}, "user-token"));

  entitlement = {
    ...entitlement,
    plan_key: "pro",
  };
  const max = bodyOf(await handler(request("submitPayment", { planKey: "max", paymentKind: "upgrade" }, "user-token")));
  assert.equal(max.order.amountCents, 3000);
  assert.equal(max.order.planKey, "max");
});

test("首次订阅周期从审核通过（权益生效）起算固定 30 天，审核等待不算在内，也不按自然月", async () => {
  let clock = new Date("2026-08-31T23:30:00.000Z");
  const repositoryEntitlements = new Map();
  const repository = new MemoryPaymentRepository({
    entitlements: repositoryEntitlements,
    now: () => new Date(clock),
  });
  const user = { id: "33333333-3333-4333-8333-333333333333" };
  let entitlement = {
    unlocked: false,
    plan_key: "free",
    quota_limit: 3,
    quota_used: 0,
    used_count: 0,
    model_usage: {},
    period_started_at: null,
    period_ends_at: null,
    rejected_count: 0,
    // 这个账号已用过一次预支资格，本用例只验证周期锚点，不重复覆盖预支流程。
    advance_granted_at: "2026-08-01T00:00:00.000Z",
  };
  repositoryEntitlements.set(user.id, entitlement);
  const client = {
    from(table) {
      if (table === "payment_orders") return chain({ data: null, error: null });
      assert.equal(table, "usage_entitlements");
      const builder = {
        ...chain({ data: entitlement, error: null }),
        upsert: async (row) => {
          entitlement = { ...entitlement, ...row };
          return { error: null };
        },
        update: (values) => {
          entitlement = { ...entitlement, ...values };
          return chain({ data: { user_id: user.id }, error: null });
        },
      };
      return builder;
    },
  };
  const handler = createTestManualPaymentHandler({
    getClient: () => client,
    getRepository: () => repository,
    requireUser: async () => user,
    requireAdmin: async () => ({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }),
    getPaymentAmountCents: () => "990",
    getClaimSecret: () => "test-claim-secret-that-is-long-enough",
    now: () => new Date(clock),
    randomBytesFn: (length) => Buffer.alloc(length, 1),
  });

  const created = bodyOf(
    await handler(request("submitPayment", { planKey: "max", paymentKind: "new" }, "user-token"))
  ).order;
  assert.equal(created.createdAt, "2026-08-31T23:30:00.000Z");

  await handler(
    request("attachProof", {
      orderId: created.orderId,
      proofDataUrl: `data:image/jpeg;base64,${Buffer.from("proof").toString("base64")}`,
    }, "user-token")
  );
  await handler(
    request("finalizePaymentSubmission", { orderId: created.orderId }, "user-token")
  );

  clock = new Date("2026-09-03T12:00:00.000Z");
  const approved = await handler(request("approve", { orderId: created.orderId }, "admin-token"));
  assert.equal(approved.statusCode, 200, approved.body);
  assert.equal(bodyOf(approved).order.status, "activated");

  assert.equal(entitlement.period_started_at, "2026-09-03T12:00:00.000Z");
  assert.equal(entitlement.period_ends_at, "2026-10-03T12:00:00.000Z");
});
