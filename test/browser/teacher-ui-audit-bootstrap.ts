/** Teacher UI audit (docs/TEACHER_UNIFY_PLAN.md §5): real app, synthetic account, data and replies; no external requests. */
import { featuresForPlan } from "../../shared/billing.ts";
import { encodeStudyStreamEvent } from "../../shared/studyStreamEvents.ts";

if (location.hostname !== "127.0.0.1" || location.port !== "5231") throw new Error("Local audit origin required");
const params = new URLSearchParams(location.search);
const locale = params.get("locale") === "en" ? "en" : "zh";
const zh = locale === "zh";
const owner = "notebooks-local-acceptance", prefix = `studywam-account-v1:${owner}:`;
localStorage.setItem("studywam-locale", locale);
Date.prototype.getHours = () => params.get("theme") === "night" ? 21 : 12;
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, "false");
localStorage.setItem(prefix + "thinking-mode-v1", "off");
localStorage.setItem(prefix + "study-subject", "math");

if (!localStorage.getItem(prefix + "audit-seeded")) {
  const stamp = "2026-10-01T00:00:00.000Z";
  const entry = (i: number, title: string, problem: string, nextReview: string, status = "active") => ({
    id: `audit-entry-${i}`, notebookId: "audit-book", sectionId: null, title, problem,
    subject: "math", chapter: zh ? "函数" : "Functions", category: zh ? "概念错误" : "Concept", status,
    nextReview, dateAdded: stamp.slice(0, 10), updatedAt: stamp, reviewCount: 1, repetition: 1, interval: 1, easiness: 2.5, imageIds: [],
  });
  const entries = [
    entry(1, zh ? "二次函数顶点式" : "Vertex form", zh ? "已知 $y=x^2-4x+3$，求顶点坐标。" : "Find the vertex of $y=x^2-4x+3$.", "2026-10-20"),
    entry(2, zh ? "一元二次方程判别式" : "Discriminant", zh ? "方程 $x^2+kx+4=0$ 有两个相等实根，求 $k$。" : "If $x^2+kx+4=0$ has a repeated root, find $k$.", "2026-10-22"),
    entry(3, zh ? "分式方程增根" : "Extraneous roots", zh ? "解方程 $\\frac{1}{x-1}=\\frac{2}{x^2-1}$。" : "Solve $\\frac{1}{x-1}=\\frac{2}{x^2-1}$.", "2026-10-23"),
    entry(4, zh ? "函数定义域" : "Domain", zh ? "求 $y=\\sqrt{2-x}$ 的定义域。" : "Find the domain of $y=\\sqrt{2-x}$.", "2026-11-02"),
    entry(5, zh ? "一次函数图像" : "Linear graph", zh ? "画出 $y=2x-1$ 的图像。" : "Sketch $y=2x-1$.", "2026-11-10"),
    entry(6, zh ? "因式分解" : "Factoring", zh ? "分解 $x^2-9$。" : "Factor $x^2-9$.", "2026-12-01", "mastered"),
    entry(7, zh ? "绝对值不等式" : "Absolute value", zh ? "解 $|x-2|<3$。" : "Solve $|x-2|<3$.", "2026-12-05", "mastered"),
  ];
  const card = (i: number, front: string, back: string, nextReview: string) => ({
    id: `audit-card-${i}`, notebookId: "audit-book", sectionId: null, front, back, subject: "math", chapter: zh ? "函数" : "Functions",
    status: "active", nextReview, dateAdded: stamp.slice(0, 10), updatedAt: stamp, interval: 3, repetition: 1, easiness: 2.5, reviewCount: 1,
  });
  const cards = [
    card(1, zh ? "二次函数 $y=ax^2+bx+c$ 的对称轴是什么？" : "What is the axis of symmetry of $y=ax^2+bx+c$?", "$x=-\\frac{b}{2a}$", "2026-10-21"),
    card(2, zh ? "判别式等于 0 说明什么？" : "What does a zero discriminant mean?", zh ? "方程有两个相等实根。" : "A repeated real root.", "2026-10-24"),
    card(3, zh ? "分式方程为什么要检验？" : "Why check roots of rational equations?", zh ? "去分母可能产生使分母为 0 的增根。" : "Clearing denominators can add roots that zero a denominator.", "2026-11-03"),
  ];
  localStorage.setItem(prefix + "error-log", JSON.stringify(entries));
  localStorage.setItem(prefix + "flashcards", JSON.stringify(cards));
  localStorage.setItem(prefix + "notebooks-v1", JSON.stringify([{ id: "audit-book", name: zh ? "九年级数学" : "Grade 9 math", cover: "grid", sections: [], sortOrder: 0, createdAt: stamp, updatedAt: stamp }]));
  localStorage.setItem(prefix + "audit-seeded", "1");
}

