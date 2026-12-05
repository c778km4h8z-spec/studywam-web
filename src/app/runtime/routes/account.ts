import useAppNavigation from "../useAppNavigation.ts";

import { useAuth } from "../../../auth/AuthContext.tsx";
import { useEntitlement } from "../../../account/EntitlementProvider.tsx";

import { useBackupRuntime } from "../../../backup/useBackupController.tsx";

import type { RouteRuntime } from "../../RouteContent.tsx";

export type AccountRouteContext = {
  user: ReturnType<typeof useAuth>["user"];
  entitlement: ReturnType<typeof useEntitlement>["entitlement"];
  paymentOrders: ReturnType<typeof useEntitlement>["paymentOrders"];
  paymentOrdersLoading: ReturnType<typeof useEntitlement>["paymentOrdersLoading"];
  paymentOrdersError: ReturnType<typeof useEntitlement>["paymentOrdersError"];
  isAdmin: ReturnType<typeof useEntitlement>["isAdmin"];
  productMode: ReturnType<typeof useEntitlement>["productMode"];
  productModeSaving: ReturnType<typeof useEntitlement>["productModeSaving"];
  productModeError: ReturnType<typeof useEntitlement>["productModeError"];
  handleProductModeChange: ReturnType<typeof useEntitlement>["handleProductModeChange"];
  refreshPaymentOrders: ReturnType<typeof useEntitlement>["refreshPaymentOrders"];
  handleTabChange: ReturnType<typeof useAppNavigation>["handleTabChange"];
  cloudBackupEntitled: ReturnType<typeof useEntitlement>["cloudBackupEntitled"];
  cloudBackupExpired: ReturnType<typeof useBackupRuntime>["expired"];
  cloudBackupStatus: ReturnType<typeof useBackupRuntime>["status"];
  cloudBackupStatusLoading: ReturnType<typeof useBackupRuntime>["statusLoading"];
  signOut: ReturnType<typeof useAuth>["signOut"];
};

export function buildAccountRouteProps({
  user, entitlement, paymentOrders, paymentOrdersLoading, paymentOrdersError, isAdmin, productMode, productModeSaving, productModeError, handleProductModeChange, refreshPaymentOrders, handleTabChange, cloudBackupEntitled, cloudBackupExpired, cloudBackupStatus, cloudBackupStatusLoading, signOut
}: AccountRouteContext): RouteRuntime["account"] {
  return {
    user,
    entitlement,
    orders: paymentOrders,
    ordersLoading: paymentOrdersLoading,
    ordersError: paymentOrdersError,
    isAdmin,
    productMode,
    productModeSaving,
    productModeError,
    onProductModeChange: handleProductModeChange,
    onRefreshOrders: refreshPaymentOrders,
    onOpenSubscription: () => handleTabChange("subscription"),
    onOpenBackup: () => handleTabChange("backup"),
    onOpenHistory: () => handleTabChange("history"),
    onOpenReport: () => handleTabChange("report"),
    onOpenMemory: () => handleTabChange("memory"),
    cloudBackup: {
      entitled: cloudBackupEntitled,
      expired: cloudBackupExpired,
      status: cloudBackupStatus,
      statusLoading: cloudBackupStatusLoading,
    },
    onOpenAdmin: () => isAdmin && handleTabChange("admin"),
    onSignOut: signOut,
  };
}
