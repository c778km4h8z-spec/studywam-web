import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { startPwaRecovery, type PwaRecovery } from "../src/pwa/recovery.ts";
import { pwaRecoveryPlugin } from "../scripts/pwaRecoveryPlugin.ts";

class Worker extends EventTarget {
  state = "installing";
  messages: unknown[] = [];
  onMessage = () => {};
  postMessage(value: unknown) { this.messages.push(value); this.onMessage(); }
  change(state: string) { this.state = state; this.dispatchEvent(new Event("statechange")); }
}
class Registration extends EventTarget {
  waiting: Worker | null = null;
  installing: Worker | null = null;
  active: Worker | null = null;
  updates = 0;
  unregisters = 0;
  onUpdate: () => Promise<unknown> = async () => this;
  onUnregister: () => Promise<boolean> = async () => true;
  update() { this.updates++; return this.onUpdate(); }
  unregister() { this.unregisters++; return this.onUnregister(); }
  install(worker: Worker) { this.installing = worker; this.dispatchEvent(new Event("updatefound")); }
  finish(worker: Worker) { this.installing = null; this.waiting = worker; worker.change("installed"); }
}
class ServiceWorkers extends EventTarget {
  controller: Worker | null = new Worker();
  registers = 0;
  lookups = 0;
  onRegister: () => Promise<Registration>;
  registration: Registration;
  constructor(registration: Registration) { super(); this.registration = registration; this.onRegister = async () => registration; }
  register() { this.registers++; return this.onRegister(); }
  async getRegistration() { this.lookups++; return this.registration; }
}
const instances: PwaRecovery[] = [];
afterEach(() => { for (const instance of instances.splice(0)) instance.dispose(); });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function environment(options: { controlled?: boolean; storage?: Map<string, string>; blocked?: boolean; href?: string; navigation?: string } = {}) {
  const registration = new Registration();
  const sw = new ServiceWorkers(registration);
  if (options.controlled === false) sw.controller = null;
  const storage = options.storage ?? new Map<string, string>();
  const win = new EventTarget() as EventTarget & {
    navigator: { serviceWorker: ServiceWorkers };
    location: URL & { replace: (url: string) => void };
    sessionStorage: { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void };
    performance: { getEntriesByType: () => { type: string }[] };
    setTimeout: typeof setTimeout;
    clearTimeout: typeof clearTimeout;
  };
  const navigations: string[] = [];
  win.navigator = { serviceWorker: sw };
  win.location = Object.assign(new URL(options.href ?? "https://studywam.com/chat?keep=1#message"), {
    replace: (url: string) => { navigations.push(url); },
  });
  win.sessionStorage = {
    getItem(key) { if (options.blocked) throw new Error("blocked"); return storage.get(key) ?? null; },
    setItem(key, value) { if (options.blocked) throw new Error("blocked"); storage.set(key, value); },
  };
  win.performance = { getEntriesByType: () => [{ type: options.navigation ?? "reload" }] };
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  const start = (wait = 20) => {
    const api = startPwaRecovery(win as unknown as Window, wait)!;
    if (api && !instances.includes(api)) instances.push(api);
    return api;
  };
  const waiting = (activate = true) => {
    const worker = new Worker();
    worker.state = "installed";
    registration.waiting = worker;
    if (activate) worker.onMessage = () => {
      registration.waiting = null;
      registration.active = worker;
      worker.change("activating");
      worker.change("activated");
    };
    return worker;
  };
  const activate = (worker: Worker) => {
    registration.installing = null;
    registration.waiting = null;
    registration.active = worker;
    worker.change("activating");
    worker.change("activated");
  };
  const error = (tagName = "SCRIPT", src = "https://studywam.com/assets/index-Ab12.js", rel = "stylesheet") => {
    const event = new Event("error");
    Object.defineProperty(event, "target", { value: { tagName, src, href: src, rel } });
    win.dispatchEvent(event);
  };
  return { win, sw, registration, storage, navigations, start, waiting, activate, error };
}

