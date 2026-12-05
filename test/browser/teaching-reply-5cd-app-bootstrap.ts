import { featuresForPlan } from "../../shared/billing.ts";
import { encodeStudyStreamEvent } from "../../shared/studyStreamEvents.ts";

if (location.hostname !== "127.0.0.1" || location.port !== "5213") throw new Error("Local acceptance origin required");
const params = new URLSearchParams(location.search);
const owner = "notebooks-local-acceptance", prefix = `studywam-account-v1:${owner}:`;
localStorage.setItem("studywam-locale", params.get("locale") || "zh");
Date.prototype.getHours = () => params.get("theme") === "night" ? 21 : 12;
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, "false");
localStorage.setItem(prefix + "thinking-mode-v1", "off");
if (!localStorage.getItem(prefix + "study-subject")) localStorage.setItem(prefix + "study-subject", "math");

export type TeachingReply5cdScenario = { text: string; finish?: "done" | "error"; holdAfter?: number; holdPoints?: number[] };
const fixture = {
  requests: [] as Record<string, any>[], scenarios: [] as TeachingReply5cdScenario[],
  cancels: 0, deltaCount: 0, held: false, heldAt: -1, release: () => {},
  mutations: 0, leaks: [] as string[], metadataLeaks: [] as string[], unmocked: [] as string[],
  rafTrace: [] as Record<string, unknown>[], readDom,
};
(window as unknown as { teachingReply5cdFixture: typeof fixture }).teachingReply5cdFixture = fixture;
new MutationObserver(() => {
  fixture.mutations++;
  const text = document.body.innerText;
  if (/(?:node-eval|<\s*\/?\s*node(?:-[a-z]*)?|schemaVersion|"verdict"|"source"\s*:\s*"ai")/i.test(text)) fixture.leaks.push(text);
  if (params.get("legacy") !== "1" && /<\/?(?:已正确待确认|题目原文)|Synthetic transcript|Title:\s*Synthetic probe title/i.test(text)) fixture.metadataLeaks.push(text);
}).observe(document.body, { childList: true, subtree: true, characterData: true });

function readDom() {
  const answer = [...document.querySelectorAll<HTMLElement>("[data-study-message-id]")].at(-1);
  return { text: answer?.innerText || "", formulas: [...(answer?.querySelectorAll(".katex annotation") || [])].map(el => el.textContent),
    answerClass: answer?.className || "", animation: answer ? getComputedStyle(answer).animationName : "none",
    order: [...(answer?.childNodes || [])].map(node => node instanceof HTMLElement && node.matches(".msc-diagram") ? "diagram" : node.textContent?.trim()).filter(Boolean),
    waiting: [...document.querySelectorAll<HTMLElement>(".msc-line-item-pending, .msc-thinking-status")].filter(el => el.getClientRects().length > 0)
      .map(el => ({ text: el.innerText, hidden: el.getAttribute("aria-hidden"), motion: el.querySelector(".msc-bounce")?.getAttribute("data-motion") })),
    diagrams: [...(answer?.querySelectorAll<HTMLElement>(".msc-diagram") || [])].map(el => ({ state: el.getAttribute("data-state"),
      text: el.innerText, svg: el.querySelectorAll('svg[role="img"]').length,
      before: !!el.previousSibling, after: !!el.nextSibling })) };
}
let previousFrame = "";
function observeFrame() {
  const dom = readDom(), encoded = JSON.stringify(dom);
  if (encoded !== previousFrame && fixture.rafTrace.length < 5000) {
    fixture.rafTrace.push({ request: fixture.requests.length, deltaCount: fixture.deltaCount, heldAt: fixture.heldAt, dom }); previousFrame = encoded;
  }
  requestAnimationFrame(observeFrame);
}
requestAnimationFrame(observeFrame);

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
    if (!scenario) throw new Error("No queued synthetic teaching response");
    const encoder = new TextEncoder();
    let cancelled = false, index = 0;
    const holds = new Set(scenario.holdPoints || (scenario.holdAfter === undefined ? [] : [scenario.holdAfter]));
    let timer: ReturnType<typeof setTimeout> | undefined;
    return new Response(new ReadableStream<Uint8Array>({
      start(channel) {
        const send = <K extends import("../../shared/studyStreamEvents.ts").StudyStreamEventName>(event: K, data: import("../../shared/studyStreamEvents.ts").StudyStreamEventData[K]) => channel.enqueue(encoder.encode(encodeStudyStreamEvent(event, data)));
        send("start", { requestId: payload.requestKey || "fixture-request" });
        const advance = () => {
          if (cancelled) return;
          if (holds.has(index)) {
            holds.delete(index); fixture.held = true; fixture.heldAt = index;
            fixture.release = () => { fixture.held = false; fixture.heldAt = -1; advance(); };
            return;
          }
          if (index < scenario.text.length) {
            send("delta", { text: scenario.text[index++] });
            fixture.deltaCount++;
            timer = setTimeout(advance, 2);
          } else {
            if (scenario.finish === "error") send("error", { code: "stream_failed", usageRefunded: true });
            else send("done", { finishReason: "stop" });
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
