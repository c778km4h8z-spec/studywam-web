import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { isConversationAtBottom } from "./conversationScroll.ts";
import { createFollowScroll, FOLLOW_SCROLL_KEYS, type FollowScrollElement } from "./followScroll.ts";

/** 流式追问出字时只在「跟随中」滚到底；读者自己往上翻后不再拽回，直到滚回底部或自己再发一条。 */
export function useFollowScroll(
  ref: RefObject<HTMLElement | null>,
  { hasMessages, studentCount, contentKey }: { hasMessages: boolean; studentCount: number; contentKey: unknown },
) {
  const controllerRef = useRef<ReturnType<typeof createFollowScroll> | null>(null);
  if (!controllerRef.current) controllerRef.current = createFollowScroll();
  const controller = controllerRef.current;

  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const syncJumpToLatest = useCallback(() => {
    const el = ref.current;
    setShowJumpToLatest(Boolean(el && !controller.isFollowing() && !isConversationAtBottom(el)));
  }, [controller, ref]);
  const jumpToLatest = useCallback(() => {
    if (!ref.current) return;
    controller.jumpToLatest(ref.current);
    syncJumpToLatest();
  }, [controller, ref, syncJumpToLatest]);

  useEffect(() => {
    controller.update(ref.current as FollowScrollElement | null, { hasMessages, studentCount });
    syncJumpToLatest();
  }, [controller, ref, hasMessages, studentCount, contentKey, syncJumpToLatest]);

  useEffect(() => {
    const release = () => controller.releaseScrollbar(performance.now());
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [controller]);

  const note = useCallback(() => controller.noteUserIntent(performance.now()), [controller]);
  return {
    showJumpToLatest,
    jumpToLatest,
    onScroll: () => {
      if (ref.current) controller.handleScroll(ref.current as FollowScrollElement, performance.now());
      syncJumpToLatest();
    },
    onWheel: note,
    onTouchMove: note,
    onKeyDown: (event: KeyboardEvent) => { if (FOLLOW_SCROLL_KEYS.has(event.key)) note(); },
    onPointerDown: (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.target === event.currentTarget) controller.holdScrollbar();
    },
  };
}