test("startup waiting worker activates once and preserves deep-link query/hash", async () => {
  const env = environment();
  const worker = env.waiting();
  env.start();
  await tick();
  assert.deepEqual(worker.messages, [{ type: "SKIP_WAITING" }]);
  assert.equal(env.navigations.length, 1);
  const url = new URL(env.navigations[0]);
  assert.equal(url.pathname, "/chat");
  assert.equal(url.searchParams.get("keep"), "1");
  assert.equal(url.hash, "#message");
  assert.ok(url.searchParams.get("__sw_recovery"));
  assert.equal(env.registration.unregisters, 0);
  assert.equal(env.sw.controller === worker, false);
});

test("startup activated worker with the old controller reloads without unregistering", async () => {
  const env = environment({ navigation: "navigate" });
  const worker = new Worker();
  worker.state = "activated";
  env.registration.active = worker;
  env.start();
  await tick();
  assert.equal(env.navigations.length, 1);
  assert.equal(env.registration.unregisters, 0);
  assert.equal(env.registration.updates, 0);
  assert.equal(env.sw.controller === worker, false);
});

test("startup activating worker with the old controller waits and then reloads on navigation", async () => {
  const env = environment({ navigation: "navigate" });
  const worker = new Worker();
  worker.state = "activating";
  env.registration.active = worker;
  env.start();
  await tick();
  assert.equal(env.navigations.length, 0);
  env.sw.controller = new Worker();
  env.sw.dispatchEvent(new Event("controllerchange"));
  assert.equal(env.registration.unregisters, 0);
  worker.change("activated");
  await tick();
  assert.equal(env.navigations.length, 1);
  assert.equal(env.registration.unregisters, 0);
});

test("an active worker matching the controller is a healthy registration", async () => {
  const env = environment();
  env.registration.active = env.sw.controller;
  env.registration.active!.state = "activated";
  const api = env.start();
  await tick();
  assert.equal(api.snapshot().updateReady, false);
  assert.equal(env.navigations.length, 0);
  assert.equal(env.registration.unregisters, 0);
});

test("registration and listeners belong to one singleton", async () => {
  const env = environment();
  assert.equal(env.start(), env.start());
  await tick();
  assert.equal(env.sw.registers, 1);
  assert.equal(env.registration.updates, 1);
});

test("startup update waits for installation before applying", async () => {
  const env = environment();
  const worker = new Worker();
  env.registration.onUpdate = async () => { env.registration.install(worker); };
  env.start();
  await tick();
  assert.equal(worker.messages.length, 0);
  worker.onMessage = () => { env.registration.waiting = null; worker.change("activated"); };
  env.registration.finish(worker);
  await tick();
  assert.equal(worker.messages.length, 1);
  assert.equal(env.navigations.length, 1);
});

test("refresh waits through installed and activating, then reloads without claim", async () => {
  const env = environment();
  const worker = new Worker();
  env.registration.onUpdate = async () => { env.registration.install(worker); };
  const api = env.start();
  await tick();
  env.registration.installing = null;
  worker.change("installed");
  worker.change("activating");
  env.registration.active = worker;
  await tick();
  assert.equal(env.navigations.length, 0);
  worker.change("activated");
  await tick();
  assert.equal(env.navigations.length, 1);
  assert.equal(api.snapshot().updateReady, true);
  assert.equal(env.registration.unregisters, 0);
  assert.equal(env.sw.controller === worker, false);
});

test("already-installing worker is observed even without a new updatefound", async () => {
  const env = environment();
  const worker = new Worker();
  env.registration.installing = worker;
  env.start();
  await tick();
  worker.onMessage = () => worker.change("activated");
  env.registration.finish(worker);
  await tick();
  assert.equal(env.navigations.length, 1);
});

test("first install is never automatically reloaded or offered as an update", async () => {
  const env = environment({ controlled: false });
  const worker = new Worker();
  env.registration.installing = worker;
  const api = env.start();
  await tick();
  env.registration.finish(worker);
  await tick();
  assert.equal(env.navigations.length, 0);
  assert.equal(worker.messages.length, 0);
  assert.equal(api.snapshot().updateReady, false);
  env.activate(worker);
  await tick();
  assert.equal(env.navigations.length, 0);
  assert.equal(api.snapshot().updateReady, false);
});

