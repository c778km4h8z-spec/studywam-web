import { featuresForPlan } from "../../shared/billing.ts";

if (location.hostname !== "127.0.0.1" || !["5198", "5199"].includes(location.port)) {
  throw new Error("F10 fixture requires its isolated localhost origin");
}
const query = new URLSearchParams(location.search);
const theme = query.get("theme") === "night" ? "night" : "day";
const locale = query.get("locale") === "zh" ? "zh" : "en";
const scenario = query.get("scenario") || "cards";
const owner = "f10-local-acceptance";
const prefix = `studywam-account-v1:${owner}:`;
const stamp = "2026-10-01T00:00:00.000Z";
const targetId = "msg-1790812800000-stuck";
Date.prototype.getHours = () => theme === "night" ? 21 : 12;
localStorage.setItem("studywam-locale", locale);
const seed = query.get("seed") || "initial";

if (localStorage.getItem(prefix + "fixture-seed") !== seed) {
  const { clearHistorySessions, saveHistorySession, saveWrongBookImage } = await import("../../src/localStudyStorage.ts");
  const { clearReviewCheckpoint } = await import("../../src/review/reviewCheckpoint.ts");
  await clearHistorySessions(owner);
  await clearReviewCheckpoint(owner);
  const historyId = scenario === "missing-source" ? "f10-deleted-history" : "f10-source-history";
  const stuck = locale === "zh" ? "约分时，不能把加法中的某一项单独约掉。" : "Only a common factor of the whole numerator and denominator can be cancelled.";
  const entry = {
    id: "f10-source-entry", notebookId: "f10-book", sectionId: null,
    title: locale === "zh" ? "分式约分" : "Cancelling algebraic fractions",
    problem: locale === "zh" ? "化简 $\\frac{x+2}{x}$，解释为什么不能直接约去 $x$。" : "Simplify $\\frac{x+2}{x}$ and explain why you cannot cancel the $x$ terms.",
    subject: "math", chapter: "代数", category: "概念错误", status: "active",
    nextReview: scenario === "mixed" ? "2026-01-01" : "2099-01-01", dateAdded: stamp.slice(0, 10), updatedAt: stamp,
    reviewCount: 0, repetition: 0, interval: 1, easiness: 2.5, imageIds: [], historySessionId: historyId,
    stuckPoint: { text: stuck, source: "student", confirmed: true, evidenceMessageId: targetId },
  };
  const cards = Array.from({ length: scenario === "single" ? 1 : 2 }, (_, index) => ({
    id: `f10-card-${index}`, notebookId: "f10-book", sectionId: null,
    front: index === 0
      ? locale === "zh" ? "分式约分时，可以约掉分子中的任意一项吗？\n请先想一想 $\\frac{x+2}{x}$。" : "Can you cancel any term in the numerator of a fraction?\nFirst recall what happens in $\\frac{x+2}{x}$."
      : locale === "zh" ? "约分需要满足什么条件？" : "What condition must hold before cancelling factors?",
    back: locale === "zh" ? "不能。只有分子和分母的公因子才可以约去。$\\frac{x+2}{x}=1+\\frac{2}{x}$（$x\\ne0$）。" : "No. You may cancel only a common factor of the entire numerator and denominator. $\\frac{x+2}{x}=1+\\frac{2}{x}$ for $x\\ne0$.",
    subject: "math", chapter: "代数", status: "active", nextReview: "2026-01-02", dateAdded: stamp.slice(0, 10), updatedAt: stamp,
    interval: 6, repetition: 2, easiness: 2.5, reviewCount: 2,
    ...(scenario === "unlinked" ? {} : { sourceEntryId: entry.id }),
  }));
  // Source IDs point to a real stored user turn, including an older turn that the transcript normally collapses.
  const messages: Record<string, unknown>[] = [{ id: "msg-1790812800000-question", role: "user", content: entry.problem }];
  for (let turn = 0; turn < 7; turn += 1) {
    messages.push({ id: `msg-1790812800000-teacher${turn}`, role: "assistant", content: locale === "zh" ? `第 ${turn + 1} 步：先区分加法中的项和乘法中的因子。` : `Step ${turn + 1}: distinguish additive terms from multiplicative factors.` });
    messages.push({ id: turn === 1 ? targetId : `msg-1790812800000-student${turn}`, role: "user", content: turn === 1
      ? locale === "zh" ? "我把分子里的 x 和分母里的 x 约掉，得到 2，这一步哪里不对？" : "I cancelled the x in the numerator and denominator and got 2. Why is this step wrong?"
      : locale === "zh" ? `我的第 ${turn + 1} 次尝试：先把整个分子看成一个整体。` : `My attempt ${turn + 1}: first treat the entire numerator as a whole.` });
  }
  if (scenario === "images") {
    const canvas = document.createElement("canvas");
    canvas.width = 420;
    canvas.height = 180;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fffaf0";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#26231e";
    context.font = "36px serif";
    context.textAlign = "center";
    context.fillText("x + 2", 210, 64);
    context.fillText("x", 210, 116);
    context.fillRect(155, 77, 110, 2);
    context.font = "16px sans-serif";
    context.fillText("Synthetic source image: cancel factors only", 210, 158);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("PNG fixture unavailable")), "image/png"));
    await saveWrongBookImage({ ownerId: owner, id: "f10-synthetic-image", blob, createdAt: stamp });
    const target = messages.find(message => message.id === targetId)!;
    target.imageIds = ["f10-synthetic-image"];
    messages.find(message => message.id === "msg-1790812800000-student0")!.imageIds = ["f10-synthetic-image"];
  }
  if (scenario !== "missing-source") await saveHistorySession({
    id: historyId, ownerId: owner, title: entry.title, type: "solve", subject: "math", createdAt: stamp, updatedAt: stamp,
    wrongBookEntryId: entry.id, completed: true,
    messages: scenario === "missing-target" ? messages.filter(message => message.id !== targetId) : messages,
  });
  for (const [key, value] of Object.entries({ "error-log": [entry], flashcards: cards,
    "notebooks-v1": [{ id: "f10-book", name: locale === "zh" ? "代数回忆" : "Algebra recall", cover: "grid", sections: [], sortOrder: 0, createdAt: stamp, updatedAt: stamp }],
  })) localStorage.setItem(prefix + key, JSON.stringify(value));
  for (const key of ["migration-complete", "notebooks-migration-v1"]) localStorage.setItem(prefix + key, "1");
  localStorage.setItem(prefix + "study-subject", "math");
  localStorage.setItem(prefix + "last-notebook-v1", "f10-book");
  localStorage.setItem(prefix + "fixture-seed", seed);
}
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, "false");
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) throw new Error("External network is disabled in F10 acceptance");
  if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/.netlify/functions/")) return nativeFetch(input, init);
  const path = url.pathname.replace("/.netlify/functions/", "/api/");
  document.body.dataset.f10ApiCalls = String(Number(document.body.dataset.f10ApiCalls || 0) + 1);
  switch (path) {
    case "/api/check-usage": return Response.json({ ok: true, allowed: true, planKey: "max", productMode: "subscriptions", features: { ...featuresForPlan("max"), cloudBackup: false }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0 });
    case "/api/account-status": return Response.json({ banned: false });
    case "/api/max-gift": return Response.json({ status: "ineligible" });
    case "/api/feedback": return Response.json({ ok: true, items: [], feedback: [], unreadCount: 0 });
    case "/api/manual-payment": return Response.json({ ok: true, isAdmin: false, orders: [] });
    case "/api/app-settings": return Response.json({ ok: true, mode: "subscriptions" });
    case "/api/practice-generation":
    case "/api/card-generation":
      if (JSON.parse(String(init?.body || "{}")).action !== "list") throw new Error("Generation disabled in F10 acceptance");
      return Response.json({ jobs: [] });
    default: throw new Error(`Unmocked F10 API: ${path}`);
  }
};
await import("../../src/main.tsx");
