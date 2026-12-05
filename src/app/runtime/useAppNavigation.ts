import { useEffect, useLayoutEffect, useRef } from "react";

import { useEntitlement } from "../../account/EntitlementProvider.tsx";

import {
  ACCOUNT_CHILD_TABS,
  routeAccessForTab,
} from "../../navigation.ts";
import type { AppTab } from "../routeConfig.ts";
import { useRouteTab, useTabNavigator } from "../routeGuards.tsx";
import { noticeForDeniedRoute } from "../routePolicy.ts";

import useCardSourceSelection from "../../flashcards/useCardSourceSelection.ts";
import { shellCopy } from "../../copy/shell.ts";
import { notebookStudyUiEnabled } from "../../notebookStudy/feature.ts";
import { notebookStudyAccess, notebookStudyAdmissionPending } from "../../notebookStudy/notebookStudyAccess.ts";

export type AppNavigationDeps = {
  tab: ReturnType<typeof useRouteTab>;
  entitlement: ReturnType<typeof useEntitlement>["entitlement"];
  allFreeMode: boolean;
  isAdmin: boolean;
  isAdminReady: boolean;
  pageRef: React.MutableRefObject<HTMLElement | null>;
  previousTabRef: React.MutableRefObject<ReturnType<typeof useRouteTab>>;
  mineScrollTopRef: React.MutableRefObject<number>;
  cardSources: Pick<ReturnType<typeof useCardSourceSelection>, "pickMode" | "exitPickMode">;
  setSubscriptionNotice: (notice: string) => void;
  navigateToTab: ReturnType<typeof useTabNavigator>;
};

export default function useAppNavigation({
  tab, entitlement, allFreeMode, isAdmin, isAdminReady, pageRef, previousTabRef, mineScrollTopRef, cardSources, setSubscriptionNotice, navigateToTab
}: AppNavigationDeps) {
  const accountChildScrollRef = useRef<Partial<Record<AppTab, number>>>({});
  const notebookStudyPreview = notebookStudyUiEnabled && notebookStudyAccess(entitlement).enabled;
  const notebookAdmissionPending = notebookStudyAdmissionPending(tab, notebookStudyUiEnabled, entitlement);
  const routeAccess = routeAccessForTab(tab, {
    features: entitlement?.features,
    allFreeMode,
    localUnlimited: entitlement?.accessMode === "local_unlimited",
    permissionsReady: Boolean(entitlement) && !notebookAdmissionPending,
    isAdmin,
    adminReady: isAdminReady,
    notebookStudyPreview,
  });

  // 进子页前记住“我的”页的滚动位置；停留在账号子页（含历史）时持续记录列表滚动。
  useEffect(() => {
    const isMine = tab === "mine";
    const isChild = ACCOUNT_CHILD_TABS.includes(tab);
    if (!isMine && !isChild) return undefined;
    const page = pageRef.current;
    if (!page) return undefined;
    const record = () => {
      if (isMine) {
        // 进子页那一刻 layout effect 会改 scrollTop；previousTabRef 已指向新页，跳过那次写入。
        if (previousTabRef.current !== "mine") return;
        mineScrollTopRef.current = page.scrollTop;
        return;
      }
      accountChildScrollRef.current[tab] = page.scrollTop;
    };
    record();
    page.addEventListener("scroll", record, { passive: true });
    return () => page.removeEventListener("scroll", record);
  }, [tab]);

  // 账号子页（含历史）返回时恢复离开前的 scrollTop；回到“我的”时仍走原有恢复逻辑。
  useLayoutEffect(() => {
    const previousTab = previousTabRef.current;
    previousTabRef.current = tab;
    if (previousTab === tab) return undefined;
    const page = pageRef.current;
    if (previousTab !== tab && ACCOUNT_CHILD_TABS.includes(previousTab) && page) {
      accountChildScrollRef.current[previousTab] = page.scrollTop;
    }
    let childFrame: number | null = null;
    if (ACCOUNT_CHILD_TABS.includes(tab) && page) {
      const saved = accountChildScrollRef.current[tab] ?? 0;
      const restoreChild = () => {
        if (pageRef.current === page) page.scrollTop = saved;
      };
      restoreChild();
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        childFrame = window.requestAnimationFrame(restoreChild);
      }
    }
    if (tab !== "mine" || !ACCOUNT_CHILD_TABS.includes(previousTab)) {
      return childFrame !== null && typeof window.cancelAnimationFrame === "function"
        ? () => window.cancelAnimationFrame(childFrame!)
        : undefined;
    }
    if (!page) return undefined;
    const scrollTop = mineScrollTopRef.current;
    const restore = () => {
      if (pageRef.current === page) page.scrollTop = scrollTop;
    };
    restore();
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return undefined;
    const frame = window.requestAnimationFrame(restore);
    return () => window.cancelAnimationFrame(frame);
  }, [tab]);

  const handleTabChange = (nextTab: string, navigationOptions: Record<string, unknown> = {}) => {
    if (cardSources.pickMode && nextTab !== "notebooks") {
      cardSources.exitPickMode();
    }
    const access = routeAccessForTab(nextTab, {
      features: entitlement?.features,
      allFreeMode,
      localUnlimited: entitlement?.accessMode === "local_unlimited",
      permissionsReady: Boolean(entitlement) && !notebookStudyAdmissionPending(nextTab, notebookStudyUiEnabled, entitlement),
      isAdmin,
      adminReady: isAdminReady,
      notebookStudyPreview,
    });
    if (!access.allowed) {
      setSubscriptionNotice(noticeForDeniedRoute(access.reason));
      navigateToTab(access.redirectTab || "mine", navigationOptions);
      return;
    }
    if (access.reason === null) {
      setSubscriptionNotice("");
    }
    navigateToTab(access.tab, navigationOptions);
  };

  // URL 的唯一写入方是 React Router，见 app/routeGuards.tsx：alias 和未知路径
  // 由 CanonicalPathRoutes 重定向，权限拦截由 RouteAccessGuard 处理，back/forward
  // 由 BrowserRouter 驱动。App 不监听 popstate，也不写 history。

  /*
   * The render guard below handles the one render between an entitlement
   * update and the redirect effect. That matters for direct URLs: a locked
   * page must never flash its restricted content before being redirected.
   */
  const routeGateMessage = routeAccess.reason === "feature"
    ? shellCopy.openingPlans
    : shellCopy.returning;

  /* The rest of the component continues below. */

  return { routeAccess, handleTabChange, routeGateMessage, notebookAdmissionPending };
}