test("healthy later update shows banner and applies only on request", async () => {
  const env = environment();
  const api = env.start();
  await tick();
  let notifications = 0;
  const unsubscribe = api.subscribe(() => notifications++);
  const worker = new Worker();
  worker.onMessage = () => { env.registration.waiting = null; worker.change("activated"); };
  env.registration.install(worker);
  env.registration.finish(worker);
  assert.equal(api.snapshot().updateReady, true);
  assert.equal(worker.messages.length, 0);
  assert.equal(env.navigations.length, 0);
  await api.applyUpdate();
  assert.equal(env.navigations.length, 1);
  assert.ok(notifications > 0);
  unsubscribe();
});

test("mid-session auto activation shows banner and apply reloads without unregistering", async () => {
  const env = environment();
  const api = env.start();
  await tick();
  const worker = new Worker();
  env.registration.install(worker);
  worker.change("installed");
  env.activate(worker);
  assert.equal(api.snapshot().updateReady, true);
  assert.equal(env.navigations.length, 0);
  await api.applyUpdate();
  assert.equal(env.navigations.length, 1);
  assert.equal(env.registration.unregisters, 0);
  assert.deepEqual(worker.messages, []);
});

test("startup update/install timeout returns later updates to banner mode", async () => {
  const env = environment();
  const worker = new Worker();
  env.registration.onUpdate = () => new Promise(() => {});
  env.registration.installing = worker;
  const api = env.start(5);
  await delay(25);
  env.registration.finish(worker);
  assert.equal(api.snapshot().updateReady, true);
  assert.equal(worker.messages.length, 0);
});

for (const tag of ["SCRIPT", "LINK"]) {
  test(`controlled hashed ${tag} failure updates then unregisters and reloads`, async () => {
    const env = environment();
    env.start();
    env.error(tag, `https://studywam.com/assets/index-Ab12.${tag === "LINK" ? "css" : "js"}`);
    await tick();
    assert.equal(env.registration.unregisters, 1);
    assert.equal(env.navigations.length, 1);
  });
}

test("early asset error before register settles reuses registration", async () => {
  const env = environment();
  let finish!: (value: Registration) => void;
  env.sw.onRegister = () => new Promise((resolve) => { finish = resolve; });
  env.start();
  env.error();
  await tick();
  finish(env.registration);
  await tick();
  assert.equal(env.sw.registers, 1);
  assert.equal(env.registration.unregisters, 1);
  assert.equal(env.navigations.length, 1);
});

test("asset recovery can install and activate a worker instead of unregistering", async () => {
  const env = environment();
  env.start();
  await tick();
  env.registration.onUpdate = async () => { env.waiting(); };
  env.error();
  await tick();
  assert.equal(env.registration.unregisters, 0);
  assert.equal(env.navigations.length, 1);
});

test("asset failure uses an already activated worker without unregistering", async () => {
  const env = environment();
  const worker = new Worker();
  worker.state = "activated";
  env.registration.active = worker;
  env.start();
  env.error();
  await tick();
  assert.equal(env.navigations.length, 1);
  assert.equal(env.registration.unregisters, 0);
  assert.equal(env.registration.updates, 0);
});

test("asset failure waits for an activating worker before reloading", async () => {
  const env = environment();
  env.start();
  await tick();
  const worker = new Worker();
  worker.state = "activating";
  env.registration.active = worker;
  env.error();
  await tick();
  assert.equal(env.navigations.length, 0);
  assert.equal(env.registration.unregisters, 0);
  worker.change("activated");
  await tick();
  assert.equal(env.navigations.length, 1);
  assert.equal(env.registration.unregisters, 0);
});

test("uncontrolled, external, unhashed, icon and non-resource errors are ignored", async () => {
  const env = environment();
  env.start();
  await tick();
  env.error("SCRIPT", "https://other.com/assets/index-Ab12.js");
  env.error("SCRIPT", "https://studywam.com/assets/index.js");
  env.error("LINK", "https://studywam.com/assets/icon-Ab12.css", "icon");
  env.error("DIV");
  env.sw.controller = null;
  env.error();
  const preload = new Event("vite:preloadError", { cancelable: true });
  env.win.dispatchEvent(preload);
  await tick();
  assert.equal(preload.defaultPrevented, false);
  assert.equal(env.registration.unregisters, 0);
  assert.equal(env.navigations.length, 0);
});

