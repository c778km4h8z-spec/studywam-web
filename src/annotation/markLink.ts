import { useCallback, useSyncExternalStore } from "react";

/**
 * 同一条老师回复里「讲到的那一段」和「纸上那一处」互相高亮：两边订阅同一个小仓库，
 * 键是老师回复的消息 id，值是当前亮着的批改编号。
 */
const active = new Map<string, number | null>();
const listeners = new Map<string, Set<() => void>>();

export function setActiveMark(replyId: string, id: number | null): void {
  if ((active.get(replyId) ?? null) === id) return;
  active.set(replyId, id);
  listeners.get(replyId)?.forEach(listener => listener());
}

export function useActiveMark(replyId: string): [number | null, (id: number | null) => void] {
  const subscribe = useCallback((listener: () => void) => {
    const set = listeners.get(replyId) ?? new Set();
    set.add(listener); listeners.set(replyId, set);
    return () => { set.delete(listener); };
  }, [replyId]);
  const value = useSyncExternalStore(subscribe, () => active.get(replyId) ?? null, () => null);
  const set = useCallback((id: number | null) => setActiveMark(replyId, id), [replyId]);
  return [value, set];
}
