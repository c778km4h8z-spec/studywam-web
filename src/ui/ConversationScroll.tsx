import Presence, { MotionButton } from "./Presence.tsx";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import {
  CONVERSATION_REPLY_START_ATTRIBUTE,
  captureConversationResizeAnchor,
  conversationFollowTop,
  didStudentJustSend,
  hasConversationOverflow,
  isConversationAtBottom,
  resolveConversationBottomThreshold,
  resolveConversationFollowAction,
  restoreConversationResizeScrollTop,
  type ConversationResizeAnchor,
} from "./conversationScroll.ts";
import { uiCopy } from "../copy/ui.ts";

type ConversationScrollProps = {
  children: ReactNode;
  className?: string;
  contentKey?: string | number;
  enabled?: boolean;
  /** Explicit navigation to an earlier turn suspends automatic follow. */
  navigationKey?: number;
  /** 学生自己发消息的计数；在同一条会话里增加时恢复跟随并滚到最新。 */
  sendKey?: number | string;
  /** sendKey 所属的会话；换会话时条数变化不算发送。 */
  sendScope?: string;
};

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** 自动跟随的目标位置：贴底；最新回复比可视区高时，停在回复开头。 */
function latestScrollTop(element: HTMLDivElement) {
  const max = Math.max(0, element.scrollHeight - element.clientHeight);
  const reply = element.querySelector<HTMLElement>(`[${CONVERSATION_REPLY_START_ATTRIBUTE}]`);
  if (!reply) return max;
  const replyTop = reply.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
  return conversationFollowTop(max, replyTop);
}

/** 滚轮、触摸滑动、键盘翻页之后，这段时间内的 scroll 事件算读者自己滚的。 */
const USER_SCROLL_INTENT_MS = 1200;
/** 读者滚动过程中每个 scroll 事件的续期，覆盖惯性滑动。 */
const USER_SCROLL_MOMENTUM_MS = 250;
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/*
  本组件自己设置的最后一个 scrollTop。浏览器为它派发的 scroll 事件是异步的：等事件到达时，
  流式回复可能又让内容变高了一截，这时再按「离底部多远」判断，就会把自己的滚动误认成
  「读者往上翻了」并关掉跟随（慢设备上更容易发生）。所以位置等于这里记下的值的 scroll 事件
  不改变跟随状态，只有读者把位置挪开才重新判断。
*/
const programmaticScrollTops = new WeakMap<Element, number>();

function isOwnScrollPosition(element: HTMLDivElement): boolean {
  const own = programmaticScrollTops.get(element);
  return own !== undefined && Math.abs(element.scrollTop - own) <= 1;
}

function setScrollTop(element: HTMLDivElement, top: number) {
  // 直接设置 scrollTop，但先暂时关闭 scroller 上的 smooth 行为；否则首屏/新
  // 消息自动跟随会变成一段动画，键盘打开时既可能停在旧位置，也可能和用户
  // 的阅读手势争夺控制权。
  const previousBehavior = element.style.scrollBehavior;
  element.style.scrollBehavior = "auto";
  element.scrollTop = top;
  element.style.scrollBehavior = previousBehavior;
  programmaticScrollTops.set(element, element.scrollTop);
}

function scrollToLatest(element: HTMLDivElement) {
  setScrollTop(element, latestScrollTop(element));
}

/** 最新回复比可视区高、停在回复开头时，下面还有内容：「回到最新」按钮照常显示，不随每次出字闪一下。 */
function hasMoreBelow(element: HTMLDivElement): boolean {
  return !isConversationAtBottom(element) && hasConversationOverflow(element);
}

