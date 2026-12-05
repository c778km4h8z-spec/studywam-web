function error(statusCode, reason, message = reason) {
  const result = new Error(message);
  result.statusCode = statusCode;
  result.reason = reason;
  return result;
}

function clone(value) {
  return value == null ? value : structuredClone(value);
}

export class MemoryPaymentRepository {
  constructor({ now = () => new Date(), entitlements = new Map(), adminIds = new Set() } = {}) {
    this.now = now;
    this.orders = new Map();
    this.proofs = new Map();
    this.operations = new Map();
    this.entitlements = entitlements;
    this.adminIds = adminIds;
    this.grants = new Set();
  }

  currentEntitlement(userId) {
    if (!this.entitlements.has(userId)) {
      this.entitlements.set(userId, {
        plan_key: "free",
        free_limit: 11,
        quota_limit: 11,
        quota_used: 0,
        used_count: 0,
        model_usage: {},
        rejected_count: 0,
        advance_granted_at: null,
        topup_balance: 0,
      });
    }
    return this.entitlements.get(userId);
  }

  replay(operationId, userId, action, requestDigest) {
    const previous = this.operations.get(operationId);
    if (!previous) return null;
    if (
      previous.userId !== userId
      || previous.action !== action
      || previous.requestDigest !== requestDigest
    ) {
      throw error(409, "operation_id_reused");
    }
    return { ...clone(previous.result), replayed: true };
  }

  record(operationId, userId, action, requestDigest, result) {
    this.operations.set(operationId, {
      userId,
      action,
      requestDigest,
      result: clone(result),
    });
    return clone(result);
  }

  groupFor(order) {
    return order.paymentKind === "topup" ? "topup" : "subscription";
  }

  async findActiveForUser(userId, { topup = false } = {}) {
    const group = topup ? "topup" : "subscription";
    return [...this.orders.values()]
      .filter((order) => order.userId === userId)
      .filter((order) => this.groupFor(order) === group)
      .filter((order) => ["created", "pending_review", "approved", "code_issued"].includes(order.status))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;
  }

  async createPaymentOrder(input) {
    const replayed = this.replay(input.operationId, input.userId, "create", input.requestDigest);
    if (replayed) return replayed;
    const existing = await this.findActiveForUser(input.userId, { topup: input.paymentKind === "topup" });
    if (existing) throw error(409, "pending_order_exists");
    const order = {
      orderId: input.orderId,
      userId: input.userId,
      status: "created",
      amountCents: input.amountCents,
      currency: input.currency,
      planKey: input.planKey || null,
      topupKey: input.topupKey || null,
      paymentKind: input.paymentKind,
      createdAt: this.now().toISOString(),
      updatedAt: this.now().toISOString(),
      proofPath: null,
      proofSubmittedAt: null,
      reviewedAt: null,
      reviewedBy: null,
      codeIssuedAt: null,
      activatedAt: null,
      proofDeletedAt: null,
      proofDeleteAttempts: 0,
      expiresAt: input.expiresAt,
      rejectionReason: "",
      claimTokenHash: null,
      activationCodeHash: null,
      advanceTier: null,
      advanceBaseline: null,
      advanceQuotaUsed: null,
      advanceModelUnlocked: false,
      advanceRevertedAt: null,
      closedReason: null,
    };
    this.orders.set(order.orderId, order);
    return this.record(input.operationId, input.userId, "create", input.requestDigest, {
      orderId: order.orderId,
      status: order.status,
      advanceGranted: false,
    });
  }

  async registerPaymentProof(input) {
    const replayed = this.replay(input.operationId, input.userId, "register_proof", input.requestDigest);
    if (replayed) return replayed;
    const order = await this.get(input.orderId);
    if (!order) throw error(404, "order_not_found");
    if (order.userId !== input.userId) throw error(403, "order_access_denied");
    if (order.status !== "created") throw error(409, "invalid_order_state");
    order.proofPath = `${order.userId}/${order.orderId}`;
    order.proofDeletedAt = null;
    return this.record(input.operationId, input.userId, "register_proof", input.requestDigest, {
      orderId: order.orderId,
      status: order.status,
      proofRegistered: true,
    });
  }

