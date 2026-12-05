import type { StudyTiming } from "../../shared/studyTiming.ts";

/** Observe only this reply's rendered DOM. A frame opportunity is not proof of
 * physical pixels; hidden tabs / clipped history do not count as visible. */
export function observeAnswerVisibility(timing: StudyTiming | undefined, messageId: string | undefined, signal?: AbortSignal, resolveElement?: () => HTMLElement | null) {
  if (!timing || (!messageId && !resolveElement) || typeof document === "undefined" || typeof MutationObserver === "undefined"
    || typeof requestAnimationFrame !== "function" || signal?.aborted) return () => {};
  let frame: number | undefined;
  let stopped = false;
  const cleanup = () => {
    stopped = true;
    observer.disconnect();
    clearTimeout(deadline);
    if (frame !== undefined) cancelAnimationFrame(frame);
    document.removeEventListener("visibilitychange", schedule);
    document.removeEventListener("scroll", schedule, true);
    signal?.removeEventListener("abort", cleanup);
  };
  const visible = () => {
    if (document.visibilityState !== "visible") return false;
    const el = resolveElement ? resolveElement() : Array.from(document.querySelectorAll<HTMLElement>("[data-study-message-id]"))
      .find(node => node.dataset.studyMessageId === messageId);
    if (!el?.textContent?.trim() || !el.getClientRects().length) return false;
    const r = el.getBoundingClientRect();
    if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return false;
    for (let parent: HTMLElement | null = el; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return false;
      if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
        const clip = parent.getBoundingClientRect();
        if (r.bottom <= clip.top || r.top >= clip.bottom) return false;
      }
    }
    return true;
  };
  const schedule = () => {
    if (stopped || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (!visible()) return;
      // Recheck at a second frame so a committed but immediately removed reply
      // (stop / switch conversation) cannot be reported as displayed.
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (stopped || !visible()) return;
        timing.mark("first_visible_frame");
        cleanup();
      });
    });
  };
  const observer = new MutationObserver(schedule);
  const deadline = setTimeout(cleanup, 17 * 60_000);
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  document.addEventListener("visibilitychange", schedule);
  document.addEventListener("scroll", schedule, true);
  signal?.addEventListener("abort", cleanup, { once: true });
  schedule();
  return cleanup;
}
