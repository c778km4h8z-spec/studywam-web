import { conversationFollowTop, didStudentJustSend, isConversationAtBottom, type ConversationScrollMetrics } from "./conversationScroll.ts";

/** 滚轮、触摸滑动、键盘翻页之后，这段时间内的 scroll 事件算读者自己滚的（与 ConversationScroll 一致）。 */
export const FOLLOW_USER_SCROLL_INTENT_MS = 1200;
/** 读者滚动过程中每个 scroll 事件的续期，覆盖惯性滑动。 */
export const FOLLOW_USER_SCROLL_MOMENTUM_MS = 250;
export const FOLLOW_SCROLL_KEYS: ReadonlySet<string> = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

export type FollowScrollElement = ConversationScrollMetrics & {
  scrollTop: number;
  style: { scrollBehavior: string };
};

export type FollowScrollUpdate = {
  /** 当前是否有消息可滚（没有消息时滚动区可能还没挂载）。 */
  hasMessages: boolean;
  /** 学生自己发出的消息条数。 */
  studentCount: number;
};

/**
 * 「跟随最新 / 在读历史」状态机，不依赖 React。
 * 只有读者自己滚动才改变状态；程序设置的位置、滚动锚定、内容变矮引发的 scroll 事件都不算。
 */
export function createFollowScroll(bottomThreshold?: number) {
  let following = true;
  let userUntil = 0;
  let scrollbarHeld = false;
  let ownTop: number | undefined;
  let seenTop: number | undefined;
  let hadMessages = false;
  let previousStudentCount: number | undefined;

  const isOwnPosition = (el: FollowScrollElement) => ownTop !== undefined && Math.abs(el.scrollTop - ownTop) <= 1;

  const setTop = (el: FollowScrollElement, top: number) => {
    const previous = el.style.scrollBehavior;
    el.style.scrollBehavior = "auto";
    el.scrollTop = top;
    el.style.scrollBehavior = previous;
    ownTop = el.scrollTop;
    seenTop = el.scrollTop;
  };

  function handleScroll(el: FollowScrollElement, now: number) {
    const stationary = seenTop !== undefined && Math.abs(el.scrollTop - seenTop) <= 1;
    seenTop = el.scrollTop;
    const userDriven = scrollbarHeld || now < userUntil;
    if (!userDriven || stationary || isOwnPosition(el)) return;
    userUntil = Math.max(userUntil, now + FOLLOW_USER_SCROLL_MOMENTUM_MS);
    following = isConversationAtBottom(el, bottomThreshold);
  }

  return {
    isFollowing: () => following,
    /** A newly mounted scroller must not inherit old coordinates or gestures. */
    resetElement() {
      ownTop = undefined;
      seenTop = undefined;
      userUntil = 0;
      scrollbarHeld = false;
    },
    setFollowing(on: boolean) {
      following = on;
      userUntil = 0;
      scrollbarHeld = false;
    },
    jumpToLatest(el: FollowScrollElement) {
      following = true;
      setTop(el, el.scrollHeight);
    },
    /** 可选的回复起点：长回复留在开头；不传时沿用贴底。 */
    follow(el: FollowScrollElement, replyTop: number | null = null) {
      if (following) setTop(el, replyTop === null ? el.scrollHeight
        : conversationFollowTop(el.scrollHeight - el.clientHeight, replyTop));
    },
    noteUserIntent(now: number) { userUntil = now + FOLLOW_USER_SCROLL_INTENT_MS; },
    holdScrollbar() { scrollbarHeld = true; },
    releaseScrollbar(now: number) {
      if (!scrollbarHeld) return;
      scrollbarHeld = false;
      userUntil = now + FOLLOW_USER_SCROLL_INTENT_MS;
    },
    handleScroll,
    /** Observer may run before a pending reader scroll event, but stationary layout changes are not input. */
    handlePendingScroll(el: FollowScrollElement, now: number) {
      if (seenTop !== undefined && Math.abs(el.scrollTop - seenTop) > 1) handleScroll(el, now);
    },
    /** 内容或忙碌状态变化：首次出现反馈、自己发追问恢复跟随；跟随中滚到底，读历史时不动。 */
    update(el: FollowScrollElement | null, next: FollowScrollUpdate) {
      const justSent = didStudentJustSend(previousStudentCount, next.studentCount);
      const firstFeedback = next.hasMessages && !hadMessages;
      hadMessages = next.hasMessages;
      previousStudentCount = next.studentCount;
      if (!next.hasMessages) { following = true; return; }
      if (firstFeedback || justSent) following = true;
      if (following && el) setTop(el, el.scrollHeight);
    },
  };
}