test("Vite dynamic import failure is handled before application startup", async () => {
  const env = environment();
  env.start();
  const event = new Event("vite:preloadError", { cancelable: true });
  env.win.dispatchEvent(event);
  await tick();
  assert.equal(event.defaultPrevented, true);
  assert.equal(env.navigations.length, 1);
});

test("simultaneous errors and startup waiting share one recovery", async () => {
  const env = environment();
  const worker = env.waiting();
  env.start();
  env.error();
  env.error("LINK", "https://studywam.com/assets/index-Ab12.css");
  await tick();
  assert.equal(worker.messages.length, 1);
  assert.equal(env.navigations.length, 1);
});

test("register rejection falls back to the existing registration", async () => {
  const env = environment();
  const worker = env.waiting();
  env.sw.onRegister = async () => { throw new Error("offline"); };
  env.start();
  env.error();
  await tick();
  assert.equal(env.sw.lookups, 1);
  assert.equal(worker.messages.length, 1);
  assert.equal(env.navigations.length, 1);
});

test("registration and lookup rejection still provide one guarded recovery", async () => {
  const env = environment();
  env.sw.onRegister = async () => { throw new Error("offline"); };
  env.sw.getRegistration = async () => { throw new Error("lookup failed"); };
  env.start();
  env.error();
  await tick();
  assert.equal(env.navigations.length, 1);
});

test("update and unregister rejection are swallowed", async () => {
  const env = environment();
  env.registration.onUpdate = async () => { throw new Error("offline"); };
  env.registration.onUnregister = async () => { throw new Error("failed"); };
  env.start();
  env.error();
  await tick();
  assert.equal(env.registration.unregisters, 1);
  assert.equal(env.navigations.length, 1);
});

test("hung registration, update and unregister are all bounded", async () => {
  const env = environment();
  env.sw.onRegister = () => new Promise(() => {});
  env.registration.onUpdate = () => new Promise(() => {});
  env.registration.onUnregister = () => new Promise(() => {});
  env.start(5);
  env.error();
  await delay(40);
  assert.equal(env.registration.unregisters, 1);
  assert.equal(env.navigations.length, 1);
});

test("activation timeout unregisters then reloads without permanent controller listener", async () => {
  const env = environment();
  env.waiting(false);
  env.start(5);
  await delay(20);
  assert.equal(env.registration.unregisters, 1);
  assert.equal(env.navigations.length, 1);
  env.sw.controller = new Worker();
  env.sw.dispatchEvent(new Event("controllerchange"));
  assert.equal(env.navigations.length, 1);
});

test("storage guard survives reload and leaves exhausted preload errors visible", async () => {
  const storage = new Map<string, string>();
  const first = environment({ storage });
  first.start();
  first.error();
  await tick();
  const next = environment({ storage });
  const worker = next.waiting();
  next.start();
  next.error();
  const event = new Event("vite:preloadError", { cancelable: true });
  next.win.dispatchEvent(event);
  await tick();
  assert.equal(event.defaultPrevented, false);
  assert.equal(worker.messages.length, 0);
  assert.equal(next.navigations.length, 0);
});

test("blocked sessionStorage uses a persistent URL guard", async () => {
  const first = environment({ blocked: true });
  first.start();
  first.error();
  await tick();
  const next = environment({ blocked: true, href: first.navigations[0] });
  const worker = next.waiting();
  next.start();
  next.error();
  await tick();
  assert.equal(worker.messages.length, 0);
  assert.equal(next.navigations.length, 0);
});

test("active mismatch obeys the reload guard", async () => {
  const env = environment({ storage: new Map([["studywam:pwa-recovery", String(Date.now())]]) });
  const worker = new Worker();
  worker.state = "activated";
  env.registration.active = worker;
  const api = env.start();
  await tick();
  assert.equal(env.navigations.length, 0);
  assert.equal(env.registration.unregisters, 0);
  assert.equal(api.snapshot().updateReady, true);
});

test("expired URL and storage guards allow a future deployment", async () => {
  const old = String(Date.now() - 61_000);
  const env = environment({ storage: new Map([["studywam:pwa-recovery", old]]), href: `https://studywam.com/?__sw_recovery=${old}` });
  env.waiting();
  env.start();
  await tick();
  assert.equal(env.navigations.length, 1);
});

