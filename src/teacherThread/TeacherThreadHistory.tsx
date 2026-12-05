import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { ChatMessages } from "../solve/conversationParts.tsx";
import type { MathTextComponent } from "../ui/WorkingLineTranscript.tsx";
import { teacherThreadCopy as t } from "../copy/teacherThread.ts";
import { intlLocale } from "../i18n/locale.ts";
import { isConversationAtBottom } from "../ui/conversationScroll.ts";
import useTeacherThread, { type TeacherThreadSource } from "./useTeacherThread.ts";
import { splitMessagesByGap, threadTimeLabel } from "./threadSegments.ts";
import "./teacherThread.css";
import "./teacherBubbles.css";

/** 看到“上面还有”的哨兵就调用回调；返回清理函数。默认用 IntersectionObserver，测试可以换成自己的触发。 */
export type ObserveTop = (element: Element, onNearTop: (near: boolean) => void) => () => void;

const observeWithIntersectionObserver: ObserveTop = (element, onNearTop) => {
  if (typeof IntersectionObserver === "undefined") return () => undefined;
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) onNearTop(entry.isIntersecting);
  }, { rootMargin: "240px 0px 0px 0px" });
  observer.observe(element);
  return () => observer.disconnect();
};

type Props = {
  source: TeacherThreadSource | null | undefined;
  /** 当前段的 id：它在最下面，不在这里重复。 */
  currentSessionId?: string;
  theme?: string;
  MathText: MathTextComponent;
  /** 空白欢迎页：载入后继续停在最下面（欢迎内容和输入框在屏幕里）。 */
  pinBottom?: boolean;
  /** 主页老师对话（S7）：画成左右气泡。 */
  bubbles?: boolean;
  observeTop?: ObserveTop;
};

/** 居中的小字时间行。 */
export function ThreadTimeRow({ value }: { value: unknown }) {
  const label = threadTimeLabel(value, intlLocale());
  if (!label) return null;
  const parsed = new Date(typeof value === "string" || typeof value === "number" ? value : NaN);
  return <p className="teacher-time-row"><time dateTime={Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString()}>{label}</time></p>;
}

const scrollerOf = (element: Element | null) => element?.closest<HTMLElement>(".msc-conversation-scroll") ?? null;

/**
 * 老师对话里“往上翻”能看到的以前的对话（只读）。
 * 一段一条分隔线（日期 + 标题），滚到顶时一次载入一段；不发请求、不写存储。
 */
