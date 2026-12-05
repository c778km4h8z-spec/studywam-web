import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HistorySession } from "../history.ts";
import { restoreHistoryMessages } from "../history/historyImages.ts";
import type { PersistableHistorySession } from "../history/runtimeTypes.ts";
import { nextOlderSegment, teacherThreadSegments, type ThreadSession } from "./threadSegments.ts";

/** App 交给老师对话的“以前的对话”数据来源。只读：不写任何存储，不发模型请求。 */
export type TeacherThreadSource = {
  ownerId: string;
  sessions: readonly HistorySession[];
  /** 把只有摘要的段换成完整对话（云端取回，不切换当前段）。 */
  restoreConversation?: (id: string) => Promise<unknown>;
  /** 旧记录缺自身图片引用时的兜底图片 id。 */
  fallbackImageIds?: (session: ThreadSession) => string[];
  /** 测试用：替换消息恢复（默认读本机图片库）。 */
  restoreMessages?: (session: ThreadSession, ownerId: string, fallbackImageIds: string[]) => Promise<any[]>;
};

export type LoadedThreadSegment = {
  id: string;
  session: ThreadSession;
  messages: any[];
  /** 仍然只有摘要：显示「载入完整对话」。 */
  summaryOnly: boolean;
  loadingFull: boolean;
  fullError: boolean;
};

type ThreadState = { ownerId: string; loaded: LoadedThreadSegment[]; loading: boolean; error: boolean };

const emptyState = (ownerId: string): ThreadState => ({ ownerId, loaded: [], loading: false, error: false });

export type TeacherThreadView = {
  /** 已载入的旧段，从旧到新。 */
  segments: LoadedThreadSegment[];
  loading: boolean;
  error: boolean;
  /** 上面还有没载入的段。 */
  hasMore: boolean;
  /** 出现了比已载入的最新一段更新的段（例如刚点过「换个话题」结束的那段）：该直接载入，不等滚到顶。 */
  hasNewer: boolean;
  loadOlder: () => Promise<void>;
  /** 载入一段更新的段，插在已载入的段之后、当前段之前。 */
  loadNewer: () => Promise<void>;
  loadFull: (id: string) => Promise<void>;
};

/**
 * 老师那一行的“一条连续对话”：当前段以外的老师段，滚到顶时一次载入一段。
 * 账号切换后清空；换当前段、删除某段时，已载入的段会随列表更新（当前段与已删除的段不再出现）。
 */
