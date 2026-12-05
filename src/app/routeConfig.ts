import { paperUiCopy } from "../copy/paperUi.ts";
import { shellCopy } from "../copy/shell.ts";
import { helpCopy } from "../copy/help.ts";
import { HELP_CENTER_ENABLED } from "../help/helpFeature.ts";
/**
 * The single route vocabulary: every canonical path, alias, title, icon, badge
 * and gate the app has. This file contains policy/data only — it does not read
 * window.location and it does not perform navigation.
 */

export type AppTab =
  | "solve"
  | "chat"
  | "teammates"
  | "explain"
  | "notebooks"
  | "review"
  | "mine"
  | "settings"
  | "subscription"
  | "backup"
  | "history"
  | "report"
  | "memory"
  | "help"
  | "admin";

export type RouteIconName = "solve" | "teacher" | "review" | "chat" | "explain" | "mistakes" | "cards" | "mates" | "me";
export type RouteNavigation = "primary" | "account" | "hidden";
export type RouteBadge = "wrongBook" | "flashcards" | "review";

export type RouteDefinition = {
  readonly tab: AppTab;
  readonly path: string;
  readonly title: string;
  readonly icon: RouteIconName | null;
  readonly navigation: RouteNavigation;
  readonly feature?: string;
  readonly requiresAdmin?: boolean;
  readonly aliases?: readonly string[];
  readonly badge?: RouteBadge;
};

export const DEFAULT_ROUTE_TAB: AppTab = "solve";

export const ROUTE_CONFIG: readonly RouteDefinition[] = [
  ...(HELP_CENTER_ENABLED ? [{ tab: "help" as const, path: "/help", title: helpCopy.title, icon: null, navigation: "account" as const }] : []),
  {
    // 2026-10-29（F20 H1）：「/」是主页：左边对话列表（第一行是老师，下面是群聊、队友、联机房间、私信），右边是老师对话或所选队友。
    // 路由键 solve 不改名：它仍是老师对话（SolveRoute）所在的地址和历史、书架重做等入口的落点。
    tab: "solve",
    path: "/",
    title: shellCopy.routes.solve,
    icon: "teacher",
    navigation: "primary",
    aliases: ["/solve"],
    badge: "review",
  },
  {
    tab: "teammates",
    path: "/teammates",
    title: shellCopy.routes.teammates,
    icon: "mates",
    // 2026-10-29（F20 H1）：队友并进主页（老师在列表第一行），侧栏不再单列；/teammates 转到 /，保留查询串。
    navigation: "hidden",
  },
  {
    tab: "explain",
    path: "/explain",
    title: shellCopy.routes.explain,
    icon: "explain",
    navigation: "hidden",
    feature: "explain",
  },
  {
    tab: "review",
    path: "/review",
    title: shellCopy.routes.review,
    icon: "review",
    // 2026-10-27（F19 R3）：复习搬进老师对话，侧栏不再单列「复习」；/review 仍可打开，会转到老师页并开始复习。
    // 到期数的角标挂到「主页」上（复习在老师对话里做，老师对话在主页）。
    navigation: "hidden",
  },
  {
    tab: "notebooks",
    path: "/notebooks",
    title: paperUiCopy.shelf,
    icon: "mistakes",
    navigation: "primary",
    feature: "wrongBook",
    aliases: ["/wrong-book", "/mistakes", "/wrongbook", "/cards", "/flashcards"],
  },
  {
    tab: "chat",
    path: "/chat",
    title: shellCopy.routes.chat,
    icon: "chat",
    // 2026-10-24（F18 U7）：聊天并进「老师」页，侧栏不再单列；/chat 仍可直接打开，侧栏高亮「老师」。
    navigation: "hidden",
  },
  {
    tab: "mine",
    path: "/account",
    title: shellCopy.routes.mine,
    icon: "me",
    navigation: "primary",
    aliases: ["/me", "/mine"],
  },
  {
    tab: "settings",
    path: "/settings",
    title: shellCopy.routes.settings,
    icon: null,
    navigation: "account",
  },
  {
    tab: "subscription",
    path: "/subscription",
    title: shellCopy.routes.subscription,
    icon: null,
    navigation: "account",
  },
  {
    tab: "backup",
    path: "/backup",
    title: shellCopy.routes.backup,
    icon: null,
    navigation: "account",
  },
  {
    tab: "history",
    path: "/history",
    title: shellCopy.routes.history,
    icon: null,
    navigation: "account",
    feature: "history",
  },
  {
    tab: "report",
    path: "/reports",
    title: shellCopy.routes.report,
    icon: null,
    navigation: "account",
    feature: "report",
    aliases: ["/report"],
  },
  {
    tab: "memory",
    path: "/memory",
    title: shellCopy.routes.memory,
    icon: null,
    navigation: "account",
  },
  {
    tab: "admin",
    path: "/admin",
    title: shellCopy.routes.admin,
    icon: null,
    navigation: "hidden",
    requiresAdmin: true,
  },
];

export const PRIMARY_NAV_ITEMS = Object.freeze(
  ROUTE_CONFIG.filter((route) => route.navigation === "primary"),
);

export const ACCOUNT_CHILD_TABS = Object.freeze(
  ROUTE_CONFIG
    .filter((route) => route.navigation === "account")
    .map((route) => route.tab),
) as readonly AppTab[];

export const PATH_ALIASES = Object.freeze(
  Object.fromEntries(
    ROUTE_CONFIG.flatMap((route) => (route.aliases || []).map((alias) => [alias, route.tab])),
  ) as Record<string, AppTab>,
);

/**
 * Whether a tab lights up the account entry in both navigations. The sidebar and
 * the mobile dock must never disagree, so they read this instead of repeating it.
 */
export function isAccountAreaTab(tab: unknown): boolean {
  return tab === "mine" || ACCOUNT_CHILD_TABS.includes(tab as AppTab);
}

/**
 * Internal routes still need a stable owner in the desktop sidebar and mobile
 * dock. Keeping this mapping beside the route table prevents the two shells
 * from inventing different highlights for the same deep link.
 */
export function primaryTabForRoute(tab: unknown): AppTab | null {
  if (isAccountAreaTab(tab)) return "mine";
  if (routeDefinitionForTab(tab)?.requiresAdmin) return null;
  return routeDefinitionForTab(tab)?.navigation === "primary" ? tab as AppTab : DEFAULT_ROUTE_TAB;
}

export function routeDefinitionForTab(tab: unknown): RouteDefinition | null {
  return ROUTE_CONFIG.find((route) => route.tab === tab) || null;
}