export default function TeacherThreadHistory({ source, currentSessionId = "", theme = "day", MathText, pinBottom = false, bubbles = false, observeTop = observeWithIntersectionObserver }: Props) {
  const thread = useTeacherThread(source, currentSessionId);
  const rootRef = useRef<HTMLElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const beforeRef = useRef<{ height: number; top: number; newer?: boolean; belowHistory?: boolean } | null>(null);

  const rememberPosition = useCallback((newer = false) => {
    const scroller = scrollerOf(rootRef.current);
    if (!scroller) { beforeRef.current = null; return; }
    // 更新的段插在已载入的段下面：只有“已经读到这些段下面”的人（含贴底看当前段的人）才会被顶下去，需要补偿。
    const root = rootRef.current;
    const belowHistory = !root || root.getBoundingClientRect().bottom <= scroller.getBoundingClientRect().top;
    beforeRef.current = { height: scroller.scrollHeight, top: scroller.scrollTop, newer, belowHistory };
  }, []);

  const { loadOlder: load, loadFull: loadFullSegment, loadNewer: loadNewerSegment, hasNewer } = thread;
  const loadNewer = useCallback(() => { rememberPosition(true); return loadNewerSegment(); }, [loadNewerSegment, rememberPosition]);
  const loadOlder = useCallback(() => { rememberPosition(); return load(); }, [load, rememberPosition]);
  const loadFull = useCallback((id: string) => { rememberPosition(); return loadFullSegment(id); }, [loadFullSegment, rememberPosition]);

  // 往上插入内容后保持原来看到的位置；正在看最新消息的人（贴底）不动，由对话区自己的跟随处理。
  const signature = thread.segments.map((item) => `${item.id}:${item.messages.length}:${item.summaryOnly ? 1 : 0}`).join("|");
  useLayoutEffect(() => {
    const before = beforeRef.current;
    if (!before) return;
    beforeRef.current = null;
    const scroller = scrollerOf(rootRef.current);
    if (!scroller) return;
    const delta = scroller.scrollHeight - before.height;
    if (delta <= 0) return;
    const wasAtBottom = isConversationAtBottom({ scrollHeight: before.height, clientHeight: scroller.clientHeight, scrollTop: before.top });
    if (before.newer) {
      // 新插入的段在当前段上方：贴底的人继续贴底；正在读当前段中间的人按增高量补偿；读着更早的段的人不动。
      if (wasAtBottom) scroller.scrollTop = scroller.scrollHeight;
      else if (before.belowHistory) scroller.scrollTop = before.top + delta;
      return;
    }
    if (wasAtBottom) {
      if (pinBottom) scroller.scrollTop = scroller.scrollHeight;
      return;
    }
    scroller.scrollTop = before.top + delta;
  }, [signature, pinBottom]);

  const errorRef = useRef(thread.error);
  errorRef.current = thread.error;
  const { hasMore, loading, segments } = thread;
  const fullBusy = segments.some((item) => item.loadingFull);
  // 云端有正文的旧段：载到它时自动取回，不等点击；一次一个，同一段只自动取一次（失败后只能点「重试」）。
  const autoFullRef = useRef(new Set<string>());
  const owner = source?.ownerId || "";
  useEffect(() => {
    if (loading || fullBusy) return;
    const next = segments.find((item) => item.summaryOnly && !item.fullError && !autoFullRef.current.has(`${owner}:${item.id}`));
    if (!next) return;
    autoFullRef.current.add(`${owner}:${next.id}`);
    void loadFullSegment(next.id);
  }, [segments, loading, fullBusy, owner, loadFullSegment]);
  // 刚结束的那一段比已载入的段都新：立刻补在当前段上方，不等滚到顶（失败的段不重试，见 hook）。
  useEffect(() => {
    if (hasNewer && !loading) void loadNewer();
  }, [hasNewer, loading, fullBusy, segments.length, loadNewer]);
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasMore || loading) return undefined;
    // 载入失败后要先离开再回到顶部才重试，避免在顶部一直重复请求。
    let armed = !errorRef.current;
    return observeTop(sentinel, (near) => {
      if (!near) { armed = true; return; }
      if (armed) void loadOlder();
    });
  }, [hasMore, loading, fullBusy, segments.length, observeTop, loadOlder]);

  if (!source?.ownerId) return null;
  if (!hasMore && segments.length === 0) return null;

  return (
    <section ref={rootRef} className={`teacher-thread${bubbles ? " is-bubbles" : ""}`} aria-label={t.region}>
      {hasMore && <div ref={sentinelRef} className="teacher-thread-sentinel" aria-hidden="true" />}
      {loading && <p className="teacher-thread-status" role="status">{t.loadingOlder}</p>}
      {thread.error && !loading && <p className="teacher-thread-status is-error" role="status">{t.loadOlderFailed}</p>}
      {segments.map((segment) => {
        const chunks = splitMessagesByGap(segment.messages);
        const segmentTime = segment.session.createdAt || segment.session.updatedAt;
        return (
          <div key={segment.id} className="teacher-thread-segment" data-segment-id={segment.id}>
            {(chunks.length ? chunks : [{ at: null, messages: [] as any[] }]).map((chunk, index) => (
              <div key={index} className="teacher-thread-chunk">
                <ThreadTimeRow value={chunk.at ?? (index === 0 ? segmentTime : null)} />
                <div className="teacher-thread-messages">
                  <ChatMessages
                    readOnly
                    bubbles={bubbles}
                    theme={theme}
                    sessionId={segment.id}
                    conversation={chunk.messages}
                    aiBusy={false}
                    MathText={MathText}
                  />
                </div>
              </div>
            ))}
            {segment.summaryOnly && (
              <div className="teacher-thread-summary">
                {segment.loadingFull ? (
                  <p className="teacher-thread-status" role="status">{t.loadingFull}</p>
                ) : segment.fullError ? (
                  <>
                    <p className="teacher-thread-status is-error" role="alert">{t.loadFullFailed}</p>
                    <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => { void loadFull(segment.id); }}>{t.retryFull}</button>
                  </>
                ) : null}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
