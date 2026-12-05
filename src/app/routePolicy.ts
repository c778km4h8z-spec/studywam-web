/**
 * The route policy.
 *
 * Pure data and decisions only: no React, no window, no navigation side effect.
 * React Router owns the URL; this module owns what the URL is allowed to be.
 * Keeping it free of React is deliberate — every routing rule below is covered
 * by plain node tests, and the Router host stays a thin adapter over it.
 */

import {
  DEFAULT_ROUTE_TAB,
  ROUTE_CONFIG,
  pathForTab,
  tabForPath,
} from "../navigation.ts";
import type { AppTab } from "../navigation.ts";
import { shellCopy } from "../copy/shell.ts";

export type { AppTab } from "../navigation.ts";

/** Shown when a locked page is requested. */
export const FEATURE_LOCKED_NOTICE = shellCopy.featureLocked;

/** Every canonical page path, in route-config order. */
export const CANONICAL_ROUTE_PATHS: readonly string[] = Object.freeze(
  ROUTE_CONFIG.map((route) => route.path),
);

export interface AliasRoute {
  readonly from: string;
  readonly to: string;
  readonly tab: AppTab;
  readonly search?: string;
}

/** Legacy bookmarks. Redirected by the Router, never by hand-written pushState. */
export const ALIAS_ROUTES: readonly AliasRoute[] = Object.freeze(
  ROUTE_CONFIG.flatMap((route) => (route.aliases || []).map((alias) => Object.freeze({
    from: alias,
    to: route.path,
    tab: route.tab,
    ...(alias === "/cards" || alias === "/flashcards" ? { search: "?tab=cards" } : {}),
  }))),
);

/** Unknown paths land on the default page, matching the pre-Router entry rule. */
export const UNKNOWN_ROUTE_REDIRECT_PATH: string = pathForTab(DEFAULT_ROUTE_TAB);

export interface RouteLocationParts {
  readonly search?: string;
  readonly hash?: string;
}

export interface RouteTarget {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

/**
 * Build a Router target that keeps the current query string and hash.
 *
 * This is load-bearing, not cosmetic: `?payment-claim=…&order=…` must survive
 * entry canonicalization, so a redirect may never collapse to a bare pathname.
 */
export function routeTargetFor(pathname: string, location: RouteLocationParts = {}): RouteTarget {
  return {
    pathname,
    search: location.search || "",
    hash: location.hash || "",
  };
}

export interface ResolvedRoutePath {
  /** The routeConfig key for the page this address names. */
  readonly tab: AppTab;
  /** The one address this page is allowed to live at. */
  readonly canonicalPath: string;
  /** False for aliases, unknown paths and trailing-slash variants. */
  readonly isCanonical: boolean;
}

/**
 * Resolve any incoming pathname to its canonical page.
 *
 * The comparison is deliberately against the raw pathname, so a tolerated
 * spelling such as `/chat/` is reported as non-canonical and gets redirected.
 */
export function resolveRoutePath(pathname: string): ResolvedRoutePath {
  const raw = String(pathname || "/") || "/";
  if (/^\/notebooks\/[^/]+$/.test(raw)) {
    return { tab: "notebooks", canonicalPath: raw, isCanonical: true };
  }
  const tab = tabForPath(pathname);
  const canonicalPath = pathForTab(tab);
  return { tab, canonicalPath, isCanonical: raw === canonicalPath };
}

/**
 * Navigating to the page you are already on must not stack a history entry.
 *
 * React Router pushes unconditionally, so this is where `replace ||
 * currentTab === nextTab` keeps back/forward predictable.
 */
export function shouldReplaceNavigation(
  currentPathname: string,
  nextTab: AppTab,
  replace = false,
): boolean {
  return Boolean(replace) || tabForPath(currentPathname) === nextTab;
}

/** Where a denied route sends the user. */
export function redirectPathForDeniedRoute(redirectTab: AppTab | null): string {
  return pathForTab(redirectTab || "mine");
}

/** The notice a denied route raises; empty string clears a stale one. */
export function noticeForDeniedRoute(reason: string | null): string {
  return reason === "feature" ? FEATURE_LOCKED_NOTICE : "";
}