  async finalizePaymentSubmission(input) {
    const replayed = this.replay(input.operationId, input.userId, "finalize", input.requestDigest);
    if (replayed) return replayed;
    const order = await this.get(input.orderId);
    if (!order) throw error(404, "order_not_found");
    if (order.userId !== input.userId) throw error(403, "order_access_denied");
    if (order.status === "pending_review") {
      return { orderId: order.orderId, status: order.status, alreadyApplied: true };
    }
    if (order.status !== "created") throw error(409, "invalid_order_state");
    if (!order.proofPath) throw error(409, "missing_proof");
    const entitlement = this.currentEntitlement(order.userId);
    let advanceGranted = false;
    if (input.advanceTier && input.advanceQuota > 0 && !entitlement.advance_granted_at && !entitlement.rejected_count) {
      order.advanceTier = input.advanceTier;
      order.advanceBaseline = Number(entitlement.quota_limit ?? entitlement.free_limit ?? 0);
      order.advanceQuotaUsed = Number(entitlement.quota_used ?? 0);
      entitlement.quota_limit = order.advanceBaseline + input.advanceQuota;
      entitlement.advance_granted_at = this.now().toISOString();
      advanceGranted = true;
    }
    order.status = "pending_review";
    order.proofSubmittedAt = this.now().toISOString();
    order.updatedAt = this.now().toISOString();
    const result = {
      orderId: order.orderId,
      status: order.status,
      advanceGranted,
      advanceTier: advanceGranted ? order.advanceTier : null,
    };
    return this.record(input.operationId, input.userId, "finalize", input.requestDigest, result);
  }

  async cancelPaymentOrder(input) {
    const replayed = this.replay(input.operationId, input.userId, "cancel", input.requestDigest);
    if (replayed) return replayed;
    const order = await this.get(input.orderId);
    if (!order) throw error(404, "order_not_found");
    if (order.userId !== input.userId) throw error(403, "order_access_denied");
    if (!["created", "pending_review"].includes(order.status)) throw error(409, "invalid_order_state");
    this.revertAdvance(order);
    order.status = "rejected";
    order.closedReason = "user_cancel";
    order.rejectionReason = "用户取消";
    order.reviewedAt = this.now().toISOString();
    return this.record(input.operationId, input.userId, "cancel", input.requestDigest, {
      orderId: order.orderId,
      status: order.status,
    });
  }

  revertAdvance(order) {
    if (!order.advanceTier || order.advanceRevertedAt) return;
    const entitlement = this.currentEntitlement(order.userId);
    entitlement.quota_limit = order.advanceBaseline;
    entitlement.advance_model_access = false;
    order.advanceRevertedAt = this.now().toISOString();
  }

  async approvePaymentOrder(input) {
    const replayed = this.replay(input.operationId, input.adminId, "approve", input.requestDigest);
    if (replayed) return replayed;
    const order = await this.get(input.orderId);
    if (!order) throw error(404, "order_not_found");
    if (order.status !== "pending_review") throw error(409, "invalid_order_state");
    if (input.directActivate) {
      this.applyGrant(order, input);
      order.status = "activated";
      order.activatedAt = input.reviewedAt || this.now().toISOString();
    } else {
      order.status = "approved";
      order.claimTokenHash = input.claimTokenHash;
    }
    order.reviewedAt = input.reviewedAt || this.now().toISOString();
    order.reviewedBy = input.adminId;
    const result = { orderId: order.orderId, status: order.status };
    return this.record(input.operationId, input.adminId, "approve", input.requestDigest, result);
  }

  applyGrant(order, input) {
    if (this.grants.has(order.orderId)) return;
    this.grants.add(order.orderId);
    const entitlement = this.currentEntitlement(order.userId);
    if (input.grantTopupAmount != null) {
      entitlement.topup_balance = Number(entitlement.topup_balance || 0) + Number(input.grantTopupAmount);
    } else {
      entitlement.unlocked = Boolean(input.grantUnlocked);
      entitlement.plan_key = input.grantPlanKey;
      entitlement.quota_limit = input.grantQuotaLimit;
      entitlement.period_started_at = input.grantPeriodStartedAt;
      entitlement.period_ends_at = input.grantPeriodEndsAt;
      entitlement.activation_order_id = order.orderId;
      entitlement.subscription_order_id = input.grantUnlocked ? entitlement.subscription_order_id : order.orderId;
    }
  }

  async rejectPaymentOrder(input) {
    const replayed = this.replay(input.operationId, input.adminId, "reject", input.requestDigest);
    if (replayed) return replayed;
    const order = await this.get(input.orderId);
    if (!order) throw error(404, "order_not_found");
    if (order.status !== "pending_review") throw error(409, "invalid_order_state");
    this.revertAdvance(order);
    order.status = "rejected";
    order.closedReason = "admin_reject";
    order.reviewedBy = input.adminId;
    order.reviewedAt = this.now().toISOString();
    order.rejectionReason = input.reason;
    return this.record(input.operationId, input.adminId, "reject", input.requestDigest, {
      orderId: order.orderId,
      status: order.status,
    });
  }

