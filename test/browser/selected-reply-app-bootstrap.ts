/** Reuse character SSE, hold/release/cancel, synthetic accounts and network guards. */
import type { TeachingReply5cdScenario } from "./teaching-reply-5cd-app-bootstrap.ts";

export type SelectedReplyFixture = {
  requests: Record<string, any>[];
  scenarios: TeachingReply5cdScenario[];
  cancels: number;
  deltaCount: number;
  held: boolean;
  heldAt: number;
  release: () => void;
  leaks: string[];
  metadataLeaks: string[];
  unmocked: string[];
};

await import("./teaching-reply-5cd-app-bootstrap.ts");
const fixtureWindow = window as unknown as {
  teachingReply5cdFixture: SelectedReplyFixture;
  selectedReplyFixture: SelectedReplyFixture;
};
fixtureWindow.selectedReplyFixture = fixtureWindow.teachingReply5cdFixture;

// Image followups exercise the existing submit/status client channel. The
// fixture is an immediately completed synthetic Queue job, not a real Queue.
const baseFetch = window.fetch.bind(window);
const imageJobs = new Map<string, TeachingReply5cdScenario>();
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  const path = url.pathname.replace("/.netlify/functions/", "/api/");
  if (url.origin === location.origin && path === "/api/study-reply-submit") {
    const payload = JSON.parse(String(init?.body));
    const scenario = fixtureWindow.selectedReplyFixture.scenarios.shift();
    if (!scenario) throw new Error("No queued synthetic image response");
    fixtureWindow.selectedReplyFixture.requests.push(payload);
    imageJobs.set(payload.jobId, scenario);
    return Response.json({ jobId: payload.jobId, status: "queued", transport: "queue" });
  }
  if (url.origin === location.origin && path === "/api/study-reply-status") {
    const jobId = url.searchParams.get("jobId") || "", scenario = imageJobs.get(jobId);
    if (!scenario) throw new Error("Unknown synthetic image job");
    return Response.json({ jobId, status: "succeeded", response: { statusCode: 200,
      body: JSON.stringify({ content: [{ type: "text", text: scenario.text }] }) } });
  }
  return baseFetch(input, init);
};

const trace: Record<string, unknown>[] = [];
(window as unknown as { selectedReplyTrace: typeof trace }).selectedReplyTrace = trace;
function recordEvent(event: Event) {
  queueMicrotask(() => {
    if (trace.length >= 1000) return;
    const selection = document.getSelection(), anchor = selection?.anchorNode;
    const body = (anchor?.nodeType === 1 ? anchor as Element : anchor?.parentElement)?.closest<HTMLElement>("[data-reply-quote-body]");
    const scroller = document.querySelector<HTMLElement>(".msc-feedback-scroll, .msc-conversation-scroll");
    const target = event.target instanceof Element ? event.target : null;
    const ancestors: Record<string, unknown>[] = [];
    for (let parent = body?.parentElement || scroller; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (/(auto|scroll|hidden|clip)/.test(`${style.overflowX} ${style.overflowY}`)) ancestors.push({
        tag: parent.tagName, class: parent.className, scrollTop: parent.scrollTop, scrollLeft: parent.scrollLeft });
    }
    trace.push({ event: event.type, at: performance.now(), selection: selection?.toString().slice(0, 160),
      status: document.querySelector(".msc-reply-quote-status")?.textContent || "", toolbar: !!document.querySelector(".msc-reply-quote-selection-button"),
      scrollTop: scroller?.scrollTop, scrollHeight: scroller?.scrollHeight, clientHeight: scroller?.clientHeight,
      bodyTop: body?.getBoundingClientRect().top, active: document.activeElement?.tagName,
      eventTarget: target ? `${target.tagName}.${target.className}` : event.target === document ? "document" : "window",
      targetScrollTop: target?.scrollTop, targetScrollLeft: target?.scrollLeft,
      windowScrollX: window.scrollX, windowScrollY: window.scrollY, ancestors });
  });
}
document.addEventListener("selectionchange", recordEvent);
window.addEventListener("scroll", recordEvent, true);
window.addEventListener("resize", recordEvent);
