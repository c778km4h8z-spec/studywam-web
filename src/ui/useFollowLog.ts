import { useCallback, useEffect, useRef, useState, type DependencyList, type RefObject } from "react";
import { isConversationAtBottom } from "./conversationScroll.ts";
import { createFollowScroll, FOLLOW_SCROLL_KEYS } from "./followScroll.ts";

/** Keep the existing log's 80px return-to-bottom tolerance. */
export const FOLLOW_LOG_THRESHOLD = 80;

/** The newest reply is only a target when no newer outgoing message follows it. */
function replyTop(el: HTMLElement): number | null {
  const rows = el.querySelectorAll<HTMLElement>(".msc-teammates-message, .msc-teammates-preview:not(.msc-room-thinking)");
  const last = rows.item(rows.length - 1);
  if (!last || last.classList.contains("is-user") || last.classList.contains("msc-room-human")) return null;
  return last.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
}

/**
 * A scrolling log using the shared reader-intent state machine.
 * Explicit stops hold the current position; explicit sends resume following.
 */
export function useFollowLog(ref: RefObject<HTMLElement | null>, deps: DependencyList) {
  const controllerRef = useRef<ReturnType<typeof createFollowScroll> | null>(null);
  if (!controllerRef.current) controllerRef.current = createFollowScroll(FOLLOW_LOG_THRESHOLD);
  const controller = controllerRef.current;
  const observed = useRef<HTMLElement | null>(null);
  const size = useRef({ height: 0, viewport: 0 });
  const [atBottom, setAtBottom] = useState(true);
  const sync = useCallback(() => {
    const el = ref.current;
    setAtBottom(controller.isFollowing() && (!el || isConversationAtBottom(el, FOLLOW_LOG_THRESHOLD)));
  }, [controller, ref]);
  const onScroll = useCallback(() => {
    if (ref.current) {
      controller.handleScroll(ref.current, performance.now());
      const el = ref.current;
      if (size.current.viewport > 0 && (size.current.height !== el.scrollHeight || size.current.viewport !== el.clientHeight)) {
        controller.follow(el, replyTop(el));
      }
      size.current = { height: el.scrollHeight, viewport: el.clientHeight };
    }
    sync();
  }, [controller, ref, sync]);
  const jumpToLatest = useCallback(() => {
    controller.setFollowing(true);
    if (ref.current) controller.jumpToLatest(ref.current);
    sync();
  }, [controller, ref, sync]);
  const setFollowing = useCallback((on: boolean) => {
    controller.setFollowing(on);
    // A local send must reveal the learner's message before the next reply arrives.
    if (on && ref.current) controller.jumpToLatest(ref.current);
    sync();
  }, [controller, ref, sync]);

  useEffect(() => {
    const el = ref.current;
    if (observed.current !== el) {
      controller.resetElement();
      size.current = { height: 0, viewport: 0 };
      observed.current = el;
    }
    if (!el) return;
    const note = () => controller.noteUserIntent(performance.now());
    const key = (event: KeyboardEvent) => { if (FOLLOW_SCROLL_KEYS.has(event.key)) note(); };
    const pointer = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.target === el) controller.holdScrollbar();
    };
    const release = () => controller.releaseScrollbar(performance.now());
    el.addEventListener("wheel", note, { passive: true });
    el.addEventListener("touchmove", note, { passive: true });
    el.addEventListener("keydown", key);
    el.addEventListener("pointerdown", pointer);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    const onResize = () => {
      // Reader movement can reach the DOM before its scroll event or this observer.
      controller.handlePendingScroll(el, performance.now());
      controller.follow(el, replyTop(el));
      size.current = { height: el.scrollHeight, viewport: el.clientHeight };
      sync();
    };
    onResize();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
    observer?.observe(el);
    for (const child of Array.from(el.children)) observer?.observe(child);
    return () => {
      observer?.disconnect();
      el.removeEventListener("wheel", note);
      el.removeEventListener("touchmove", note);
      el.removeEventListener("keydown", key);
      el.removeEventListener("pointerdown", pointer);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, ref, sync, ...deps]);
  return { atBottom, jumpToLatest, setFollowing, onScroll };
}
