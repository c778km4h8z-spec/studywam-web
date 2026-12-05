import { featuresForPlan } from "../../shared/billing.ts";

// Only this dedicated local origin is seeded; product storage/data are untouched.
if (location.hostname !== "127.0.0.1" || location.port !== "5197") throw new Error("Local acceptance origin required");
localStorage.setItem("studywam-locale", new URLSearchParams(location.search).get("locale") || localStorage.getItem("studywam-locale") || "zh");
const theme = new URLSearchParams(location.search).get("theme") || localStorage.getItem("qa-theme") || "day";
localStorage.setItem("qa-theme", theme);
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
const paymentState = new URLSearchParams(location.search).get("paystate") || "none";
let paymentOrder: Record<string, unknown> | null = paymentState === "none" ? null : { orderId: "qa-payment-order", status: paymentState, planKey: "plus", amountCents: 990, proofRegistered: paymentState !== "created" };
const fixtureAdmin = new URLSearchParams(location.search).get("ordinary") !== "1";
const fixtureGift = { visible: localStorage.getItem("qa-gift-visible") !== "false", status: new URLSearchParams(location.search).get("gift") || "ineligible", claims: 0, statuses: 0, failFirst: false };
const giftBlocker = new URLSearchParams(location.search).get("giftBlocker");
(window as unknown as { fixtureGift: typeof fixtureGift }).fixtureGift = fixtureGift;
const giftEnds = new Date(Date.now() + 30 * 86400000).toISOString();
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) throw new Error("External requests disabled in acceptance fixture");
  if (!url.pathname.startsWith("/api/")) return nativeFetch(input, init);
  let payload: unknown;
  switch (url.pathname) {
    case "/api/max-gift": {
      if (JSON.parse(String(init?.body || "{}")).action === "status") fixtureGift.statuses++;
      if (new Headers(init?.headers).get("Authorization")?.includes("other-owner")) return Response.json({status:"ineligible"});
      if (JSON.parse(String(init?.body || "{}")).action === "claim") {
        fixtureGift.claims++;
        await new Promise(resolve => setTimeout(resolve, 150));
        if (fixtureGift.failFirst && fixtureGift.claims === 1) return Response.json({error:"Fixture retry"},{status:503});
        fixtureGift.status = "active";
      }
      payload = { status: !fixtureGift.visible && !["active", "claimed"].includes(fixtureGift.status) ? "unavailable" : fixtureGift.status,
        ...(fixtureGift.status === "busy" ? {blockers: giftBlocker === "order" ? [{kind:"order",orderId:"qa-payment-order",state:paymentOrder?.status || "created"}] : [{kind:"study",state:"provider_completed",count:1,needsHelp:true}]} : {}),
        ...(fixtureGift.status === "active" ? { endsAt: giftEnds, queued: [{planKey:"pro",startsAt:giftEnds,endsAt:new Date(Date.now()+40*86400000).toISOString(),source:"paused"}] } : {}) }; break;
    }
    case "/api/ask-claude": payload = { text: JSON.parse(String(init?.body || "{}")).mode === "explain" ? JSON.stringify({ verdict: "Check the last step", correct: ["Subtracting two is appropriate"], missed: ["State why equality is preserved"], next: "Explain the operation", takeaway: "Apply the same operation on both sides" }) : "Which operation would isolate x?", usage: { allowed: true, remaining: 999, planKey: "max", features: featuresForPlan("max") } }; break;
    case "/api/check-usage": payload = { ...(fixtureGift.status === "active" ? {maxGiftEndsAt:giftEnds} : {}), ok: true, allowed: true, planKey: location.pathname === "/subscription" && fixtureGift.status !== "active" ? "free" : "max", productMode: "subscriptions", features: { ...featuresForPlan("max"), cloudBackup: false }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0 }; break;
    case "/api/account-status": payload = { banned: false }; break;
    case "/api/feedback": payload = { ok: true, items: [], feedback: [], unreadCount: 0 }; break;
    case "/api/manual-payment": {
      const body = JSON.parse(String(init?.body || "{}"));
      if (body.action === "getAdminStatus" && !fixtureAdmin) return Response.json({ error: "Not an admin", reason: "not_admin" }, { status: 403 });
      if (body.action === "activate") return Response.json({ error: "Test activation unavailable", reason: "test_unavailable" }, { status: 503 });
      if (body.action === "submitPayment") paymentOrder = { orderId: "qa-payment-order", status: "created", planKey: "plus", amountCents: 990 };
      if (body.action === "attachProof") paymentOrder = { ...paymentOrder, proofRegistered: true };
      if (body.action === "finalizePaymentSubmission") paymentOrder = { ...paymentOrder, status: "pending_review" };
      if (body.action === "cancelOrder") { paymentOrder = null; if (giftBlocker === "order") fixtureGift.status = "eligible"; }
      payload = { ok: true, isAdmin: fixtureAdmin, orders: [], order: body.topup ? null : paymentOrder }; break;
    }
    case "/api/app-settings": {
      const body = JSON.parse(String(init?.body || "{}"));
      if (body.action === "setMaxGiftVisibility") { fixtureGift.visible = body.visible; localStorage.setItem("qa-gift-visible", String(body.visible)); }
      payload = { ok: true, mode: "subscriptions", visible: fixtureGift.visible }; break;
    }
    case "/api/practice-generation":
    case "/api/card-generation":
      if (JSON.parse(String(init?.body || "{}")).action !== "list") throw new Error("Generation is disabled in acceptance fixture");
      payload = { jobs: [] }; break;
    default: throw new Error(`Unmocked local acceptance API: ${url.pathname}`);
  }
  return Response.json(payload);
};
await import("../../src/main.tsx");
