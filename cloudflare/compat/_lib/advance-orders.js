// 预支额度（用户点"我已付款"后立刻发放、等管理员核对到账的临时额度）用完时，
// 提示语必须跟"额度不足，请充值"区分开——用户已经付过钱了，只是还在等人工核对，
// 再让他去升级方案就是二次收费。
//
// ask-claude.js（真正扣额度的地方）和 check-usage.js（前端拦截横幅的依据）都要
// 用到同一套判断，所以抽到这里，避免两边逻辑漂移。
//
// 现在只有第一次订阅购买会预支。这里仍按 advance_tier 判断是否存在临时额度，
// 这样 v2 已经产生的 returning 历史订单在额度耗尽时也能给出正确提示。
import {
  pendingAdvanceIsActive,
  pendingAdvancePlanKey,
} from "../../../shared/effectiveEntitlement.ts";

export async function getPendingAdvanceOrder(client, userId, { signal } = {}) {
  let query = client
    .from("payment_orders")
    .select("order_id,status,plan_key,payment_kind,advance_tier,expires_at")
    .eq("user_id", userId)
    .eq("status", "pending_review")
    .not("advance_tier", "is", null)
    .limit(1);
  if (signal && typeof query?.abortSignal === "function") {
    query = query.abortSignal(signal);
  }
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return data || null;
}

export { pendingAdvancePlanKey };

export async function hasPendingAdvanceOrder(client, userId) {
  return pendingAdvanceIsActive(await getPendingAdvanceOrder(client, userId));
}
