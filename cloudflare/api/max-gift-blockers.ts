import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { GiftBlocker } from "../../shared/maxGiftStatus.ts";
import { checked } from "./feature-http.ts";

const studyStates = ["reserved", "provider_started", "provider_completed"] as const;
const orderStates = ["created", "pending_review", "approved", "code_issued"] as const;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

/** Only the existing transactional expiry RPCs may release balances. Never
 * discard a started model call or just ignore an expired order's advance. */
export async function clearExpiredGiftBlockers(client: SupabaseClient, userId: string) {
  checked(await client.rpc("release_expired_deepseek_reservations", { target_user_id: userId }));
  const orders = checked(await client.from("payment_orders").select("order_id")
    .eq("user_id", userId).in("status", [...orderStates])
    .lte("expires_at", new Date().toISOString()).order("expires_at").limit(50));
  for (const { order_id: orderId } of orders || []) {
    // Match manual-payment's expiry operation, so retries share its receipt.
    checked(await client.rpc("expire_payment_order", {
      p_operation_id: hash(`system:expire:${orderId}`),
      p_request_digest: hash(JSON.stringify({ action: "expire", orderId })),
      p_order_id: orderId,
    }));
  }
}

export async function loadGiftBlockers(client: SupabaseClient, userId: string): Promise<GiftBlocker[]> {
  const [studyResult, orderResult] = await Promise.all([
    client.from("token_usage_ledger").select("status,created_at")
      .eq("user_id", userId).in("status", [...studyStates]).order("created_at").limit(100),
    client.from("payment_orders").select("order_id,status")
      .eq("user_id", userId).in("status", [...orderStates]).order("created_at").limit(50),
  ]);
  const study = checked(studyResult) || [];
  const orders = checked(orderResult) || [];
  const blockers: GiftBlocker[] = [];
  for (const state of studyStates) {
    const rows = study.filter(row => row.status === state);
    if (rows.length) blockers.push({ kind: "study", state, count: rows.length,
      needsHelp: rows.some(row => Date.now() - Date.parse(row.created_at) >= 15 * 60_000) });
  }
  for (const row of orders) {
    if (orderStates.includes(row.status)) blockers.push({ kind: "order", orderId: row.order_id, state: row.status });
  }
  return blockers;
}