  async redeemPaymentClaim(input) {
    const order = await this.get(input.orderId);
    if (!order) throw error(404, "order_not_found");
    const replayed = this.replay(input.operationId, order.userId, "redeem_claim", input.requestDigest);
    if (replayed) return replayed;
    if (order.status !== "approved") throw error(410, "claim_already_used");
    if (order.claimTokenHash !== input.claimTokenHash) throw error(403, "invalid_claim");
    order.status = "code_issued";
    order.activationCodeHash = input.activationCodeHash;
    order.codeIssuedAt = this.now().toISOString();
    order.claimTokenHash = null;
    return this.record(input.operationId, order.userId, "redeem_claim", input.requestDigest, {
      orderId: order.orderId,
      status: order.status,
    });
  }

  async activatePaymentOrder(input) {
    const replayed = this.replay(input.operationId, input.userId, "activate", input.requestDigest);
    if (replayed) return replayed;
    const order = await this.get(input.orderId);
    if (!order) throw error(404, "order_not_found");
    if (order.userId !== input.userId) throw error(403, "order_access_denied");
    if (order.status === "activated" && this.grants.has(order.orderId)) {
      return { orderId: order.orderId, status: order.status, alreadyApplied: true };
    }
    if (order.status !== "code_issued") throw error(409, "invalid_order_state");
    if (order.activationCodeHash !== input.activationCodeHash) throw error(400, "invalid_code");
    this.applyGrant(order, input);
    order.status = "activated";
    order.activatedAt = this.now().toISOString();
    order.activationCodeHash = null;
    return this.record(input.operationId, input.userId, "activate", input.requestDigest, {
      orderId: order.orderId,
      status: order.status,
    });
  }

  async resetPaymentClaim(input) {
    const replayed = this.replay(input.operationId, input.adminId, "reset_claim", input.requestDigest);
    if (replayed) return replayed;
    const order = await this.get(input.orderId);
    if (!order) throw error(404, "order_not_found");
    if (!["approved", "code_issued"].includes(order.status)) throw error(409, "invalid_order_state");
    order.status = "approved";
    order.reviewedBy = input.adminId;
    order.reviewedAt = input.reviewedAt || this.now().toISOString();
    order.claimTokenHash = input.claimTokenHash;
    order.activationCodeHash = null;
    order.codeIssuedAt = null;
    return this.record(input.operationId, input.adminId, "reset_claim", input.requestDigest, {
      orderId: order.orderId,
      status: order.status,
    });
  }

  async expirePaymentOrder(input) {
    const order = await this.get(input.orderId);
    if (!order) throw error(404, "order_not_found");
    const replayed = this.replay(input.operationId, order.userId, "expire", input.requestDigest);
    if (replayed) return replayed;
    if (["created", "pending_review", "approved", "code_issued"].includes(order.status)) {
      this.revertAdvance(order);
      order.status = "expired";
      order.closedReason = "ttl";
    }
    return this.record(input.operationId, order.userId, "expire", input.requestDigest, {
      orderId: order.orderId,
      status: order.status,
    });
  }

  async get(orderId) {
    return this.orders.get(orderId) || null;
  }

  async listRecent(limit = 200) {
    return [...this.orders.values()].slice(0, limit).map(clone);
  }

  async listForUser(userId, limit = 50) {
    return [...this.orders.values()].filter((order) => order.userId === userId).slice(0, limit).map(clone);
  }

  async uploadProof({ userId, orderId, bytes, contentType }) {
    const path = `${userId}/${orderId}`;
    this.proofs.set(path, { bytes: Buffer.from(bytes), contentType });
    return path;
  }

  async createProofUrl(path) {
    if (!this.proofs.has(path)) throw new Error("missing proof");
    return `https://proof.test/${encodeURIComponent(path)}`;
  }

  async deleteProof(path) {
    this.proofs.delete(path);
  }

  async markPaymentProofDeleted(orderId) {
    const order = this.orders.get(orderId);
    if (order) order.proofDeletedAt = this.now().toISOString();
  }

  async recordPaymentProofCleanupFailure(orderId) {
    const order = this.orders.get(orderId);
    if (order) order.proofDeleteAttempts = Number(order.proofDeleteAttempts || 0) + 1;
  }
}
