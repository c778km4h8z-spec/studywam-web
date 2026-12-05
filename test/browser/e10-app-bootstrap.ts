import { featuresForPlan } from "../../shared/billing.ts";
import { encodeSseEvent } from "../../shared/sse.ts";
if (location.hostname !== "127.0.0.1" || location.port !== "5198") throw new Error("Local E10 acceptance origin required");
const theme = new URLSearchParams(location.search).get("theme") || "day";
Date.prototype.getHours = () => theme === "night" ? 21 : 12;
const owner = "notebooks-local-acceptance"; // Reuse the existing synthetic auth boundary.
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, "false");
localStorage.setItem(`studywam-account-v1:${owner}:study-subject`, "physics");
const raw = '{"verdict":"你的思路是对的：先用前两秒的总位移减去第一秒的位移，就能得到第二秒内的位移。","correct":["能区分总位移与某一秒内的位移","正确使用匀加速直线运动公式"],"missed":["还需要说明初速度为零这一条件"],"next":"把两段位移分别写出来，再列方程求加速度。","score":{"earned":3,"total":4},"annotations":[]}\n标题：绝不能显示的内部标题';
let channel: ReadableStreamDefaultController<Uint8Array> | undefined;
let sent = 0;
const event = (kind: string, data: unknown) => channel!.enqueue(new TextEncoder().encode(encodeSseEvent(kind, data)));
(window as any).__e10 = {
  advance() { const end = raw.indexOf(',"missed"'); event("delta", { text: raw.slice(sent, end) }); sent = end; },
  finish() { event("delta", { text: raw.slice(sent) }); event("done", { finishReason: "stop" }); channel!.close(); },
};
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) throw new Error("External requests disabled in E10 acceptance fixture");
  if (!url.pathname.startsWith("/api/")) return nativeFetch(input, init);
  let payload: unknown;
  switch (url.pathname) {
    case "/api/ask-claude": {
      const body = JSON.parse(String(init?.body));
      if (!body.stream || body.mode !== "explain") throw new Error("Expected first explain stream");
      sent = 0;
      return new Response(new ReadableStream<Uint8Array>({ start(c) { channel = c; event("start", { requestId: "local-e10" }); } }), { headers: { "Content-Type": "text/event-stream" } });
    }
    case "/api/check-usage": payload = { ok: true, allowed: true, planKey: "max", productMode: "subscriptions", features: { ...featuresForPlan("max"), cloudBackup: false }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0 }; break;
    case "/api/account-status": payload = { banned: false }; break;
    case "/api/manual-payment": payload = { ok: true, isAdmin: true, orders: [] }; break;
    case "/api/app-settings": payload = { ok: true, mode: "subscriptions" }; break;
    case "/api/practice-generation":
    case "/api/card-generation": payload = { jobs: [] }; break;
    default: throw new Error(`Unmocked E10 local API: ${url.pathname}`);
  }
  return Response.json(payload);
};
await import("../../src/main.tsx");
