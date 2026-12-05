// 学习记忆第 2 批的完整应用本地验收：真实 main.tsx、侧栏 / 底栏与路由，登录与接口使用本地合成数据。
import { featuresForPlan } from "../../shared/billing.ts";
if (location.hostname !== "127.0.0.1" || location.port !== "5196") throw new Error("Local memory acceptance origin required");
const params = new URLSearchParams(location.search);
const theme = params.get("theme") || "day";
const plan = params.get("plan") || "plus";
Date.prototype.getHours = () => theme === "night" ? 21 : 12;
const owner = "notebooks-local-acceptance"; // 复用已有的合成登录边界。
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, "false");
const at = "2026-09-19T08:00:00.000Z";
let seq = 0;
const memories = plan === "free" ? [] : [
  { id: "00000000-0000-4000-8000-000000000001", source: "user", kind: "other", subject: null, content: "讲题时请不要用英文术语，全部用中文。", evidence: [], createdAt: at, updatedAt: at, lastUsedAt: null },
  { id: "00000000-0000-4000-8000-000000000002", source: "ai", kind: "preference", subject: "physics", content: "喜欢先画受力图，再列公式；每次只提示一步。", evidence: [{ type: "entry", id: "e1" }], createdAt: at, updatedAt: at, lastUsedAt: null },
  { id: "00000000-0000-4000-8000-000000000003", source: "ai", kind: "goal", subject: null, content: "11 月中旬期中考试，复习重点是电学。", evidence: [{ type: "conversation", id: "s1" }], createdAt: at, updatedAt: at, lastUsedAt: null },
  { id: "00000000-0000-4000-8000-000000000004", source: "ai", kind: "misconception", subject: "physics", content: "多次把静摩擦力的方向判断成与运动方向相反，斜面题尤其容易错。", evidence: [], createdAt: at, updatedAt: at, lastUsedAt: null },
];
const limit = plan === "free" ? 0 : 50;
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) throw new Error("External requests disabled in memory acceptance fixture");
  if (!url.pathname.startsWith("/api/")) return nativeFetch(input, init);
  let payload: unknown;
  switch (url.pathname) {
    case "/api/memory": {
      const body = JSON.parse(String(init?.body || "{}"));
      if (body.action === "add") memories.push({ id: `00000000-0000-4000-8000-1000000000${String(++seq).padStart(2, "0")}`, source: "user", kind: "other", subject: body.subject || null, content: body.content, evidence: [], createdAt: at, updatedAt: at, lastUsedAt: null });
      if (body.action === "delete") memories.splice(memories.findIndex((m) => m.id === body.id), 1);
      if (body.action === "clearAll") memories.splice(0);
      payload = { ok: true, memories, count: memories.length, limit, writable: limit > 0 };
      break;
    }
    case "/api/ask-claude": {
      // 第 4 批：模拟一轮带记忆工具的回答——先流出可见回答，回答结束后发 memory 事件（§6.4）。
      const id = `00000000-0000-4000-8000-2000000000${String(++seq).padStart(2, "0")}`;
      const content = "学生希望讲题时先给一个生活中的例子，再讲定义。";
      memories.push({ id, source: "ai", kind: "preference", subject: null, content, evidence: [], createdAt: at, updatedAt: at, lastUsedAt: null });
      const event = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
      const wire = event("start", { requestId: "memory-local" })
        + event("delta", { text: "好的。加速度描述的是速度变化得有多快：汽车从静止起步，一秒内速度从 0 变到 3 米每秒，加速度就是 3 米每二次方秒。" })
        + event("usage", { usage: { remaining: 999 } })
        + event("memory", { operations: [{ op: "add", memoryId: id, content }] })
        + event("done", { finishReason: "stop" });
      return new Response(wire, { headers: { "Content-Type": "text/event-stream" } });
    }
    case "/api/check-usage": payload = { ok: true, allowed: true, planKey: plan, productMode: "subscriptions", features: { ...featuresForPlan(plan), cloudBackup: false }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0 }; break;
    case "/api/account-status": payload = { banned: false }; break;
    case "/api/manual-payment": payload = { ok: true, isAdmin: false, orders: [] }; break;
    case "/api/app-settings": payload = { ok: true, mode: "subscriptions" }; break;
    case "/api/practice-generation":
    case "/api/card-generation": payload = { jobs: [] }; break;
    case "/api/cloud-backup": payload = { ok: true, lastSyncAt: null }; break;
    default: throw new Error(`Unmocked memory local API: ${url.pathname}`);
  }
  return Response.json(payload);
};
await import("../../src/main.tsx");
