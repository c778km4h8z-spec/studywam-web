import { isAllFreeProductMode } from "../../../shared/productMode.ts";
import { readProductMode } from "../../compat/_lib/product-mode.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { checked, reject } from "../feature-http.ts";
import { loadEffectiveEntitlement } from "../../../cloudflare/compat/_lib/effective-entitlement.ts";
import { chatgptOAuthCopy } from "../../../shared/copy/chatgpt.ts";
import type { PlanKey } from "../../../shared/billing.ts";

/**
 * F12（AI_PLATFORM_PLAN.md P-3）：接入 ChatGPT / Claude 仅对 Max 开放；
 * 永久权益与开发者身份（管理员或 unlocked）视同 Max，与 F11 P-7 一致。
 */
export const MCP_PLAN_KEYS: readonly PlanKey[] = Object.freeze(["max", "lifetime"]);

export type McpAccessCheck = (client: SupabaseClient, userId: string) => Promise<void>;

export async function mcpAccessAllowed(client: SupabaseClient, userId: string): Promise<boolean> {
  if (isAllFreeProductMode(await readProductMode(client))) return true;
  // Developers skip the entitlement read; everyone else needs one more query.
  const admin = checked(await client.from("admin_users").select("user_id").eq("user_id", userId).maybeSingle());
  if (admin) return true;
  const entitlement = await loadEffectiveEntitlement(client, userId);
  return entitlement.row?.unlocked === true || MCP_PLAN_KEYS.includes(entitlement.effectivePlanKey);
}

/** 403 keeps the business reason; only an invalid token is a 401 (AGENTS.md). */
export const assertMcpAccess: McpAccessCheck = async (client, userId) => {
  if (!await mcpAccessAllowed(client, userId)) reject(403, "mcp_plan_required", chatgptOAuthCopy.maxRequired);
};
