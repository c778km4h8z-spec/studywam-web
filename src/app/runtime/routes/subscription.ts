import { useEntitlement } from "../../../account/EntitlementProvider.tsx";

import { useTabNavigator } from "../../routeGuards.tsx";

import type { RouteRuntime } from "../../RouteContent.tsx";

export type SubscriptionRouteContext = {
  entitlement: ReturnType<typeof useEntitlement>["entitlement"];
  subscriptionNotice: ReturnType<typeof useEntitlement>["subscriptionNotice"];
  handlePaymentActivated: ReturnType<typeof useEntitlement>["handlePaymentActivated"];
  refreshEntitlement: ReturnType<typeof useEntitlement>["refreshEntitlement"];
  navigateToTab: ReturnType<typeof useTabNavigator>;
};

export function buildSubscriptionRouteProps({
  entitlement, subscriptionNotice, handlePaymentActivated, refreshEntitlement, navigateToTab
}: SubscriptionRouteContext): RouteRuntime["subscription"] {
  return {
    entitlement,
    notice: subscriptionNotice,
    onActivated: handlePaymentActivated,
    onEntitlementChanged: refreshEntitlement,
    onBack: () => navigateToTab("mine"),
  };
}
