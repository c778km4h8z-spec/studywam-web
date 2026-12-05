/**
 * The Router adapter.
 *
 * React Router owns the URL. This file is the only place that turns a Router
 * location into an app decision, and the only place that asks the Router to
 * navigate, so there is exactly one writer for the address bar.
 */

import { useCallback, useEffect } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import {
  normalizeTab,
  pathForTab,
  routeAccessForTab,
  tabForPath,
} from "../navigation.ts";
import type { AppTab } from "../navigation.ts";
import {
  ALIAS_ROUTES,
  CANONICAL_ROUTE_PATHS,
  UNKNOWN_ROUTE_REDIRECT_PATH,
  noticeForDeniedRoute,
  redirectPathForDeniedRoute,
  resolveRoutePath,
  routeTargetFor,
  shouldReplaceNavigation,
} from "./routePolicy.ts";
import { useEntitlement } from "../account/EntitlementProvider.tsx";
import { notebookStudyUiEnabled } from "../notebookStudy/feature.ts";
import { notebookStudyAccess, notebookStudyAdmissionPending } from "../notebookStudy/notebookStudyAccess.ts";

/**
 * A redirect that keeps the query string and hash.
 *
 * A bare `<Navigate to="/">` drops them, which would swallow the one-time
 * `?payment-claim=…&order=…` link before the claim screen can read it.
 */
function PreservingNavigate({ to, search }: { to: string; search?: string }) {
  const location = useLocation();
  return <Navigate to={routeTargetFor(to, { ...location, ...(search !== undefined ? { search } : {}) })} replace />;
}

/**
 * A canonical path still needs a redirect for tolerated spellings such as a
 * trailing slash, which Router matching accepts but the app does not publish.
 */
function CanonicalPathNormalizer() {
  const location = useLocation();
  const resolved = resolveRoutePath(location.pathname);
  if (resolved.isCanonical) return null;
  return <PreservingNavigate to={resolved.canonicalPath} />;
}

/**
 * The address policy table. Aliases and unknown paths are resolved by the Router
 * itself; nothing in the app canonicalizes an entry URL by hand.
 *
 * This renders before auth on purpose: a bookmark saved at a legacy address must
 * not sit at an address that would later resolve to a different page.
 */
export function CanonicalPathRoutes() {
  return (
    <Routes>
      {ALIAS_ROUTES.map((alias) => (
        <Route key={alias.from} path={alias.from} element={<PreservingNavigate to={alias.to} search={alias.search} />} />
      ))}
      <Route path="/notebooks/:id" element={<CanonicalPathNormalizer />} />
      {CANONICAL_ROUTE_PATHS.map((path) => (
        <Route key={path} path={path} element={<CanonicalPathNormalizer />} />
      ))}
      <Route path="*" element={<PreservingNavigate to={UNKNOWN_ROUTE_REDIRECT_PATH} />} />
    </Routes>
  );
}

/**
 * Router location → the routeConfig key for the page it names.
 *
 * The derivation is one-way by construction: there is no page state to write
 * back, so the address bar can never disagree with what is on screen.
 */
export function useRouteTab(): AppTab {
  const { pathname } = useLocation();
  return tabForPath(pathname);
}

export interface TabNavigateOptions {
  replace?: boolean;
  /** Override the carried query when a feature publishes an opaque deep link. */
  search?: string;
  /** Override the carried hash when a feature publishes a deep link. */
  hash?: string;
  /** Transient Router state; never serialized into the address bar. */
  state?: unknown;
}

/**
 * The app's single navigation entry point.
 *
 * Query and hash are carried over, and re-selecting the current page replaces
 * instead of pushing so back/forward does not collect duplicate entries.
 */
export function useTabNavigator(): (tab: unknown, options?: TabNavigateOptions) => void {
  const location = useLocation();
  const navigate = useNavigate();
  return useCallback((
    tab: unknown,
    {
      replace = false,
      search = location.search,
      hash = location.hash,
      state,
    }: TabNavigateOptions = {},
  ) => {
    const nextTab = normalizeTab(tab);
    navigate(routeTargetFor(pathForTab(nextTab), { search, hash }), {
      replace: shouldReplaceNavigation(location.pathname, nextTab, replace),
      ...(state !== undefined ? { state } : {}),
    });
  }, [location.hash, location.pathname, location.search, navigate]);
}

export function useNotebookNavigator(): (options?: { notebookId?: string; tab?: "wrong" | "cards"; focus?: string; replace?: boolean }) => void {
  const navigate = useNavigate();
  const { entitlement } = useEntitlement();
  const notebookAvailable = notebookStudyUiEnabled && notebookStudyAccess(entitlement).enabled;
  return useCallback(({ notebookId, tab = "wrong", focus = "", replace = false } = {}) => {
    const query = [
      ...(tab === "cards" ? ["tab=cards"] : notebookAvailable && notebookId ? ["tab=wrong"] : []),
      ...(focus ? [`focus=${encodeURIComponent(focus)}`] : []),
    ];
    const pathname = notebookId ? `/notebooks/${encodeURIComponent(notebookId)}` : "/notebooks";
    navigate({ pathname, search: query.length ? `?${query.join("&")}` : "" }, { replace });
  }, [navigate, notebookAvailable]);
}

/**
 * Client-side entitlement/admin gate for direct URLs and browser navigation.
 *
 * This is a UX gate only. Every one of these pages is still authorized on the
 * server (Netlify functions, Supabase RLS, the admin status endpoint); a user
 * who edits the address bar gains nothing but a redirect.
 */
export function RouteAccessGuard() {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    entitlement,
    entitlementConfirmed,
    allFreeMode,
    isAdmin,
    isAdminReady,
    setSubscriptionNotice,
  } = useEntitlement();

  const access = routeAccessForTab(tabForPath(location.pathname), {
    features: entitlement?.features,
    allFreeMode,
    localUnlimited: entitlement?.accessMode === "local_unlimited",
    permissionsReady: Boolean(entitlement) && !notebookStudyAdmissionPending(tabForPath(location.pathname), notebookStudyUiEnabled, entitlement),
    isAdmin,
    adminReady: isAdminReady,
    notebookStudyPreview: notebookStudyUiEnabled && notebookStudyAccess(entitlement).enabled,
  });

  // A denial based only on the cached entitlement waits for the server: after an upgrade elsewhere the cache still
  // says Free, and redirecting on it would strand the user on the subscription page.
  const denied = !access.allowed && (entitlementConfirmed !== false || access.reason === "admin");
  const reason = access.reason;
  const redirectPath = redirectPathForDeniedRoute(access.redirectTab);
  const { search, hash } = location;

  useEffect(() => {
    if (!denied) return;
    setSubscriptionNotice(noticeForDeniedRoute(reason));
    navigate(routeTargetFor(redirectPath, { search, hash }), { replace: true });
  }, [denied, hash, navigate, reason, redirectPath, search, setSubscriptionNotice]);

  return null;
}
