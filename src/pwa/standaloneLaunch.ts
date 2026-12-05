/**
 * A home-screen launch always opens on the solve page (2026-10-17: on iPhone the app kept opening on the review page).
 * iOS may launch a home-screen web app at the address it was added from instead of the manifest's start_url, so a
 * cold launch in standalone mode on any other plain path is sent to "/". Returning from the background keeps the page
 * (sessionStorage survives it), and addresses with a query or hash (sign-in links, deep links) are left alone.
 */
const LAUNCHED_KEY = "studywam-standalone-launched";

type LaunchEnv = {
  standalone: boolean;
  location: Pick<Location, "pathname" | "search" | "hash">;
  storage: Pick<Storage, "getItem" | "setItem"> | null;
  replace: (path: string) => void;
};

export function startStandaloneAtHome(env: LaunchEnv): boolean {
  if (!env.standalone) return false;
  let launched = false;
  try { launched = env.storage?.getItem(LAUNCHED_KEY) === "1"; env.storage?.setItem(LAUNCHED_KEY, "1"); } catch { /* private mode: treat as a fresh launch once */ }
  const { pathname, search, hash } = env.location;
  if (launched || pathname === "/" || search || hash) return false;
  env.replace("/");
  return true;
}

export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  const displayMode = typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches;
  // navigator.standalone is iOS Safari's own flag; it is not in the standard DOM types.
  return displayMode || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function installStandaloneLaunch(): void {
  let storage: Storage | null = null;
  try { storage = window.sessionStorage; } catch { /* unavailable */ }
  startStandaloneAtHome({ standalone: isStandaloneDisplay(), location: window.location, storage,
    replace: path => window.history.replaceState(window.history.state, "", path) });
}