test("dispose removes error and registration listeners without later reload", async () => {
  const env = environment();
  const worker = env.waiting(false);
  const api = env.start(50);
  await tick();
  api.dispose();
  worker.change("activated");
  env.error();
  await delay(60);
  assert.equal(env.navigations.length, 0);
});

test("insecure non-local origins do not register", () => {
  const env = environment({ href: "http://studywam.com/" });
  assert.equal(env.start(), undefined);
  assert.equal(env.sw.registers, 0);
});

test("plugin injects actual bundled classic recovery before hashed entry/preloads", async () => {
  const plugin = pwaRecoveryPlugin();
  assert.equal(plugin.apply, "build");
  const hook = plugin.transformIndexHtml as { order: string; handler: (html: string) => Promise<string> };
  assert.equal(hook.order, "post");
  const html = await hook.handler('<html><head><script type="module" src="/assets/index-Ab12.js"></script><link rel="modulepreload" href="/assets/chunk-Xy12.js"></head></html>');
  const match = html.match(/<script data-pwa-recovery>([\s\S]+?)<\/script>/)!;
  assert.ok(match);
  assert.ok(html.indexOf("data-pwa-recovery") < html.indexOf('type="module"'));
  assert.ok(html.indexOf("data-pwa-recovery") < html.indexOf('rel="modulepreload"'));
  assert.doesNotMatch(match[1], /\bimport\s|\brequire\(|\/assets\/.+\.js/);
  const env = environment();
  runInNewContext(match[1], { window: env.win, URL, Set, Map, Date });
  const api = (env.win as unknown as Window).__studywamPwa!;
  instances.push(api);
  env.error();
  await tick();
  assert.equal(env.sw.registers, 1);
  assert.equal(env.navigations.length, 1);
});


test("a new update discovered on navigation uses the banner", async () => {
  const env = environment({ navigation: "navigate" });
  const worker = new Worker();
  env.registration.onUpdate = async () => { env.registration.install(worker); env.registration.finish(worker); };
  const api = env.start();
  await tick();
  assert.equal(api.snapshot().updateReady, true);
  assert.equal(worker.messages.length, 0);
  assert.equal(env.navigations.length, 0);
});

test("new worker auto activated during navigation only shows the banner", async () => {
  const env = environment({ navigation: "navigate" });
  const worker = new Worker();
  env.registration.onUpdate = async () => { env.registration.install(worker); };
  const api = env.start();
  await tick();
  env.registration.installing = null;
  worker.change("installed");
  env.activate(worker);
  await tick();
  assert.equal(api.snapshot().updateReady, true);
  assert.equal(env.navigations.length, 0);
  assert.equal(env.registration.unregisters, 0);
});

test("slow runtime installation still produces a banner after recovery timeout", async () => {
  const env = environment();
  const api = env.start(5);
  await tick();
  const worker = new Worker();
  env.registration.install(worker);
  await delay(20);
  env.registration.finish(worker);
  assert.equal(api.snapshot().updateReady, true);
  assert.equal(worker.messages.length, 0);
});

test("synchronous update and register throws still use registration fallback", async () => {
  const env = environment();
  env.sw.onRegister = () => { throw new Error("register threw"); };
  env.registration.onUpdate = () => { throw new Error("update threw"); };
  env.start();
  env.error();
  await tick();
  assert.equal(env.sw.lookups, 1);
  assert.equal(env.registration.unregisters, 1);
  assert.equal(env.navigations.length, 1);
});


test("initial URL guard survives app query cleanup when sessionStorage is blocked", async () => {
  const stamp = String(Date.now());
  const env = environment({ blocked: true, href: `https://studywam.com/chat?__sw_recovery=${stamp}` });
  const worker = env.waiting();
  env.start();
  env.win.location.href = "https://studywam.com/chat";
  env.error();
  const event = new Event("vite:preloadError", { cancelable: true });
  env.win.dispatchEvent(event);
  await tick();
  assert.equal(event.defaultPrevented, false);
  assert.equal(worker.messages.length, 0);
  assert.equal(env.registration.unregisters, 0);
  assert.equal(env.navigations.length, 0);
});
