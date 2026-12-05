const ORDER_COLUMNS = [
  "order_id",
  "user_id",
  "status",
  "amount_cents",
  "currency",
  "proof_path",
  "claim_token_hash",
  "activation_code_hash",
  "rejection_reason",
  "reviewed_by",
  "created_at",
  "updated_at",
  "submitted_at",
  "reviewed_at",
  "code_issued_at",
  "activated_at",
  "proof_deleted_at",
  "proof_delete_due_at",
  "proof_delete_attempts",
  "expires_at",
  "plan_key",
  "payment_kind",
  "max_gift_queued",
  "order_group",
  "topup_key",
  "closed_reason",
  "advance_tier",
  "advance_baseline",
  "advance_quota_used",
  "advance_model_unlocked",
  "advance_reverted_at",
].join(",");

const RPC_REASON_STATUS = new Map([
  ["order_not_found", 404],
  ["order_access_denied", 403],
  ["admin_required", 403],
  ["pending_order_exists", 409],
  ["operation_id_reused", 409],
  ["operation_not_replayable", 409],
  ["invalid_order_state", 409],
  ["order_expired", 409],
  ["missing_proof", 409],
  ["invalid_proof_path", 409],
  ["proof_deleted", 409],
  ["claim_already_used", 410],
  ["invalid_claim", 403],
  ["invalid_code", 400],
  ["grant_kind_required", 409],
  ["invalid_grant_amount", 409],
  ["invalid_amount", 400],
  ["invalid_expiry", 400],
  ["operation_id_required", 400],
  ["request_digest_required", 400],
]);

function reasonFromRpcError(error) {
  const message = String(error?.message || error || "payment_rpc_failed");
  // The database's one-active-order index is the last line of defence against two orders at once: report it as
  // the existing order it is, so the page shows that order instead of an internal error.
  if (message.includes("payment_orders_one_active_subscription_per_user")
    || message.includes("payment_orders_one_active_topup_per_user")
    || message.includes("payment_orders_one_open_per_group")) return "pending_order_exists";
  const known = [
    "operation_id_reused",
    "operation_not_replayable",
    "operation_id_required",
    "request_digest_required",
    "order_not_found",
    "order_access_denied",
    "admin_required",
    "pending_order_exists",
    "invalid_order_state",
    "order_expired",
    "missing_proof",
    "invalid_proof_path",
    "proof_deleted",
    "claim_already_used",
    "invalid_claim",
    "invalid_code",
    "grant_kind_required",
    "invalid_grant_amount",
    "invalid_amount",
    "invalid_expiry",
  ];
  return known.find((reason) => message.includes(reason)) || "payment_rpc_failed";
}

function throwRpcError(error, functionName = "") {
  const reason = reasonFromRpcError(error);
  // An unknown database error used to vanish: it already carries a status, so the handler's catch-all never logged
  // it. Log what Postgres said (function, code, message, hint), never the user or request body.
  if (reason === "payment_rpc_failed") {
    const clip = (value) => (typeof value === "string" ? value.slice(0, 300) : undefined);
    console.error(JSON.stringify({
      message: "[payment] rpc failed",
      rpc: functionName,
      code: clip(error?.code),
      dbMessage: clip(error?.message || String(error || "")),
      details: clip(error?.details),
      hint: clip(error?.hint),
    }));
  }
  const wrapped = new Error(reason);
  wrapped.reason = reason;
  wrapped.statusCode = RPC_REASON_STATUS.get(reason) || 500;
  wrapped.cause = error;
  throw wrapped;
}

function rpcObject(data) {
  if (Array.isArray(data)) return data[0] || null;
  return data || null;
}

async function callRpc(client, functionName, args) {
  const { data, error } = await client.rpc(functionName, args);
  if (error) throwRpcError(error, functionName);
  return rpcObject(data);
}

