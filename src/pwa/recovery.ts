// This module also runs before the application bundle; keep it dependency-free.
export interface PwaRecovery {
  snapshot(): { updateReady: boolean; applying: boolean };
  subscribe(listener: () => void): () => void;
  applyUpdate(): Promise<void>;
  dispose(): void;
}

declare global {
  interface Window { __studywamPwa?: PwaRecovery }
}

const GUARD_KEY = "studywam:pwa-recovery";
const GUARD_QUERY = "__sw_recovery";
const GUARD_MS = 60_000;
const WAIT_MS = 8_000;

export function startPwaRecovery(win: Window, waitMs = WAIT_MS): PwaRecovery | undefined {
  if (win.__studywamPwa) return win.__studywamPwa;
  const sw = win.navigator.serviceWorker;
  if (!sw || (win.location.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(win.location.hostname))) return undefined;

  let registration: ServiceWorkerRegistration | undefined;
  let startup = true;
  let disposed = false;
  let updateReady = false;
  let applying = false;
  let recovering: Promise<void> | undefined;
  let reloading = false;
  const listeners = new Set<() => void>();
  const cleanup = new Set<() => void>();
  const watchedWorkers = new Map<ServiceWorker, () => void>();
  const initialGuardTimestamp = new URL(win.location.href).searchParams.get(GUARD_QUERY);
  const initiallyControlled = Boolean(sw.controller);
  const refreshing = (win.performance?.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
  const notify = () => { for (const listener of listeners) listener(); };
  const activeMismatch = (current: ServiceWorkerRegistration | undefined) =>
    Boolean(current?.active && current.active !== sw.controller && ["activating", "activated"].includes(current.active.state));
  const activeUpdate = (current: ServiceWorkerRegistration | undefined) =>
    activeMismatch(current) && current?.active?.state === "activated";
  const hasUpdate = (current: ServiceWorkerRegistration | undefined) =>
    Boolean(sw.controller && (current?.waiting || activeUpdate(current)));
  const publishUpdate = () => {
    if (disposed || startup) return;
    const ready = hasUpdate(registration);
    if (ready !== updateReady) {
      updateReady = ready;
      notify();
    }
  };

  function bounded<T>(promise: Promise<T>): Promise<T | undefined> {
    return new Promise((resolve) => {
      const timer = win.setTimeout(() => finish(undefined), waitMs);
      const cancel = () => finish(undefined);
      const finish = (value: T | undefined) => {
        win.clearTimeout(timer);
        cleanup.delete(cancel);
        resolve(value);
      };
      cleanup.add(cancel);
      promise.then(finish, () => finish(undefined));
    });
  }

  const attempt = <T>(operation: () => Promise<T>) => bounded(Promise.resolve().then(operation));

  function guarded(): boolean {
    const now = Date.now();
    const recent = (value: string | null) => {
      const timestamp = Number(value);
      return timestamp > 0 && now >= timestamp && now - timestamp < GUARD_MS;
    };
    if (recent(initialGuardTimestamp) || recent(new URL(win.location.href).searchParams.get(GUARD_QUERY))) return true;
    try { return recent(win.sessionStorage.getItem(GUARD_KEY)); } catch { return false; }
  }

  function reload(automatic: boolean) {
    if (disposed || reloading || (automatic && guarded())) return;
    reloading = true;
    const stamp = String(Date.now());
    try { win.sessionStorage.setItem(GUARD_KEY, stamp); } catch { /* URL survives blocked storage. */ }
    const url = new URL(win.location.href);
    url.searchParams.set(GUARD_QUERY, stamp);
    // Always carry the guard across navigation, even if storage availability changes.
    win.location.replace(url.href);
  }

  function waitForWorker(worker: ServiceWorker, activating = false): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (success: boolean) => {
        worker.removeEventListener("statechange", changed);
        sw.removeEventListener("controllerchange", controlled);
        win.clearTimeout(timer);
        cleanup.delete(cancel);
        resolve(success);
      };
      const changed = () => {
        if (worker.state === "redundant") done(false);
        else if (worker.state === "activated" || (!activating && registration?.waiting === worker)) done(true);
      };
      const previousController = sw.controller;
      const controlled = () => { if (sw.controller === worker && sw.controller !== previousController) done(true); };
      const cancel = () => done(false);
      const timer = win.setTimeout(cancel, waitMs);
      cleanup.add(cancel);
      worker.addEventListener("statechange", changed);
      if (activating) sw.addEventListener("controllerchange", controlled);
      changed();
    });
  }

  function watchInstalling() {
    const worker = registration?.installing ?? (registration?.active?.state === "activating" ? registration.active : null);
    if (!worker || watchedWorkers.has(worker)) return;
    for (const stop of watchedWorkers.values()) stop();
    const changed = () => {
      publishUpdate();
      if (["activated", "redundant"].includes(worker.state)) stop();
    };
    const stop = () => {
      worker.removeEventListener("statechange", changed);
      watchedWorkers.delete(worker);
      cleanup.delete(stop);
    };
    watchedWorkers.set(worker, stop);
    cleanup.add(stop);
    worker.addEventListener("statechange", changed);
    changed();
  }

  async function findRegistration(): Promise<ServiceWorkerRegistration | undefined> {
    let found = await attempt(() => sw.register("/sw.js", { scope: "/" }));
    // A stale/missing sw.js may reject register while an old registration still controls us.
    if (!found && !disposed) found = await attempt(() => sw.getRegistration("/"));
    if (!found || disposed) return undefined;
    registration = found;
    found.addEventListener("updatefound", watchInstalling);
    cleanup.add(() => found.removeEventListener("updatefound", watchInstalling));
    watchInstalling();
    publishUpdate();
    return found;
  }

  // Start registering immediately, while the early resource-error listeners are installed below.
  const registered = findRegistration().catch(() => undefined);

  function recover(automatic: boolean, checkUpdate: boolean): Promise<void> {
    if (recovering) return recovering;
    if (disposed || reloading || (automatic && guarded())) return Promise.resolve();
    applying = true;
    notify();
    recovering = (async () => {
      const current = registration ?? await registered;
      if (disposed) return;
      if (activeUpdate(current)) { reload(automatic); return; }
      if (current && checkUpdate && !current.waiting && !activeMismatch(current)) await attempt(() => current.update());
      if (current?.installing && !current.waiting) await waitForWorker(current.installing);
      if (current?.active?.state === "activating" && !current.waiting) await waitForWorker(current.active, true);
      if (disposed) return;
      if (activeUpdate(current)) { reload(automatic); return; }
      const waiting = current?.waiting;
      if (waiting) {
        const activated = waitForWorker(waiting, true);
        try { waiting.postMessage({ type: "SKIP_WAITING" }); } catch { /* Fall back below. */ }
        if (await activated) { reload(automatic); return; }
      }
      if (disposed) return;
      if (current) await attempt(() => current.unregister());
      reload(automatic);
    })().catch(async () => {
      if (disposed) return;
      if (registration) await attempt(() => registration!.unregister());
      reload(automatic);
    }).finally(() => {
      recovering = undefined;
      applying = false;
      updateReady = hasUpdate(registration);
      if (!disposed) notify();
    });
    return recovering;
  }

  const assetError = (event: Event) => {
    const target = event.target as HTMLScriptElement | HTMLLinkElement | null;
    if (!sw.controller || !target || !["SCRIPT", "LINK"].includes(target.tagName)) return;
    if (target.tagName === "LINK" && (target as HTMLLinkElement).rel !== "stylesheet") return;
    const source = target.tagName === "SCRIPT" ? (target as HTMLScriptElement).src : (target as HTMLLinkElement).href;
    try {
      const url = new URL(source, win.location.href);
      if (url.origin === win.location.origin && /^\/assets\/.+-[\w-]+\.(?:m?js|css)$/.test(url.pathname)) void recover(true, true);
    } catch { /* Ignore malformed/non-resource errors. */ }
  };
  const preloadError = (event: Event) => {
    if (!sw.controller || guarded()) return;
    event.preventDefault();
    void recover(true, true);
  };
  win.addEventListener("error", assetError, true);
  win.addEventListener("vite:preloadError", preloadError);
  cleanup.add(() => win.removeEventListener("error", assetError, true));
  cleanup.add(() => win.removeEventListener("vite:preloadError", preloadError));

  const api: PwaRecovery = {
    snapshot: () => ({ updateReady, applying }),
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    applyUpdate: () => recover(false, true),
    dispose() {
      disposed = true;
      for (const stop of [...cleanup]) stop();
      cleanup.clear();
      listeners.clear();
      delete win.__studywamPwa;
    },
  };
  win.__studywamPwa = api;

  void (async () => {
    const current = await registered;
    if (!current || disposed) return;
    if (initiallyControlled && (current.waiting || activeMismatch(current))) {
      await recover(true, false);
      return;
    }
    await attempt(() => current.update());
    if (current.installing) await waitForWorker(current.installing);
    if (current.active?.state === "activating" && !current.waiting) await waitForWorker(current.active, true);
    if (hasUpdate(current) && initiallyControlled && refreshing && !disposed) await recover(true, false);
  })().catch(() => {}).finally(() => {
    startup = false;
    publishUpdate();
  });
  return api;
}

export function getPwaRecovery(): PwaRecovery | undefined {
  return typeof window === "undefined" ? undefined : window.__studywamPwa;
}