export default function useTeacherThread(source: TeacherThreadSource | null | undefined, currentSessionId = ""): TeacherThreadView {
  const ownerId = source?.ownerId || "";
  const enabled = Boolean(source && ownerId);
  const sessions = source?.sessions;
  const segments = useMemo(() => (enabled && sessions ? teacherThreadSegments(sessions, currentSessionId) : []), [enabled, sessions, currentSessionId]);

  const [state, setState] = useState<ThreadState>(() => emptyState(ownerId));
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;
  const stateRef = useRef(state);
  stateRef.current = state;
  const ownerRef = useRef(ownerId);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const failedNewerRef = useRef(new Set<string>());

  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  // 换账号：丢掉上一个账号的段，在途的载入结果作废。
  if (ownerRef.current !== ownerId) {
    ownerRef.current = ownerId;
    busyRef.current = false;
    failedNewerRef.current = new Set();
  }
  const current = state.ownerId === ownerId ? state : emptyState(ownerId);
  if (state.ownerId !== ownerId) {
    // 渲染期同步重置，避免换账号那一帧还显示旧账号的内容。
    stateRef.current = current;
  }

  const update = useCallback((owner: string, change: (previous: ThreadState) => ThreadState) => {
    if (!mountedRef.current || ownerRef.current !== owner) return;
    setState((previous) => change(previous.ownerId === owner ? previous : emptyState(owner)));
  }, []);

  const restoreOne = useCallback(async (session: ThreadSession, owner: string) => {
    const current = sourceRef.current;
    const fallback = current?.fallbackImageIds?.(session) ?? [];
    const restore = current?.restoreMessages
      ?? ((s: ThreadSession, o: string, f: string[]) => restoreHistoryMessages(s as PersistableHistorySession, o, f));
    return restore(session, owner, fallback);
  }, []);

  // 同一时间只有一个请求：取回某段完整正文时，不再载入别的段。
  const fullBusy = () => stateRef.current.loaded.some((item) => item.loadingFull);

  const loadOlder = useCallback(async () => {
    const owner = ownerRef.current;
    if (!owner || busyRef.current || fullBusy()) return;
    const loadedIds = new Set(stateRef.current.ownerId === owner ? stateRef.current.loaded.map((item) => item.id) : []);
    const next = nextOlderSegment(segmentsRef.current, loadedIds);
    if (!next) return;
    busyRef.current = true;
    update(owner, (previous) => ({ ...previous, loading: true }));
    try {
      const messages = await restoreOne(next, owner);
      if (ownerRef.current !== owner) return;
      const entry: LoadedThreadSegment = {
        id: next.id, session: next, messages, summaryOnly: next.summaryOnly === true, loadingFull: false, fullError: false,
      };
      update(owner, (previous) => ({
        ...previous, loading: false, error: false,
        loaded: previous.loaded.some((item) => item.id === entry.id) ? previous.loaded : [...previous.loaded, entry],
      }));
    } catch {
      update(owner, (previous) => ({ ...previous, loading: false, error: true }));
    } finally {
      if (ownerRef.current === owner) busyRef.current = false;
    }
  }, [restoreOne, update]);

  // 比已载入的最新一段更新、还没载入的段（oldest first）：往上翻只管更旧的，这些要直接补上，中间不能空一块。
  const newerTarget = (): ThreadSession | null => {
    const owner = ownerRef.current;
    const loadedIds = new Set(stateRef.current.ownerId === owner ? stateRef.current.loaded.map((item) => item.id) : []);
    const list = segmentsRef.current;
    let newestLoaded = -1;
    list.forEach((item, index) => { if (loadedIds.has(item.id)) newestLoaded = index; });
    if (newestLoaded < 0) return null;
    return list.slice(newestLoaded + 1).find((item) => !loadedIds.has(item.id) && !failedNewerRef.current.has(item.id)) ?? null;
  };

  const loadNewer = useCallback(async () => {
    const owner = ownerRef.current;
    if (!owner || busyRef.current || fullBusy()) return;
    const next = newerTarget();
    if (!next) return;
    busyRef.current = true;
    update(owner, (previous) => ({ ...previous, loading: true }));
    try {
      const messages = await restoreOne(next, owner);
      if (ownerRef.current !== owner) return;
      const entry: LoadedThreadSegment = {
        id: next.id, session: next, messages, summaryOnly: next.summaryOnly === true, loadingFull: false, fullError: false,
      };
      update(owner, (previous) => ({
        ...previous, loading: false,
        loaded: previous.loaded.some((item) => item.id === entry.id) ? previous.loaded : [...previous.loaded, entry],
      }));
    } catch {
      failedNewerRef.current.add(next.id);
      update(owner, (previous) => ({ ...previous, loading: false, error: true }));
    } finally {
      if (ownerRef.current === owner) busyRef.current = false;
    }
  }, [restoreOne, update]);

  const loadFull = useCallback(async (id: string) => {
    const owner = ownerRef.current;
    const restore = sourceRef.current?.restoreConversation;
    const target = stateRef.current.loaded.find((item) => item.id === id);
    if (!owner || !target || target.loadingFull || busyRef.current || fullBusy()) return;
    const patch = (change: Partial<LoadedThreadSegment>) => update(owner, (previous) => ({
      ...previous, loaded: previous.loaded.map((item) => item.id === id ? { ...item, ...change } : item),
    }));
    busyRef.current = true;
    patch({ loadingFull: true, fullError: false });
    try {
      if (!restore) throw new Error("restore_unavailable");
      const restored = await restore(id) as ThreadSession | null | undefined;
      if (!restored || restored.summaryOnly === true || !restored.messages?.length) throw new Error("still_summary");
      const messages = await restoreOne(restored, owner);
      patch({ session: restored, messages, summaryOnly: false, loadingFull: false, fullError: false });
    } catch {
      patch({ loadingFull: false, fullError: true });
    } finally {
      if (ownerRef.current === owner) busyRef.current = false;
    }
  }, [restoreOne, update]);

  const visibleIds = useMemo(() => new Set(segments.map((item) => item.id)), [segments]);
  const order = useMemo(() => new Map(segments.map((item, index) => [item.id, index])), [segments]);
  const shown = useMemo(
    () => current.loaded.filter((item) => visibleIds.has(item.id)).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)),
    [current.loaded, visibleIds, order],
  );
  const loadedCount = current.loaded.filter((item) => visibleIds.has(item.id)).length;

  return {
    segments: shown,
    loading: current.loading,
    error: current.error,
    hasMore: segments.length > loadedCount,
    hasNewer: (() => {
      let newest = -1;
      segments.forEach((item, index) => { if (current.loaded.some((entry) => entry.id === item.id)) newest = index; });
      return newest >= 0 && segments.slice(newest + 1).some((item) => !current.loaded.some((entry) => entry.id === item.id) && !failedNewerRef.current.has(item.id));
    })(),
    loadOlder,
    loadNewer,
    loadFull,
  };
}
