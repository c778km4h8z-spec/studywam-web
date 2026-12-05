import { featuresForPlan } from "../../shared/billing.ts";
import { encodeSseEvent } from "../../shared/sse.ts";
import type { SearchStatus } from "../../shared/webSearch.ts";

if (location.hostname !== "127.0.0.1" || location.port !== "5212") throw new Error("Local acceptance origin required");
const params = new URLSearchParams(location.search);
const owner = params.get("owner") || "web-search-local-a";
localStorage.setItem("studywam-locale", params.get("locale") || "zh");
Date.prototype.getHours = () => params.get("theme") === "night" ? 21 : 12;
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, "false");
localStorage.setItem(`studywam-account-v1:${owner}:thinking-mode-v1`, "off");

export type WebSearchScenario = {
  text: string;
  preface?: string;
  search?: { status?: SearchStatus };
  holdSearch?: boolean;
  finish?: "done" | "error";
};
const fixture = {
  requests: [] as Record<string, any>[], scenarios: [] as WebSearchScenario[],
  held: false, release: () => {}, cancels: 0,
  unmocked: [] as string[], external: [] as string[],
  jobs: new Map<string, { payload: Record<string, any>; scenario: WebSearchScenario; completed: boolean }>(),
};
(window as unknown as { webSearchFixture: typeof fixture }).webSearchFixture = fixture;

function streamReply(payload: Record<string, any>, scenario: WebSearchScenario, signal?: AbortSignal | null, jobId?: string, completed?: () => void) {
  const encoder = new TextEncoder();
  let cancelled = false, timer: ReturnType<typeof setTimeout> | undefined;
  return new Response(new ReadableStream<Uint8Array>({
    start(channel) {
      const send = (event: string, data: unknown) => channel.enqueue(encoder.encode(encodeSseEvent(event, data)));
      send("start", { requestId: jobId || payload.requestKey || "fixture-search" });
      if (scenario.preface) send("delta", { text: scenario.preface });
      const answer = () => {
        if (cancelled) return;
        if (scenario.search) send("search", scenario.search);
        let offset = scenario.preface?.length || 0;
        const next = () => {
          if (cancelled) return;
          if (offset < scenario.text.length) {
            send("delta", { text: scenario.text.slice(offset, offset + 8) }); offset += 8;
            timer = setTimeout(next, 8);
          } else {
            send(scenario.finish === "error" ? "error" : "done", scenario.finish === "error"
              ? { code: "stream_failed", usageRefunded: true } : { finishReason: "stop", ...(jobId ? { result: {
                content: [{ type: "text", text: scenario.text }], ...(scenario.search ? { searchStatus: scenario.search.status } : {}),
              } } : {}) });
            completed?.();
            channel.close();
          }
        };
        next();
      };
      const search = () => {
        if (cancelled) return;
        if (scenario.search) send("search", { status: "searching" });
        if (scenario.holdSearch) {
          fixture.held = true;
          fixture.release = () => { fixture.held = false; answer(); };
        } else timer = setTimeout(answer, 40);
      };
      // Let the app deliver a preface before asking for sources, like a tool call
      // arriving after an initial model delta. This exercises post-text status UI.
      timer = setTimeout(search, scenario.preface ? 100 : 0);
      signal?.addEventListener("abort", () => {
        if (cancelled) return;
        cancelled = true; fixture.cancels++; fixture.held = false; clearTimeout(timer);
        channel.error(new DOMException("Fixture stream stopped", "AbortError"));
      }, { once: true });
    },
    cancel() { if (!cancelled) fixture.cancels++; cancelled = true; fixture.held = false; clearTimeout(timer); },
  }), { headers: { "Content-Type": "text/event-stream" } });
}

const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) { fixture.external.push(url.href); throw new Error("External requests disabled in acceptance fixture"); }
  if (!/^\/(api\/|\.netlify\/)/.test(url.pathname)) return nativeFetch(input, init);
  const path = url.pathname.replace("/.netlify/functions/", "/api/");
  if (path === "/api/ask-claude") {
    const payload = JSON.parse(String(init?.body)); fixture.requests.push(payload);
    const scenario = fixture.scenarios.shift();
    if (!scenario) throw new Error("No queued synthetic search response");
    return streamReply(payload, scenario, init?.signal);
  }
  if (path === "/api/study-reply-submit") {
    const payload = JSON.parse(String(init?.body)); fixture.requests.push(payload);
    const scenario = fixture.scenarios.shift();
    if (!scenario) throw new Error("No queued synthetic search job response");
    fixture.jobs.set(payload.jobId, { payload, scenario, completed: false });
    return Response.json({ jobId: payload.jobId, status: "queued", transport: "stream" });
  }
  if (path === "/api/study-reply-status") {
    const jobId = url.searchParams.get("jobId") || "", job = fixture.jobs.get(jobId);
    if (!job) throw new Error("Unknown synthetic search job");
    if (!job.completed) return Response.json({ jobId, status: "queued", transport: "stream" });
    return Response.json({ jobId, status: "succeeded", response: { statusCode: 200,
      body: JSON.stringify({ content: [{ type: "text", text: job.scenario.text }],
        ...(job.scenario.search ? { searchStatus: job.scenario.search.status } : {}) }) } });
  }
  if (path === "/api/study-reply-stream") {
    const jobId = url.searchParams.get("jobId") || "", job = fixture.jobs.get(jobId);
    if (!job) throw new Error("Unknown synthetic search stream");
    return streamReply(job.payload, job.scenario, init?.signal, jobId, () => { job.completed = true; });
  }
  switch (path) {
    case "/api/check-usage": {
      const planKey = params.get("plan") === "free" ? "free" : "max";
      return Response.json({ ok: true, allowed: true, planKey, productMode: "subscriptions", features: { ...featuresForPlan(planKey), cloudBackup: false }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0,
        ...(params.get("search") === "off" ? {} : { webSearchEnabled: true }) });
    }
    case "/api/account-status": return Response.json({ banned: false });
    case "/api/feedback": return Response.json({ ok: true, items: [], feedback: [], unreadCount: 0 });
    case "/api/manual-payment": return Response.json({ ok: true, isAdmin: false, orders: [], order: null });
    case "/api/app-settings": return Response.json({ ok: true, mode: "subscriptions" });
    case "/api/max-gift": return Response.json({ status: "ineligible" });
    case "/api/practice-generation": case "/api/card-generation": return Response.json({ jobs: [] });
    default: fixture.unmocked.push(path); return Response.json({ error: "Unmocked local API", reason: "not_mocked" }, { status: 404 });
  }
};
await import("../../src/main.tsx");