export function mapOrder(row) {
  if (!row) return null;
  return {
    orderId: row.order_id,
    userId: row.user_id,
    status: row.status,
    amountCents: row.amount_cents,
    currency: row.currency,
    proofPath: row.proof_path,
    claimTokenHash: row.claim_token_hash,
    activationCodeHash: row.activation_code_hash,
    rejectionReason: row.rejection_reason,
    reviewedBy: row.reviewed_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    proofSubmittedAt: row.submitted_at,
    reviewedAt: row.reviewed_at,
    codeIssuedAt: row.code_issued_at,
    activatedAt: row.activated_at,
    proofDeletedAt: row.proof_deleted_at,
    proofDeleteDueAt: row.proof_delete_due_at,
    proofDeleteAttempts: row.proof_delete_attempts,
    expiresAt: row.expires_at,
    planKey: row.plan_key,
    paymentKind: row.payment_kind,
    ...(row.max_gift_queued ? { maxGiftQueued: true } : {}),
    orderGroup: row.order_group,
    topupKey: row.topup_key,
    closedReason: row.closed_reason,
    advanceTier: row.advance_tier,
    advanceBaseline: row.advance_baseline,
    advanceQuotaUsed: row.advance_quota_used,
    advanceModelUnlocked: row.advance_model_unlocked,
    advanceRevertedAt: row.advance_reverted_at,
  };
}

/**
 * @param {any} client
 * @param {{ proofStorage?: any } | undefined} [options]
 */
