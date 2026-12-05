import { featuresForPlan } from "../../shared/billing.ts";
if (location.hostname !== "127.0.0.1" || location.port !== "5237") throw new Error("Local acceptance origin required");
const params = new URLSearchParams(location.search);
const owner = "notebooks-local-acceptance", prefix = `studywam-account-v1:${owner}:`;
localStorage.setItem("studywam-locale", "en");
Date.prototype.getHours = () => params.get("theme") === "night" ? 21 : 12;
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, "false");
localStorage.setItem(prefix + "thinking-mode-v1", "off");
if (!localStorage.getItem(prefix + "study-subject")) localStorage.setItem(prefix + "study-subject", "math");
const nativeFetch = window.fetch.bind(window);
const unmocked: string[] = [];
(window as unknown as { backgroundRecoveryFixture: { unmocked: string[] } }).backgroundRecoveryFixture = { unmocked };
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) throw new Error("External requests disabled in acceptance fixture");
  if (!/^\/(api\/|\.netlify\/)/.test(url.pathname)) return nativeFetch(input, init);
  const path = url.pathname.replace("/.netlify/functions/", "/api/");
  if (path.startsWith("/api/study-reply-")) return nativeFetch(`/__background${path}${url.search}`, init);
  switch (path) {
    case "/api/check-usage": return Response.json({ ok: true, allowed: true, planKey: "max", productMode: "subscriptions", features: { ...featuresForPlan("max"), cloudBackup: false }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0 });
    case "/api/account-status": return Response.json({ banned: false });
    case "/api/feedback": return Response.json({ ok: true, items: [], feedback: [], unreadCount: 0 });
    case "/api/manual-payment": return init?.body && JSON.parse(String(init.body)).action === "getAdminStatus" ? Response.json({ reason: "admin_required" }, { status: 403 }) : Response.json({ ok: true, isAdmin: false, orders: [], order: null });
    case "/api/app-settings": return Response.json({ ok: true, mode: "subscriptions" });
    case "/api/max-gift": return Response.json({ status: "ineligible" });
    case "/api/practice-generation": case "/api/card-generation": return Response.json({ jobs: [] });
    default: unmocked.push(path); return Response.json({ reason: "not_mocked", error: `Unmocked local API ${path}` }, { status: 404 });
  }
};
await import("../../src/main.tsx");
