export const CONVERSATION_BOTTOM_THRESHOLD = 24;

const CONVERSATION_BOTTOM_REFERENCE_HEIGHT = 520;

/** 键盘压低可视区后，固定 24px 太容易误判「已离开底部」。 */
export function resolveConversationBottomThreshold(clientHeight: number): number {
  const safeHeight = Math.max(clientHeight, 160);
  if (safeHeight >= CONVERSATION_BOTTOM_REFERENCE_HEIGHT) {
    return CONVERSATION_BOTTOM_THRESHOLD;
  }
  const scaled = Math.round(
    CONVERSATION_BOTTOM_THRESHOLD * (CONVERSATION_BOTTOM_REFERENCE_HEIGHT / safeHeight),
  );
  return Math.min(88, Math.max(CONVERSATION_BOTTOM_THRESHOLD, scaled));
}

/** 最新一条回复的开头（编号、头像、名字那一行）距滚动区顶部留的空隙。 */
export const CONVERSATION_REPLY_TOP_INSET = 8;

/**
 * 新回复到来时自动跟随要停在哪里：默认贴底；回复比可视区还高时，
 * 停在回复开头，不让编号、头像、名字那一行滚出顶部。
 * replyTop 是回复开头相对滚动内容顶部的位置；没有“最新回复”时传 null。
 */
export function conversationFollowTop(
  maxScrollTop: number,
  replyTop: number | null,
  inset = CONVERSATION_REPLY_TOP_INSET,
): number {
  const max = Math.max(0, maxScrollTop);
  if (replyTop === null) return max;
  return Math.max(0, Math.min(max, replyTop - inset));
}

/** 标在“最新一轮是老师刚开始的回复”上的属性，ConversationScroll 据此对齐回复开头。 */
export const CONVERSATION_REPLY_START_ATTRIBUTE = "data-reply-start";

export type ConversationScrollMetrics = Pick<
  HTMLElement,
  "clientHeight" | "scrollHeight" | "scrollTop"
>;

export function conversationBottomDistance(element: ConversationScrollMetrics): number {
  return element.scrollHeight - element.clientHeight - element.scrollTop;
}

export function isConversationAtBottom(
  element: ConversationScrollMetrics,
  threshold?: number,
): boolean {
  const effective = threshold ?? resolveConversationBottomThreshold(element.clientHeight);
  return conversationBottomDistance(element) <= effective;
}

export function hasConversationOverflow(element: ConversationScrollMetrics): boolean {
  return element.scrollHeight > element.clientHeight + 1;
}

/**
 * 折叠 / 展开前的滚动锚点（契约 §D.5：不允许页面跳走）。
 *
 * 只记录 scrollTop 差值是**不够**的：那种补偿假设"新增内容全都在读者上方"。
 * 如果用户展开的正是视口里那一行，内容在下方长出来，高度差补偿反而会把他
 * 推走。所以这里额外记住**视口里第一条可见元素**及其相对位置，
 * 恢复时以它为准 —— 读者正在看的那一行必须停在原处。
 */
export type ConversationAnchor = {
  scrollTop: number;
  scrollHeight: number;
  /** 视口顶部第一条可见元素的稳定标识（data-anchor-id）。 */
  anchorId: string | null;
  /** 该元素顶部相对视口顶部的偏移。 */
  anchorOffset: number;
};

export type ConversationResizeAnchor = ConversationAnchor & {
  /** 视口调整前是否已经在底部附近。 */
  wasAtBottom: boolean;
};

type AnchorElement = {
  getAttribute(name: string): string | null;
  getBoundingClientRect(): { top: number };
};

type AnchorContainer = ConversationScrollMetrics & {
  querySelectorAll(selector: string): ArrayLike<AnchorElement>;
  getBoundingClientRect(): { top: number };
};

export const CONVERSATION_ANCHOR_ATTRIBUTE = "data-anchor-id";

/**
 * 记下当前滚动几何，以及视口里第一条可见元素。
 *
 * 元素由调用方通过 `data-anchor-id` 标注；找不到任何标注时退回纯几何补偿。
 */