export default function ConversationScroll({
  children,
  className = "",
  contentKey = "",
  enabled = true,
  navigationKey,
  sendKey,
  sendScope = "",
}: ConversationScrollProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followBottomRef = useRef(true);
  const initialAutoFollowRef = useRef(true);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  const syncScrollState = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;

    // 初始自动跟随还在等待字体/公式排版稳定。浏览器为程序化 scrollTop
    // 派发的 scroll 事件不能在这一小段时间里把 follow 状态误判成“读者正在
    // 阅读历史”，否则下一帧内容变高后会停在旧的底部。
    if (initialAutoFollowRef.current) return;

    const atBottom = isConversationAtBottom(element);
    setShowJumpToLatest(hasMoreBelow(element));
    // 停在最新回复开头也算“跟着最新”：之后内容继续变高不会把读者拉走，也不会丢掉跟随状态。
    const bottomThreshold = resolveConversationBottomThreshold(element.clientHeight);
    followBottomRef.current = atBottom || Math.abs(element.scrollTop - latestScrollTop(element)) <= bottomThreshold;
  }, []);

  /*
    只有读者自己滚动才改变「是否在读历史」。scroll 事件还有别的来源：本组件自己设置的位置
    （事件异步到达时内容可能又变高了）、浏览器的滚动锚定、内容变矮后的位置收拢。这些都不是
    读者的意图，按它们重新判断会在流式回复中途把跟随关掉。所以这里要求最近有过滚轮、触摸
    滑动、键盘翻页或按住滚动条，并且位置不是本组件自己放的那个。
  */
  const userScrollUntilRef = useRef(0);
  const scrollbarHeldRef = useRef(false);
  const noteUserScrollIntent = useCallback(() => {
    userScrollUntilRef.current = performance.now() + USER_SCROLL_INTENT_MS;
  }, []);

  const handleScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const now = performance.now();
    const userDriven = scrollbarHeldRef.current || now < userScrollUntilRef.current;
    if (userDriven && !isOwnScrollPosition(element)) {
      // 惯性滑动期间 scroll 事件一帧一个，靠它续期，直到真正停下。
      userScrollUntilRef.current = Math.max(userScrollUntilRef.current, now + USER_SCROLL_MOMENTUM_MS);
      syncScrollState();
      return;
    }
    if (!initialAutoFollowRef.current) setShowJumpToLatest(hasMoreBelow(element));
  }, [syncScrollState]);

  useEffect(() => {
    const release = () => {
      if (!scrollbarHeldRef.current) return;
      scrollbarHeldRef.current = false;
      noteUserScrollIntent();
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [noteUserScrollIntent]);

  useIsomorphicLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;

    if (!enabled) {
      followBottomRef.current = true;
      setShowJumpToLatest(false);
      return;
    }

    // 新消息常伴随 contentKey 变化：读者在看历史时不能因 key 刷新被拽回底部。
    // “是否在读历史”只由用户滚动（followBottomRef）决定；此时新内容已进 DOM、
    // 已经变高，重新测量“是否在底部”必然误判。
    if (resolveConversationFollowAction(followBottomRef.current) === "hold") {
      syncScrollState();
      return;
    }

    scrollToLatest(element);
    setShowJumpToLatest(hasMoreBelow(element));
  }, [contentKey, enabled, syncScrollState]);

  const previousSendKeyRef = useRef(sendKey);
  const previousSendScopeRef = useRef(sendScope);
  useIsomorphicLayoutEffect(() => {
    const previous = previousSendKeyRef.current;
    const sameScope = previousSendScopeRef.current === sendScope;
    previousSendKeyRef.current = sendKey;
    previousSendScopeRef.current = sendScope;
    const element = scrollRef.current;
    if (!element || !enabled || !didStudentJustSend(previous, sendKey, sameScope)) return;
    // 自己发消息一定跟到最新，不管发送前停在哪里。
    followBottomRef.current = true;
    scrollToLatest(element);
    setShowJumpToLatest(hasMoreBelow(element));
  }, [sendKey, sendScope, enabled]);

  useIsomorphicLayoutEffect(() => {
    if (navigationKey === undefined) return;
    initialAutoFollowRef.current = false;
    followBottomRef.current = false;
    setShowJumpToLatest(Boolean(scrollRef.current && hasConversationOverflow(scrollRef.current)));
  }, [navigationKey]);

  // 首屏字体/公式排版可能在第一次 layout effect 之后才改变内容高度。
  // 在一小段稳定窗口里持续贴底，覆盖字体加载、KaTeX 和折叠状态落地的
  // 后续布局；用户一旦开始 wheel/touch/pointer 操作就立即退出这个窗口。
  // 这不是键盘 resize 的全局跳转。
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !enabled || typeof window.requestAnimationFrame !== "function") return undefined;

    const deadline = performance.now() + 500;
    let frameId: number | null = null;
    const settle = () => {
      frameId = null;
      if (!initialAutoFollowRef.current) return;
      if (initialAutoFollowRef.current && followBottomRef.current) scrollToLatest(element);
      if (performance.now() >= deadline) {
        initialAutoFollowRef.current = false;
        syncScrollState();
        return;
      }
      frameId = window.requestAnimationFrame(settle);
    };
    frameId = window.requestAnimationFrame(settle);

    return () => {
      if (frameId !== null) window.cancelAnimationFrame(frameId);
    };
  }, [enabled, syncScrollState]);

  const stopInitialAutoFollow = useCallback(() => {
    if (!initialAutoFollowRef.current) return;
    initialAutoFollowRef.current = false;
    syncScrollState();
  }, [syncScrollState]);

  useIsomorphicLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !enabled || typeof ResizeObserver === "undefined") return undefined;

    /*
      观测**内容**的高度，不是滚动容器的高度。

      容器本身永远和视口一样高，新消息进来它一个像素都不变 —— 观测容器等于永远
      收不到通知，自动跟随就只剩 `contentKey` 那条路。而 `contentKey` 是调用方
      传进来的：有的调用方传的 key 不随消息变化，路线就彻底断了，读者停在原处
      看不到新轮次（W01 验收场景 5 复现的就是这个）。

      内容变高才是"有新东西"的唯一可靠信号，所以这里观测内容包裹层。
    */
    const observer = new ResizeObserver(() => {
      // 容器被 display:none 收起（例如首页上老师窗格被队友聊天盖住）时，内容高度会变成 0，
      // 此时 scrollTop 也归零，"在底部"的判断必然为真。这不是读者的位置，跳过这次回调，保留原来的跟随状态。
      if (element.clientHeight === 0) return;
      if (followBottomRef.current) {
        scrollToLatest(element);
        setShowJumpToLatest(hasMoreBelow(element));
      } else {
        syncScrollState();
      }
    });
    observer.observe(contentRef.current ?? element);
    // 滚动容器自身变矮 / 变高（输入区长高、键盘）也要处理：跟随中的继续贴住最新，
    // 读历史的 scrollTop 不动，可见行保持原位。
    if (contentRef.current) observer.observe(element);

    return () => observer.disconnect();
  }, [enabled, syncScrollState]);

  /*
    visualViewport 的 resize 只负责改变可见高度；它不能接管 document 的
    scroll，也不能把 conversation 强行拉到底部。这里把恢复逻辑绑定到这一个
    scroller：接近底部就保留 bottom anchor，读历史则保留当前可见行。
  */
  useEffect(() => {
    const element = scrollRef.current;
    const viewport = typeof window !== "undefined" ? window.visualViewport : null;
    if (!element || !enabled || !viewport) return undefined;

    let disposed = false;
    let frameId: number | null = null;
    let pendingAnchor: ConversationResizeAnchor | null = null;

    const measureAnchor = (anchorId: string) => {
      const nodes = element.querySelectorAll<HTMLElement>("[data-anchor-id]");
      const node = Array.from(nodes).find(
        (candidate) => candidate.getAttribute("data-anchor-id") === anchorId,
      );
      if (!node) return null;
      return node.getBoundingClientRect().top - element.getBoundingClientRect().top;
    };

    const restore = () => {
      frameId = null;
      if (disposed || !pendingAnchor) return;

      const anchor = pendingAnchor;
      pendingAnchor = null;
      const current = scrollRef.current;
      if (!current) return;

      const next = restoreConversationResizeScrollTop(
        anchor,
        current.scrollHeight,
        current.clientHeight,
        measureAnchor,
      );
      if (next !== current.scrollTop) {
        const previousBehavior = current.style.scrollBehavior;
        current.style.scrollBehavior = "auto";
        current.scrollTop = next;
        current.style.scrollBehavior = previousBehavior;
      }
      syncScrollState();
    };

    const scheduleRestore = () => {
      if (disposed) return;
      if (!pendingAnchor) pendingAnchor = captureConversationResizeAnchor(element as never);
      if (frameId !== null) return;
      if (typeof window.requestAnimationFrame === "function") {
        frameId = window.requestAnimationFrame(restore);
      } else {
        restore();
      }
    };

    const options: AddEventListenerOptions = { passive: true };
    viewport.addEventListener("resize", scheduleRestore, options);

    return () => {
      disposed = true;
      if (frameId !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(frameId);
      }
      frameId = null;
      pendingAnchor = null;
      viewport.removeEventListener("resize", scheduleRestore, options);
    };
  }, [enabled, syncScrollState]);

  const jumpToLatest = () => {
    const element = scrollRef.current;
    if (!element) return;
    followBottomRef.current = true;
    setScrollTop(element, element.scrollHeight);
    setShowJumpToLatest(false);
  };

  const scrollClassName = ["msc-conversation-scroll", className].filter(Boolean).join(" ");

  return (
    <div className="msc-conversation-viewport">
      <div
        ref={scrollRef}
        className={scrollClassName}
        onScroll={handleScroll}
        onWheel={() => { noteUserScrollIntent(); stopInitialAutoFollow(); }}
        onTouchStart={stopInitialAutoFollow}
        onTouchMove={noteUserScrollIntent}
        onKeyDown={(event) => { if (SCROLL_KEYS.has(event.key)) noteUserScrollIntent(); }}
        onPointerDown={(event) => {
          // 鼠标直接按在滚动容器上就是在拖滚动条；按在内容上不算滚动。
          if (event.pointerType === "mouse" && event.target === event.currentTarget) scrollbarHeldRef.current = true;
          stopInitialAutoFollow();
        }}
      >
        {/*
          内容包一层：ResizeObserver 靠它感知"内容变高了"。
          这一层不能吃掉 flex 布局 —— 滚动容器是 column flex，直接子项默认会被压缩，
          所以显式声明不伸缩、按内容高度撑开。
        */}
        <div className="msc-conversation-content" ref={contentRef}>
          {children}
        </div>
      </div>
      <Presence>{enabled && showJumpToLatest && (
        <MotionButton
          type="button"
          className="msc-jump-to-latest"
          aria-label={uiCopy.jumpToLatest}
          title={uiCopy.jumpToLatest}
          onClick={jumpToLatest}
        >
          <ChevronDown size={20} aria-hidden="true" />
        </MotionButton>
      )}</Presence>
    </div>
  );
}
