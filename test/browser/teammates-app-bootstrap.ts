import { featuresForPlan } from "../../shared/billing.ts";
if (location.hostname !== "127.0.0.1" || location.port !== "5240") throw new Error("Local acceptance origin required");
const params = new URLSearchParams(location.search);
const owner = "notebooks-local-acceptance", prefix = `studywam-account-v1:${owner}:`;
localStorage.setItem("studywam-locale", params.get("locale") === "zh" ? "zh" : "en");
Date.prototype.getHours = () => params.get("theme") === "night" ? 21 : 12;
// cloud=pro|plus|free: the account's plan, with cloud backup on, against the server's real conversation handler.
const cloudPlan = params.get("cloud");
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, cloudPlan ? "true" : "false");
localStorage.setItem(prefix + "thinking-mode-v1", "off");
if (!localStorage.getItem(prefix + "study-subject")) localStorage.setItem(prefix + "study-subject", "math");
localStorage.setItem(`studywam-new-device-import-seen:${owner}`, "1");
if (params.get("classroom") === "1" && !localStorage.getItem(prefix + "qa-classroom-seeded")) {
  const stamp = "2026-10-15T00:00:00Z";
  localStorage.setItem(prefix + "notebooks-v1", JSON.stringify(["a", "b"].map(id => ({ id: `qa-class-${id}`, name: `Classroom Book ${id.toUpperCase()}`, cover: "ruled", sections: [], sortOrder: id === "a" ? 0 : 1, createdAt: stamp, updatedAt: stamp }))));
  for (const key of ["notebooks-migration-v1", "migration-complete", "qa-classroom-seeded"]) localStorage.setItem(prefix + key, "1");
}

const nativeFetch = window.fetch.bind(window);
const unmocked: string[] = [];
(window as unknown as { teammatesFixture: { unmocked: string[] } }).teammatesFixture = { unmocked };
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) throw new Error("External requests disabled in acceptance fixture");
  if (!/^\/(api\/|\.netlify\/)/.test(url.pathname)) return nativeFetch(input, init);
  const path = url.pathname.replace("/.netlify/functions/", "/api/");
  if (path.startsWith("/api/study-reply-")) return nativeFetch(`/__background${path}${url.search}`, init);
  if (path === "/api/batch-check-status") return nativeFetch(`/__background${path}${url.search}`, init);
  switch (path) {
    case "/api/check-usage": return Response.json({ ok: true, allowed: true, planKey: cloudPlan || "max", productMode: "subscriptions", notebookStudyAccess: { enabled: true, writable: true },
      features: { ...featuresForPlan(cloudPlan || "max"), cloudBackup: Boolean(cloudPlan && cloudPlan !== "free") }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0 });
    case "/api/conversations": return cloudPlan ? nativeFetch(`/__background/api/conversations${url.search}`, init) : Response.json({ ok: true, row: null });
    case "/api/notebook-study": {
      const body = JSON.parse(String(init?.body || "{}"));
      if (!["qa-class-a", "qa-class-b"].includes(body.notebookId)) return Response.json({ reason: "notebook_not_found" }, { status: 404 });
      return Response.json({ settings: { notebookId: body.notebookId, brief: "Use a concrete example and check every equality.", updatedAt: "2026-10-15T00:00:00Z" }, writable: true });
    }
    case "/api/notebook-materials": {
      if (url.searchParams.get("part") === "pages") return Response.json({ version: 1, pages: [{ page: 1, status: "ready", source: "text", text: "Subtracting the same quantity on both sides preserves equality." }], outline: [] });
      const body = JSON.parse(String(init?.body || "{}"));
      return Response.json({ materials: [{ id: "11111111-1111-4111-8111-111111111111", notebookId: body.notebookId, title: "Equality notes", pageCount: 1, kind: "note", status: "ready", hasPages: true }], writable: true, quota: {} });
    }
    case "/api/memory": return nativeFetch("/__background/api/memory", init);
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
