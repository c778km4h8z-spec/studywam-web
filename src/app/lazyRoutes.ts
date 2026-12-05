import { lazy } from "react";

// Home (the teacher conversation) is the landing page and stays in the main chunk. The other study pages
// load on first visit, and are fetched in the background once the app is idle so
// that the first visit is usually already cached.
const loadNotebookRoute = () => import("../notebooks/NotebookRoute.tsx");
const loadReviewRoute = () => import("../review/ReviewRoute.tsx");
const loadChatRoute = () => import("../chat/ChatRoute.tsx");
const loadExplainRoute = () => import("../explain/ExplainRoute.tsx");
const loadTeammatesRoute = () => import("../teammates/TeammatesPage.tsx");

export const NotebookRoute = lazy(loadNotebookRoute);
export const ReviewRoute = lazy(loadReviewRoute);
export const ChatRoute = lazy(loadChatRoute);
export const ExplainRoute = lazy(loadExplainRoute);

// F20 H1: the teammates page is no longer a route of its own; home (src/home/HomePage.tsx) loads it itself once it has painted the
// teacher. It stays in this list so the idle prefetch warms the same module for home.
function preloadStudyRoutes() {
  for (const load of [loadExplainRoute, loadReviewRoute, loadNotebookRoute, loadChatRoute, loadTeammatesRoute]) void load().catch(() => {});
}

if (typeof window !== "undefined") {
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(preloadStudyRoutes, { timeout: 4000 });
  else window.setTimeout(preloadStudyRoutes, 2000);
}
