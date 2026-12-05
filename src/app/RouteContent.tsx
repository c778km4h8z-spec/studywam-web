import { lazy, Suspense, type ComponentProps } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AccountRoute, BackupRoute, HistoryRoute, MemoryRoute, ReportsRoute, SubscriptionRoute } from "./routePages.tsx";
import { ChatRoute, ExplainRoute, NotebookRoute, ReviewRoute } from "./lazyRoutes.ts";
import HomePage from "../home/HomePage.tsx";
import type SolveRoute from "../solve/SolveRoute.tsx";
import { pathForTab } from "../navigation.ts";
import { HELP_CENTER_ENABLED } from "../help/helpFeature.ts";
import { shellCopy } from "../copy/shell.ts";
import type NotebookRouteComponent from "../notebooks/NotebookRoute.tsx";
import type ReviewRouteComponent from "../review/ReviewRoute.tsx";
import type ChatRouteComponent from "../chat/ChatRoute.tsx";
import type ExplainRouteComponent from "../explain/ExplainRoute.tsx";

const HelpPage = lazy(() => import("../help/HelpPage.tsx"));

const ACCOUNT_ROUTE_PATH = pathForTab("mine");
const SETTINGS_ROUTE_PATH = pathForTab("settings");
const BACKUP_ROUTE_PATH = pathForTab("backup");
const SUBSCRIPTION_ROUTE_PATH = pathForTab("subscription");
const HISTORY_ROUTE_PATH = pathForTab("history");
const REPORTS_ROUTE_PATH = pathForTab("report");
const MEMORY_ROUTE_PATH = pathForTab("memory");
const NOTEBOOKS_ROUTE_PATH = pathForTab("notebooks");
const REVIEW_ROUTE_PATH = pathForTab("review");
const CHAT_ROUTE_PATH = pathForTab("chat");
const TEAMMATES_ROUTE_PATH = pathForTab("teammates");
const EXPLAIN_ROUTE_PATH = pathForTab("explain");
const SOLVE_ROUTE_PATH = pathForTab("solve");

/**
 * One bag of view data and narrow actions per visible page.
 *
 * Each entry is the route component's own props type, so a route that requires
 * a back handler or an actions object cannot be mounted without one.
 */
export interface RouteRuntime {
  readonly account: ComponentProps<typeof AccountRoute>;
  readonly backup: ComponentProps<typeof BackupRoute>;
  readonly subscription: ComponentProps<typeof SubscriptionRoute>;
  readonly history: ComponentProps<typeof HistoryRoute>;
  readonly report: ComponentProps<typeof ReportsRoute>;
  readonly memory: ComponentProps<typeof MemoryRoute>;
  readonly notebooks: ComponentProps<typeof NotebookRouteComponent>;
  readonly review: ComponentProps<typeof ReviewRouteComponent>;
  readonly chat: ComponentProps<typeof ChatRouteComponent>;
  readonly explain: ComponentProps<typeof ExplainRouteComponent>;
  readonly solve: ComponentProps<typeof SolveRoute>;
  /** Home hides the teacher conversation behind a teammate chat without leaving the route; App is told, so it can pause the teacher's timers. */
  readonly onTeacherVisibleChange?: (visible: boolean) => void;
}

/**
 * F20 H1: the teammates page is part of home now. Old links and invite links (`/teammates?with=…`, `?join=…`, `?room=…`)
 * keep working: the query string and hash go along to home, which reads them.
 */
function TeammatesRedirect() {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: SOLVE_ROUTE_PATH, search, hash }} replace />;
}

/**
 * The route table: React Router decides which page is visible.
 *
 * It renders inside App, below AppShell, because feature runtime lives above
 * the Router in App — a route unmount must never take a session, an in-flight
 * AI request or a background job with it. `runtime` is that runtime's view
 * data and its narrow actions, handed down one route at a time.
 *
 * Paths come from routeConfig through pathForTab, so this file carries no path
 * literal of its own and cannot drift from the canonical route table.
 */
export default function RouteContent({ runtime }: { runtime: RouteRuntime }) {
  // A lazy page suspends here, inside the app shell, so navigation keeps the
  // sidebar and dock instead of falling back to the full-screen boot loader.
  return (
    <Suspense fallback={<div className="msc-empty" role="status" aria-live="polite">{shellCopy.loadingShort}</div>}>
      <Routes>
        {HELP_CENTER_ENABLED && <Route path={pathForTab("help")} element={<HelpPage />} />}
        <Route path={ACCOUNT_ROUTE_PATH} element={<AccountRoute {...runtime.account} />} />
        <Route path={SETTINGS_ROUTE_PATH} element={<AccountRoute {...runtime.account} view="settings" />} />
        <Route path={BACKUP_ROUTE_PATH} element={<BackupRoute {...runtime.backup} />} />
        <Route path={SUBSCRIPTION_ROUTE_PATH} element={<SubscriptionRoute {...runtime.subscription} />} />
        <Route path={HISTORY_ROUTE_PATH} element={<HistoryRoute {...runtime.history} />} />
        <Route path={REPORTS_ROUTE_PATH} element={<ReportsRoute {...runtime.report} />} />
        <Route path={MEMORY_ROUTE_PATH} element={<MemoryRoute {...runtime.memory} />} />
        <Route path={NOTEBOOKS_ROUTE_PATH} element={<NotebookRoute {...runtime.notebooks} />} />
        <Route path={`${NOTEBOOKS_ROUTE_PATH}/:id`} element={<NotebookRoute {...runtime.notebooks} />} />
        <Route path={REVIEW_ROUTE_PATH} element={<ReviewRoute {...runtime.review} />} />
        <Route path={CHAT_ROUTE_PATH} element={<ChatRoute {...runtime.chat} />} />
        <Route path={TEAMMATES_ROUTE_PATH} element={<TeammatesRedirect />} />
        <Route path={EXPLAIN_ROUTE_PATH} element={<ExplainRoute {...runtime.explain} />} />
        <Route path={SOLVE_ROUTE_PATH} element={<HomePage solve={runtime.solve} onTeacherVisibleChange={runtime.onTeacherVisibleChange} />} />
      </Routes>
    </Suspense>
  );
}
