import { featuresForPlan } from "../../shared/billing.ts";
import { encodeSseEvent } from "../../shared/sse.ts";
import { createDiagramStreamFilter, studentDiagramText } from "../../shared/diagramMessage.ts";
import { normalizeDiagramForbidList } from "../../shared/practiceForbid.ts";

if (location.hostname !== "127.0.0.1" || location.port !== "5210") throw new Error("Local acceptance origin required");
const params = new URLSearchParams(location.search);
const owner = "notebooks-local-acceptance", prefix = `studywam-account-v1:${owner}:`;
localStorage.setItem("studywam-locale", params.get("locale") || "zh");
Date.prototype.getHours = () => params.get("theme") === "night" ? 21 : 12;
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, "false");
localStorage.setItem(prefix + "thinking-mode-v1", "off");
if (!localStorage.getItem(prefix + "study-subject")) localStorage.setItem(prefix + "study-subject", "chemistry");

export type OnDemandDiagramScenario = { text: string; finish?: "done" | "error"; holdAfter?: number };
const fixture = {
  requests: [] as Record<string, any>[], scenarios: [] as OnDemandDiagramScenario[],
  cancels: 0, deltaCount: 0, held: false, release: () => {},
  mutations: 0, leaks: [] as string[], unmocked: [] as string[], audits: [] as unknown[],
};
(window as unknown as { onDemandDiagramFixture: typeof fixture }).onDemandDiagramFixture = fixture;
new MutationObserver(() => {
  fixture.mutations++;
  const text = document.body.innerText;
  if (/(?:node-eval|<\s*\/?\s*node(?:-[a-z]*)?|schemaVersion|"verdict"|"source"\s*:\s*"ai")/i.test(text)) fixture.leaks.push(text);
}).observe(document.body, { childList: true, subtree: true, characterData: true });

const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) throw new Error("External requests disabled in acceptance fixture");
  if (!/^\/(api\/|\.netlify\/)/.test(url.pathname)) return nativeFetch(input, init);
  const path = url.pathname.replace("/.netlify/functions/", "/api/");
  if (path === "/api/ask-claude") {
    const payload = JSON.parse(String(init?.body));
    fixture.requests.push(payload);
    const scenario = fixture.scenarios.shift();
    if (!scenario) throw new Error("No queued synthetic diagram response");
    const filter = createDiagramStreamFilter({
      student: studentDiagramText(Array.isArray(payload.messages) ? payload.messages : []),
      forbid: normalizeDiagramForbidList(payload.diagramForbid) ?? undefined,
    }, (code, reasons) => fixture.audits.push({ code, reasons }));
    const encoder = new TextEncoder();
    let cancelled = false, index = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return new Response(new ReadableStream<Uint8Array>({
      start(channel) {
        const send = (event: string, data: unknown) => channel.enqueue(encoder.encode(encodeSseEvent(event, data)));
        send("start", { requestId: payload.requestKey || "fixture-request" });
        const advance = () => {
          if (cancelled) return;
          if (index === scenario.holdAfter && !fixture.held) {
            fixture.held = true;
            fixture.release = () => { scenario.holdAfter = undefined; fixture.held = false; advance(); };
            return;
          }
          if (index < scenario.text.length) {
            const text = filter.push(scenario.text[index++]);
            if (text) send("delta", { text });
            fixture.deltaCount++;
            timer = setTimeout(advance, 2);
          } else {
            if (scenario.finish !== "error") { const text = filter.finish(); if (text) send("delta", { text }); }
            send(scenario.finish === "error" ? "error" : "done", scenario.finish === "error"
              ? { code: "stream_failed", usageRefunded: true } : { finishReason: "stop" });
            channel.close();
          }
        };
        advance();
        init?.signal?.addEventListener("abort", () => {
          if (cancelled) return;
          cancelled = true; fixture.cancels++; fixture.held = false; clearTimeout(timer);
          channel.error(new DOMException("Fixture stream stopped", "AbortError"));
        }, { once: true });
      },
      cancel() { if (!cancelled) fixture.cancels++; cancelled = true; fixture.held = false; clearTimeout(timer); },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }
  switch (path) {
    case "/api/check-usage": return Response.json({ ok: true, allowed: true, planKey: "max", productMode: "subscriptions", features: { ...featuresForPlan("max"), cloudBackup: false }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0 });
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
