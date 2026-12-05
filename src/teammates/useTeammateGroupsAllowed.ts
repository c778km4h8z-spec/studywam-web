import { useEntitlement } from "../account/EntitlementProvider.tsx";
import { teammateGroupsAllowed } from "./teammateAccess.ts";

export function useTeammateGroupsAllowed(): boolean {
  const { entitlement, allFreeMode, isAdmin } = useEntitlement();
  return teammateGroupsAllowed(entitlement, { allFreeMode, isAdmin });
}
