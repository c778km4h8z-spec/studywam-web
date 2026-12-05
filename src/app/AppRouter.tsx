import { lazy } from "react";
import { RouteAccessGuard } from "./routeGuards.tsx";

/**
 * The Router host.
 *
 * React Router is the only source of truth for navigation: the address bar
 * decides which page is visible (see RouteContent), while App stays mounted
 * for the whole session so feature runtime, in-flight AI requests, batch
 * polling and drafts survive navigation.
 *
 * The guard is a sibling of App rather than a wrapper: it only redirects a
 * denied address and must not sit between the account runtime and App.
 */
const App = lazy(() => import("../App.tsx"));

export default function AppRouter() {
  return (
    <>
      <RouteAccessGuard />
      <App />
    </>
  );
}
