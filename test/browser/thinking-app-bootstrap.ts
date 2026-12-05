import { featuresForPlan } from "../../shared/billing.ts";
import { encodeSseEvent } from "../../shared/sse.ts";

// 只在这个专用本地端口运行；不会碰真实账号、真实接口或产品数据。
if (location.hostname !== "127.0.0.1" || location.port !== "5198") throw new Error("Local acceptance origin required");
const params = new URLSearchParams(location.search);
localStorage.setItem("studywam-locale", params.get("locale") || localStorage.getItem("studywam-locale") || "zh");
const theme = params.get("theme") || "day";
Date.prototype.getHours = () => theme === "night" ? 21 : 12;
localStorage.setItem("msc-cloud-backup-preference-v1:notebooks-local-acceptance", "false");
// ?think=0 模拟关闭思考：不发 thinking 事件。
const thinkMs = Number(params.get("thinkMs") || 4200);
const thinking = params.get("think") !== "0";

function thinkingReply(): Response {
  const encoder = new TextEncoder();
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => controller.enqueue(encoder.encode(encodeSseEvent(event, data)));
      send("start", { requestId: "thinking-acceptance" });
      if (thinking) send("thinking", {});
      await wait(thinkMs);
      for (const piece of ["先别急着算。", "题目里哪个量是已知的，", "哪个量是要求的？"]) {
        send("delta", { text: piece });
        await wait(250);
      }
      send("usage", { usage: { allowed: true, remaining: 999, planKey: "max", features: featuresForPlan("max") } });
      send("done", { finishReason: "stop" });
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) throw new Error("External requests disabled in acceptance fixture");
  if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/.netlify/")) return nativeFetch(input, init);
  let payload: unknown;
  switch (url.pathname) {
    case "/api/ask-claude": return thinkingReply();
    case "/api/check-usage": payload = { ok: true, allowed: true, planKey: "max", productMode: "subscriptions", features: { ...featuresForPlan("max"), cloudBackup: false }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0 }; break;
    case "/api/account-status": payload = { banned: false }; break;
    case "/api/feedback": payload = { ok: true, items: [], feedback: [], unreadCount: 0 }; break;
    case "/api/manual-payment": payload = { ok: true, isAdmin: false, orders: [], order: null }; break;
    case "/api/app-settings": payload = { ok: true, mode: "subscriptions" }; break;
    case "/api/practice-generation":
    case "/api/card-generation": payload = { jobs: [] }; break;
    default: return Response.json({ error: "Not mocked", reason: "not_mocked" }, { status: 404 });
  }
  return Response.json(payload);
};
await import("../../src/main.tsx");
