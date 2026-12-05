import { featuresForPlan } from "../../shared/billing.ts";
import { encodeSseEvent } from "../../shared/sse.ts";
if (location.hostname !== "127.0.0.1" || location.port !== "5195") throw new Error("Local acceptance origin required");
const params = new URLSearchParams(location.search);
localStorage.setItem("studywam-locale", params.get("locale") || localStorage.getItem("studywam-locale") || "zh");
Date.prototype.getHours = () => params.get("theme") === "night" ? 21 : 12;
const owner = "notebooks-local-acceptance";
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, "false");
localStorage.setItem(`studywam-account-v1:${owner}:thinking-mode-v1`, "off");
const fixture = { requests: [] as Record<string, any>[], cancels: 0 };
(window as unknown as { annotationMathFixture: typeof fixture }).annotationMathFixture = fixture;
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) throw new Error("External requests disabled in acceptance fixture");
  if (!/^\/(api\/|\.netlify\/)/.test(url.pathname)) return nativeFetch(input, init);
  const path = url.pathname.replace("/.netlify/functions/", "/api/");
  if (path === "/api/ask-claude") {
    const payload = JSON.parse(String(init?.body)); fixture.requests.push({ ...payload, localeHeader: new Headers(init?.headers).get("x-studywam-locale") });
    const encoder = new TextEncoder();
    return new Response(new ReadableStream<Uint8Array>({
      start(channel) {
        const send = (event: string, data: unknown) => channel.enqueue(encoder.encode(encodeSseEvent(event, data)));
        send("start", { requestId: payload.requestKey || "fixture-request" });
        const point = localStorage.getItem("studywam-locale") === "en"
          ? "When expanding -A(2-t^2), the positive A term is +At^2; writing -A t^2 gives the coefficient the wrong sign."
          : "通分展开后 -A(2-t^2) 展开成正 A 项应为 +At^2，学生写成 -A t^2 导致系数符号出错";
        const answer = fixture.requests.length === 1 ? "Which operation would isolate $t^2$?"
          : `<node-evaluation>${JSON.stringify({schemaVersion:1, source:"ai", verdict:"stuck", stuckPoint:point, slipKind:"careless"})}</node-evaluation>\nCheck $t^2$. Which sign should this term have?`;
        send("delta", { text: answer }); send("done", { finishReason: "stop" }); channel.close();
      }, cancel() { fixture.cancels++; return new Promise(() => {}); },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }
  switch (path) {
    case "/api/check-usage": return Response.json({ ok: true, allowed: true, planKey: "max", productMode: "subscriptions", features: { ...featuresForPlan("max"), cloudBackup: false }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0 });
    case "/api/account-status": return Response.json({ banned: false });
    case "/api/feedback": return Response.json({ ok: true, items: [], feedback: [], unreadCount: 0 });
    case "/api/manual-payment": return Response.json({ ok: true, isAdmin: false, orders: [], order: null });
    case "/api/app-settings": return Response.json({ ok: true, mode: "subscriptions" });
    case "/api/max-gift": return Response.json({ status: "ineligible" });
    case "/api/practice-generation": case "/api/card-generation": return Response.json({ jobs: [] });
    default: return Response.json({ error: "Unmocked local API", reason: "not_mocked" }, { status: 404 });
  }
};
await import("../../src/main.tsx");