export function captureConversationAnchor(element: AnchorContainer): ConversationAnchor {
  const containerTop = element.getBoundingClientRect().top;
  let anchorId: string | null = null;
  let anchorOffset = 0;

  const candidates = element.querySelectorAll(`[${CONVERSATION_ANCHOR_ATTRIBUTE}]`);
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const top = candidate.getBoundingClientRect().top - containerTop;
    // 第一条"顶部还没滑出视口上方"的元素，就是读者正在看的那一行
    if (top >= -1) {
      anchorId = candidate.getAttribute(CONVERSATION_ANCHOR_ATTRIBUTE);
      anchorOffset = top;
      break;
    }
  }

  return {
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    anchorId,
    anchorOffset,
  };
}

/**
 * 捕获 visualViewport 调整前的对话位置。
 *
 * 键盘打开/关闭只改变 scroller 的 clientHeight：接近底部时要继续贴底，
 * 正在读历史时则要保留原来的可见行。两种情况共用同一个锚点快照。
 */
export function captureConversationResizeAnchor(element: AnchorContainer): ConversationResizeAnchor {
  return {
    ...captureConversationAnchor(element),
    wasAtBottom: isConversationAtBottom(element),
  };
}

/**
 * DOM 更新后要恢复到的 scrollTop。
 *
 * 优先按锚点元素恢复：它现在在哪儿、就把它挪回原来的偏移。
 * 找不到锚点元素时退回高度差补偿（适合"新增内容都在上方"的情形）。
 * 结果夹在 [0, maxScrollTop]。
 */
export function restoreConversationScrollTop(
  anchor: ConversationAnchor,
  nextScrollHeight: number,
  clientHeight: number,
  measureAnchor?: (anchorId: string) => number | null,
): number {
  const maxScrollTop = Math.max(0, nextScrollHeight - clientHeight);

  if (anchor.anchorId && measureAnchor) {
    const currentOffset = measureAnchor(anchor.anchorId);
    if (currentOffset !== null) {
      // 元素现在的位置减去它原来的位置 = 内容往上长了多少
      const delta = currentOffset - anchor.anchorOffset;
      return Math.min(Math.max(0, anchor.scrollTop + delta), maxScrollTop);
    }
  }

  const delta = nextScrollHeight - anchor.scrollHeight;
  return Math.min(Math.max(0, anchor.scrollTop + delta), maxScrollTop);
}

/**
 * 恢复 visualViewport 调整后的对话位置。
 *
 * `clientHeight` 变化时，"底部附近"的旧 scrollTop 不再代表底部，所以这一
 * 情形按新的最大 scrollTop 恢复；历史阅读则走元素锚点/高度差恢复，不强行跳底。
 */
export function restoreConversationResizeScrollTop(
  anchor: ConversationResizeAnchor,
  nextScrollHeight: number,
  clientHeight: number,
  measureAnchor?: (anchorId: string) => number | null,
): number {
  if (anchor.wasAtBottom) {
    return Math.max(0, nextScrollHeight - clientHeight);
  }
  return restoreConversationScrollTop(anchor, nextScrollHeight, clientHeight, measureAnchor);
}

/** 学生自己发出的消息条数：作为 ConversationScroll 的 sendKey，增加就表示“刚发了一条”。 */
export function countStudentMessages(messages: ReadonlyArray<{ role?: string } | null | undefined>): number {
  let count = 0;
  for (const message of messages) {
    if (message?.role === "user") count += 1;
  }
  return count;
}

/**
 * 学生消息数在**同一条会话里**增加才算一次发送。首次挂载（上一次为 undefined）不算；
 * 换了会话（sameScope 为 false）也不算——打开另一条对话时条数同样会变，那不是发送，
 * 不能把「打开并定位到某一轮」的滚动位置抢回底部。
 */
export function didStudentJustSend(
  previousKey: number | string | undefined,
  nextKey: number | string | undefined,
  sameScope = true,
): boolean {
  if (!sameScope || previousKey === undefined || nextKey === undefined) return false;
  if (typeof previousKey === "number" && typeof nextKey === "number") return nextKey > previousKey;
  return previousKey !== nextKey;
}

/**
 * 内容或容器尺寸变化后怎么处理：
 * 只看滚动事件里维护的“是否在跟随”，不在内容已经变高之后重新测量是否在底部。
 */
export function resolveConversationFollowAction(following: boolean): "follow" | "hold" {
  return following ? "follow" : "hold";
}
