import { featuresForPlan } from "../../shared/billing.ts";
import type { CloudRecord } from "../../src/cloudStudySync.ts";
if (location.origin !== "http://127.0.0.1:5198") throw new Error("Local acceptance origin required");
const owner = "notebooks-local-acceptance";
const prefix = `studywam-account-v1:${owner}:`;
const stamp = "2026-10-01T10:01:00.000Z";
const theme = new URLSearchParams(location.search).get("theme") || "day";
Date.prototype.getHours = () => theme === "night" ? 21 : 12;
const fixture = { owner, fail: true, pushes: 0, pulls: 0, requests: [] as Record<string, any>[], cloud: [] as CloudRecord[], external: [] as string[], controller: null as any };
(window as any).cloudSyncFixFixture = fixture;
if (!localStorage.getItem(`${prefix}sync-fixture-seeded`)) {
  const book = { id: "qa-book", name: "同步验证", cover: "grid", sections: [], sortOrder: 0, createdAt: stamp, updatedAt: stamp };
  const entry = { id: "qa-entry", notebookId: book.id, sectionId: null, problem: "检查云同步恢复", subject: "math", status: "active", dateAdded: "2026-10-01", updatedAt: stamp, imageIds: [] };
  for (const [key, value] of Object.entries({ "error-log": [entry], flashcards: [], "notebooks-v1": [book] })) localStorage.setItem(prefix + key, JSON.stringify(value));
  for (const key of ["migration-complete", "notebooks-migration-v1", "sync-fixture-seeded"]) localStorage.setItem(prefix + key, "1");
}
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, "true");
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) { fixture.external.push(url.href); throw new Error("External requests disabled in acceptance fixture"); }
  if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/.netlify/functions/")) return nativeFetch(input, init);
  const body = JSON.parse(String(init?.body || "{}")); fixture.requests.push({ path: url.pathname, ...body });
  if (url.pathname === "/.netlify/functions/cloud-backup") {
    if (body.action === "pull") { fixture.pulls += 1; return Response.json({ ok: true, records: fixture.cloud, hasMore: false, pullMode: "full", syncedAt: new Date().toISOString() }); }
    if (body.action === "push") {
      fixture.pushes += 1;
      if (fixture.fail) return Response.json({ reason: "internal_error", error: "Local simulated service unavailable" }, { status: 503 });
      for (const record of body.records as CloudRecord[]) {
        const index = fixture.cloud.findIndex((r) => r.recordType === record.recordType && r.localId === record.localId);
        if (index < 0) fixture.cloud.push(record); else fixture.cloud[index] = record;
      }
      return Response.json({ ok: true, action: "push", received: body.records.length, pushed: body.records.length, skipped: 0, failed: [], syncedAt: new Date().toISOString() });
    }
    if (body.action === "status") {
      const counts = Object.fromEntries(["mistake", "flashcard", "notebook", "history"].map((type) => [type, fixture.cloud.filter((r) => r.recordType === type && !r.deletedAt).length]));
      return Response.json({ ok: true, counts, lastSyncAt: new Date().toISOString(), enabled: true });
    }
    throw new Error("Unknown cloud fixture action");
  }
  let payload: unknown;
  switch (url.pathname) {
    case "/api/check-usage": payload = { ok: true, allowed: true, planKey: "max", productMode: "subscriptions", features: { ...featuresForPlan("max"), wrongBookImagesCloud: false }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0 }; break;
    case "/api/account-status": payload = { banned: false }; break;
    case "/api/manual-payment": payload = { ok: true, isAdmin: true, orders: [] }; break;
    case "/api/app-settings": payload = { ok: true, mode: "subscriptions" }; break;
    case "/api/conversations":
      if (body.action !== "list") throw new Error("No complete conversations or paid generations in this fixture");
      payload = { ok: true, rows: [], nextOffset: null }; break;
    case "/.netlify/functions/wrong-book-images": payload = { ok: true, images: [] }; break;
    case "/api/practice-generation":
    case "/api/card-generation":
      if (body.action !== "list") throw new Error("Generation is disabled in acceptance fixture");
      payload = { jobs: [] }; break;
    default: throw new Error(`Unmocked local acceptance API: ${url.pathname}`);
  }
  return Response.json(payload);
};
await import("../../src/main.tsx");
