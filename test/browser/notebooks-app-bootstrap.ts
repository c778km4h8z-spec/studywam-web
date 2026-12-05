import { featuresForPlan } from "../../shared/billing.ts";

// Only this dedicated local origin is seeded; product storage/data are untouched.
if (location.hostname !== "127.0.0.1" || location.port !== "5197") throw new Error("Local acceptance origin required");
const theme = new URLSearchParams(location.search).get("theme") || "day";
Date.prototype.getHours = () => theme === "night" ? 21 : 12;
const owner = "notebooks-local-acceptance";
const prefix = `studywam-account-v1:${owner}:`;
const stamp = "2026-09-01T00:00:00.000Z";
const notebooks = ["力学整理", "期中复习", "计算易错", "综合练习", "空白书本"].map((name, index) => ({
  id: `qa-book-${index}`, name, cover: ["ruled", "grid", "dot", "kraft", "weave"][index],
  sections: index === 0 ? [{ id: "qa-force", name: "受力分析", sortOrder: 0 }] : [],
  sortOrder: index, createdAt: stamp, updatedAt: stamp,
}));
const entries = Array.from({ length: 9 }, (_, index) => ({
  id: `qa-entry-${index}`, notebookId: index === 8 ? null : "qa-book-0", sectionId: index % 2 ? null : "qa-force",
  problem: index % 2 ? "解方程 $x^2-5x+6=0$，并说明如何用因式分解得到两个实数根。" : "质量为 $m$ 的物体在斜面上保持静止，求摩擦力。请画出受力示意图，说明重力、支持力和静摩擦力的方向，并列出沿斜面方向的平衡方程。",
  title: index % 2 ? "二次方程" : "斜面受力", subject: index % 2 ? "math" : "physics", chapter: "力学", category: index % 2 ? "" : "审题错误",
  status: "active", nextReview: "2026-09-01", dateAdded: "2026-09-01", updatedAt: stamp,
  reviewCount: 0, repetition: 0, interval: 1, easeFactor: 2.5, imageIds: [],
  stuckPoint: { text: "静摩擦力的方向需要根据物体的运动趋势来判断", source: "student", confirmed: true },
}));
const cards = [{ id: "qa-card", notebookId: "qa-book-0", front: "牛顿第二定律", back: "$F=ma$", subject: "physics", status: "active", nextReview: "2026-09-01", dateAdded: "2026-09-01", updatedAt: stamp, interval: 1, repetition: 0, easeFactor: 2.5 }];
if (!localStorage.getItem(`${prefix}qa-seeded-v1`)) {
  for (const [key, value] of Object.entries({ "error-log": entries, flashcards: cards, "notebooks-v1": notebooks })) localStorage.setItem(prefix + key, JSON.stringify(value));
  for (const key of ["migration-complete", "notebooks-migration-v1", "qa-seeded-v1"]) localStorage.setItem(prefix + key, "1");
  localStorage.setItem(prefix + "study-subject", "physics");
  localStorage.setItem(prefix + "last-notebook-v1", "qa-book-0");
}
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, "false");
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) throw new Error("External requests disabled in acceptance fixture");
  if (!url.pathname.startsWith("/api/")) return nativeFetch(input, init);
  let payload: unknown;
  switch (url.pathname) {
    case "/api/check-usage": payload = { ok: true, allowed: true, planKey: "max", productMode: "subscriptions", features: { ...featuresForPlan("max"), cloudBackup: false }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0 }; break;
    case "/api/account-status": payload = { banned: false }; break;
    case "/api/manual-payment": payload = { ok: true, isAdmin: true, orders: [] }; break;
    case "/api/app-settings": payload = { ok: true, mode: "subscriptions" }; break;
    case "/api/practice-generation":
    case "/api/card-generation":
      if (JSON.parse(String(init?.body || "{}")).action !== "list") throw new Error("Generation is disabled in acceptance fixture");
      payload = { jobs: [] }; break;
    default: throw new Error(`Unmocked local acceptance API: ${url.pathname}`);
  }
  return Response.json(payload);
};
await import("../../src/main.tsx");