export function createSupabasePaymentRepository(client, { proofStorage = null } = {}) {
  return {
    async findActiveForUser(userId, { topup = false } = {}) {
      let query = client
        .from("payment_orders")
        .select(ORDER_COLUMNS)
        .eq("user_id", userId)
        .in("status", ["created", "pending_review", "approved", "code_issued"]);
      query = topup ? query.eq("order_group", "topup") : query.eq("order_group", "subscription");
      const { data, error } = await query
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return mapOrder(data);
    },

    async createPaymentOrder({
      operationId,
      requestDigest,
      orderId,
      userId,
      amountCents,
      currency,
      planKey,
      paymentKind,
      topupKey,
      expiresAt,
    }) {
      return callRpc(client, "create_payment_order", {
        p_operation_id: operationId,
        p_request_digest: requestDigest,
        p_order_id: orderId,
        p_user_id: userId,
        p_amount_cents: amountCents,
        p_currency: currency,
        p_plan_key: planKey || null,
        p_payment_kind: paymentKind,
        p_topup_key: topupKey || null,
        p_expires_at: expiresAt,
      });
    },

    async registerPaymentProof({ operationId, requestDigest, orderId, userId }) {
      return callRpc(client, "register_payment_proof", {
        p_operation_id: operationId,
        p_request_digest: requestDigest,
        p_order_id: orderId,
        p_user_id: userId,
      });
    },

    async finalizePaymentSubmission({
      operationId,
      requestDigest,
      orderId,
      userId,
      advanceTier = null,
      advanceQuota = null,
    }) {
      return callRpc(client, "finalize_payment_submission", {
        p_operation_id: operationId,
        p_request_digest: requestDigest,
        p_order_id: orderId,
        p_user_id: userId,
        p_advance_tier: advanceTier,
        p_advance_quota: advanceQuota,
      });
    },

    async cancelPaymentOrder({ operationId, requestDigest, orderId, userId }) {
      return callRpc(client, "cancel_payment_order", {
        p_operation_id: operationId,
        p_request_digest: requestDigest,
        p_order_id: orderId,
        p_user_id: userId,
      });
    },

    async rejectPaymentOrder({ operationId, requestDigest, orderId, adminId, reason }) {
      return callRpc(client, "reject_payment_order", {
        p_operation_id: operationId,
        p_request_digest: requestDigest,
        p_order_id: orderId,
        p_admin_id: adminId,
        p_rejection_reason: reason,
      });
    },

    async approvePaymentOrder({
      operationId,
      requestDigest,
      orderId,
      adminId,
      reviewedAt = null,
      directActivate = false,
      claimTokenHash = null,
      grantKind = null,
      grantPlanKey = null,
      grantQuotaLimit = null,
      grantPeriodStartedAt = null,
      grantPeriodEndsAt = null,
      grantUnlocked = false,
      grantTopupAmount = null,
    }) {
      return callRpc(client, "approve_payment_order", {
        p_operation_id: operationId,
        p_request_digest: requestDigest,
        p_order_id: orderId,
        p_admin_id: adminId,
        p_reviewed_at: reviewedAt,
        p_direct_activate: directActivate,
        p_claim_token_hash: claimTokenHash,
        p_grant_kind: grantKind,
        p_grant_plan_key: grantPlanKey,
        p_grant_quota_limit: grantQuotaLimit,
        p_grant_period_started_at: grantPeriodStartedAt,
        p_grant_period_ends_at: grantPeriodEndsAt,
        p_grant_unlocked: grantUnlocked,
        p_grant_topup_amount: grantTopupAmount,
      });
    },

    async redeemPaymentClaim({
      operationId,
      requestDigest,
      orderId,
      claimTokenHash,
      activationCodeHash,
    }) {
      return callRpc(client, "redeem_payment_claim", {
        p_operation_id: operationId,
        p_request_digest: requestDigest,
        p_order_id: orderId,
        p_claim_token_hash: claimTokenHash,
        p_activation_code_hash: activationCodeHash,
      });
    },

    async activatePaymentOrder({
      operationId,
      requestDigest,
      orderId,
      userId,
      activationCodeHash,
      grantKind,
      grantPlanKey,
      grantQuotaLimit,
      grantPeriodStartedAt,
      grantPeriodEndsAt,
      grantUnlocked,
      grantTopupAmount,
    }) {
      return callRpc(client, "activate_payment_order", {
        p_operation_id: operationId,
        p_request_digest: requestDigest,
        p_order_id: orderId,
        p_user_id: userId,
        p_activation_code_hash: activationCodeHash,
        p_grant_kind: grantKind,
        p_grant_plan_key: grantPlanKey,
        p_grant_quota_limit: grantQuotaLimit,
        p_grant_period_started_at: grantPeriodStartedAt,
        p_grant_period_ends_at: grantPeriodEndsAt,
        p_grant_unlocked: grantUnlocked,
        p_grant_topup_amount: grantTopupAmount,
      });
    },

    async resetPaymentClaim({ operationId, requestDigest, orderId, adminId, reviewedAt, claimTokenHash }) {
      return callRpc(client, "reset_payment_claim", {
        p_operation_id: operationId,
        p_request_digest: requestDigest,
        p_order_id: orderId,
        p_admin_id: adminId,
        p_reviewed_at: reviewedAt,
        p_claim_token_hash: claimTokenHash,
      });
    },

    async expirePaymentOrder({ operationId, requestDigest, orderId }) {
      return callRpc(client, "expire_payment_order", {
        p_operation_id: operationId,
        p_request_digest: requestDigest,
        p_order_id: orderId,
      });
    },

    async markPaymentProofDeleted(orderId) {
      return callRpc(client, "mark_payment_proof_deleted", { p_order_id: orderId });
    },

    async recordPaymentProofCleanupFailure(orderId) {
      return callRpc(client, "record_payment_proof_cleanup_failure", { p_order_id: orderId });
    },

    async get(orderId) {
      const { data, error } = await client
        .from("payment_orders")
        .select(ORDER_COLUMNS)
        .eq("order_id", orderId)
        .maybeSingle();
      if (error) throw error;
      return mapOrder(data);
    },

    async listRecent(limit = 200) {
      const { data, error } = await client
        .from("payment_orders")
        .select(ORDER_COLUMNS)
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw error;
      return (data || []).map(mapOrder);
    },

    async listForUser(userId, limit = 50) {
      const { data, error } = await client
        .from("payment_orders")
        .select(ORDER_COLUMNS)
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw error;
      return (data || []).map(mapOrder);
    },

    async uploadProof({ userId, orderId, bytes, contentType }) {
      const path = `${userId}/${orderId}`;
      if (proofStorage) {
        return proofStorage.upload({ userId, orderId, bytes, contentType });
      }
      const { error } = await client.storage.from("payment-proofs").upload(path, bytes, {
        contentType,
        cacheControl: "0",
        upsert: true,
      });
      if (error) throw error;
      return path;
    },

    async createProofUrl(path) {
      if (proofStorage) return proofStorage.createUrl(path);
      const { data, error } = await client.storage.from("payment-proofs").createSignedUrl(path, 300);
      if (error) throw error;
      return data.signedUrl;
    },

    async deleteProof(path) {
      if (!path) return;
      if (proofStorage) return proofStorage.delete(path);
      const { error } = await client.storage.from("payment-proofs").remove([path]);
      if (error && !/not[\s_-]*found|404|object does not exist/i.test(String(error.message || error))) {
        throw error;
      }
    },
  };
}
