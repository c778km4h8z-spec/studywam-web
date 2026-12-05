type EntitlementLike = { effectivePlanKey?: unknown; planKey?: unknown; unlocked?: unknown; accessMode?: unknown } | null | undefined;

/** Teammate group chats and more than one teammate are paid (2026-10-17): Max, and any paid plan still running (Plus,
 * Pro, lifetime), developers, local development and the all-free mode. A free account keeps one teammate and private
 * chats with it and the teacher. Before the entitlement has loaded nothing is locked; the server checks group turns. */
export function teammateGroupsAllowed(entitlement: EntitlementLike, { allFreeMode = false, isAdmin = false } = {}): boolean {
  if (allFreeMode || isAdmin || !entitlement) return true;
  if (entitlement.unlocked === true || entitlement.accessMode === "local_unlimited") return true;
  return String(entitlement.effectivePlanKey || entitlement.planKey || "free") !== "free";
}
