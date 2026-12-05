import { featuresForPlan } from "../../shared/billing.ts";
import { encodeSseEvent } from "../../shared/sse.ts";

if (location.hostname !== "127.0.0.1" || location.port !== "5209") throw new Error("Local acceptance origin required");
const params = new URLSearchParams(location.search);
localStorage.setItem("studywam-locale", params.get("locale") || "zh");
Date.prototype.getHours = () => params.get("theme") === "night" ? 21 : 12;
const owner = "notebooks-local-acceptance";
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, "false");
localStorage.setItem(`studywam-account-v1:${owner}:thinking-mode-v1`, "off");

export type NodeEvaluationScenario = {
  text: string;
  finish?: "done" | "error";
  holdAfter?: number;
};
const fixture = {
  requests: [] as Record<string, any>[],
  scenarios: [] as NodeEvaluationScenario[],
  jobs: new Map<string, { payload: Record<string, any>; scenario: NodeEvaluationScenario }>(),
  cancels: 0, deltaCount: 0, held: false,
  release: () => {},
  unmocked: [] as string[],
  mutations: 0,
  leaks: [] as string[],
};
(window as unknown as { nodeEvaluationFixture: typeof fixture }).nodeEvaluationFixture = fixture;
// Sample every rendered change, including transient frames between delta delivery.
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
    const scenario = fixture.scenarios.shift() || { text: "Fixture fallback reply." };
    const encoder = new TextEncoder();
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const response = new Response(new ReadableStream<Uint8Array>({
      start(channel) {
        const send = (event: string, data: unknown) => channel.enqueue(encoder.encode(encodeSseEvent(event, data)));
        send("start", { requestId: payload.requestKey || "fixture-request" });
        let index = 0;
        const advance = () => {
          if (cancelled) return;
          if (index === scenario.holdAfter && !fixture.held) {
            fixture.held = true;
            fixture.release = () => { scenario.holdAfter = undefined; fixture.held = false; advance(); };
            return;
          }
          if (index < scenario.text.length) {
            send("delta", { text: scenario.text[index++] }); fixture.deltaCount++;
            timer = setTimeout(advance, 8);
          } else {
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
    return response;
  }
  // Follow-ups with a synthetic image use the actual persisted-job client path.
  if (path === "/api/study-reply-submit") {
    const payload = JSON.parse(String(init?.body)); fixture.requests.push(payload);
    fixture.jobs.set(payload.jobId, { payload, scenario: fixture.scenarios.shift() || { text: "Fixture image reply." } });
    return Response.json({ jobId: payload.jobId, status: "queued", transport: "queue" });
  }
  if (path === "/api/study-reply-status") {
    const jobId = url.searchParams.get("jobId") || "";
    const job = fixture.jobs.get(jobId);
    if (!job) throw new Error("Unknown synthetic image job");
    return Response.json({ jobId, status: "succeeded", response: { statusCode: 200,
      body: JSON.stringify({ content: [{ type: "text", text: job.scenario.text }] }) } });
  }
  switch (path) {
    case "/api/check-usage": return Response.json({ ok: true, allowed: true, planKey: "max", productMode: "subscriptions", features: { ...featuresForPlan("max"), cloudBackup: false }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0 });
    case "/api/account-status": return Response.json({ banned: false });
    case "/api/feedback": return Response.json({ ok: true, items: [], feedback: [], unreadCount: 0 });
    case "/api/manual-payment": {
      const action = init?.body ? JSON.parse(String(init.body)).action : "";
      if (action === "getAdminStatus") return Response.json({ reason: "admin_required" }, { status: 403 });
      return Response.json({ ok: true, isAdmin: false, orders: [], order: null });
    }
    case "/api/app-settings": return Response.json({ ok: true, mode: "subscriptions" });
    case "/api/max-gift": return Response.json({ status: "ineligible" });
    case "/api/practice-generation": case "/api/card-generation": return Response.json({ jobs: [] });
    default:
      fixture.unmocked.push(path);
      return Response.json({ error: "Unmocked local API", reason: "not_mocked" }, { status: 404 });
  }
};
await import("../../src/main.tsx");