const fixture = { requests: [] as Record<string, any>[], scenarios: [] as { text: string }[], unmocked: [] as string[] };
(window as unknown as { auditFixture: typeof fixture }).auditFixture = fixture;

const jobs = new Map<string, { text: string }>();
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) throw new Error("External requests disabled in audit fixture");
  if (!/^\/(api\/|\.netlify\/)/.test(url.pathname)) return nativeFetch(input, init);
  const path = url.pathname.replace("/.netlify/functions/", "/api/");
  if (path === "/api/ask-claude") {
    const payload = JSON.parse(String(init?.body));
    fixture.requests.push(payload);
    const scenario = fixture.scenarios.shift() || { text: zh ? "（夹具回复）" : "(fixture reply)" };
    const encoder = new TextEncoder();
    return new Response(new ReadableStream<Uint8Array>({
      start(channel) {
        const send = (event: any, data: any) => channel.enqueue(encoder.encode(encodeStudyStreamEvent(event, data)));
        send("start", { requestId: payload.requestKey || "audit-request" });
        for (let i = 0; i < scenario.text.length; i += 24) send("delta", { text: scenario.text.slice(i, i + 24) });
        send("done", { finishReason: "stop" });
        channel.close();
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }
  if (path === "/api/study-reply-submit") {
    const payload = JSON.parse(String(init?.body));
    fixture.requests.push(payload);
    jobs.set(payload.jobId, fixture.scenarios.shift() || { text: zh ? "（夹具回复）" : "(fixture reply)" });
    return Response.json({ jobId: payload.jobId, status: "queued", transport: "queue" });
  }
  if (path === "/api/study-reply-status") {
    const jobId = url.searchParams.get("jobId") || "", scenario = jobs.get(jobId);
    if (!scenario) return Response.json({ reason: "not_found" }, { status: 404 });
    return Response.json({ jobId, status: "succeeded", response: { statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: scenario.text }] }) } });
  }
  switch (path) {
    case "/api/check-usage": return Response.json({ ok: true, allowed: true, planKey: "max", productMode: "subscriptions", features: { ...featuresForPlan("max"), cloudBackup: false }, remaining: 2800, quotaLimit: 3000, quotaUsed: 200 });
    case "/api/account-status": return Response.json({ banned: false });
    case "/api/feedback": return Response.json({ ok: true, items: [], feedback: [], unreadCount: 0 });
    case "/api/manual-payment": {
      const action = init?.body ? JSON.parse(String(init.body)).action : "";
      return action === "getAdminStatus" ? Response.json({ reason: "admin_required" }, { status: 403 }) : Response.json({ ok: true, isAdmin: false, orders: [], order: null });
    }
    case "/api/app-settings": return Response.json({ ok: true, mode: "subscriptions" });
    case "/api/max-gift": return Response.json({ status: "ineligible" });
    case "/api/practice-generation": case "/api/card-generation": return Response.json({ jobs: [] });
    default: fixture.unmocked.push(path); return Response.json({ error: "Unmocked local API", reason: "not_mocked" }, { status: 404 });
  }
};
await import("../../src/main.tsx");
