/**
 * The shared route vocabulary and the page gate.
 *
 * The URL belongs to React Router (see app/routeGuards.tsx and
 * app/routePolicy.ts); this module stays free of window and history so the same
 * rules answer a click, a direct URL and browser back/forward.
 */

import {
  ACCOUNT_CHILD_TABS,
  DEFAULT_ROUTE_TAB,
  PATH_ALIASES,
  ROUTE_CONFIG,
  routeDefinitionForTab,
} from "./app/routeConfig.ts";
import type { AppTab } from "./app/routeConfig.ts";

export {
  ACCOUNT_CHILD_TABS,
  DEFAULT_ROUTE_TAB,
  PATH_ALIASES,
  ROUTE_CONFIG,
  routeDefinitionForTab,
} from "./app/routeConfig.ts";
export type { AppTab } from "./app/routeConfig.ts";

const tabPaths = {} as Record<AppTab, string>;
for (const route of ROUTE_CONFIG) tabPaths[route.tab] = route.path;
/** Canonical path per route key. Everything else derives from this map. */
const TAB_PATHS: Readonly<Record<AppTab, string>> = Object.freeze(tabPaths);

const CANONICAL_PATH_TO_TAB = new Map<string, AppTab>(
  Object.entries(TAB_PATHS).map(([tab, path]) => [path, tab as AppTab] as [string, AppTab]),
);

export type RouteAccessReason = "feature" | "product_mode" | "admin" | null;

export interface RouteAccessResult {
  allowed: boolean;
  tab: AppTab;
  redirectTab: AppTab | null;
  reason: RouteAccessReason;
  feature: string | null;
}

function normalizePathname(pathname: string): string {
  const raw = String(pathname || "/").trim();
  const withoutQuery = raw.split(/[?#]/, 1)[0] || "/";
  const withLeadingSlash = withoutQuery.startsWith("/")
    ? withoutQuery
    : `/${withoutQuery}`;
  return withLeadingSlash.replace(/\/+$/, "") || "/";
}

export function normalizeTab(value: unknown): AppTab {
  return typeof value === "string" && value in TAB_PATHS
    ? value as AppTab
    : DEFAULT_ROUTE_TAB;
}

export function tabForPath(pathname: string): AppTab {
  const normalizedPath = normalizePathname(pathname);
  if (normalizedPath.startsWith("/notebooks/")) return "notebooks";
  return CANONICAL_PATH_TO_TAB.get(normalizedPath)
    || PATH_ALIASES[normalizedPath]
    || DEFAULT_ROUTE_TAB;
}

export function pathForTab(tab: string): string {
  return TAB_PATHS[normalizeTab(tab)];
}

/**
 * Resolve the same page gate for a click, a direct URL and browser back/forward.
 * `permissionsReady=false` deliberately leaves the route pending; the caller
 * must render a loading state until the real entitlement is known.
 */
export function routeAccessForTab(
  value: unknown,
  {
    features = null,
    allFreeMode = false,
    localUnlimited = false,
    permissionsReady = false,
    isAdmin = false,
    adminReady = false,
    notebookStudyPreview = false,
  }: {
    features?: Record<string, boolean> | null;
    allFreeMode?: boolean;
    localUnlimited?: boolean;
    permissionsReady?: boolean;
    isAdmin?: boolean;
    adminReady?: boolean;
    notebookStudyPreview?: boolean;
  } = {},
): RouteAccessResult {
  const tab = normalizeTab(value);
  const route = routeDefinitionForTab(tab);

  if (tab === "subscription" && allFreeMode) {
    return {
      allowed: false,
      tab,
      redirectTab: "mine",
      reason: "product_mode",
      feature: null,
    };
  }

  if (route?.requiresAdmin && adminReady && !isAdmin) {
    return {
      allowed: false,
      tab,
      redirectTab: "mine",
      reason: "admin",
      feature: null,
    };
  }

  const feature = route?.feature || null;
  if (
    feature
    && permissionsReady
    && !allFreeMode
    && !localUnlimited
    && !(tab === "notebooks" && notebookStudyPreview)
    && features?.[feature] !== true
  ) {
    return {
      allowed: false,
      tab,
      redirectTab: "subscription",
      reason: "feature",
      feature,
    };
  }

  return {
    allowed: true,
    tab,
    redirectTab: null,
    reason: null,
    feature,
  };
}
