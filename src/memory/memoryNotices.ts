import { useSyncExternalStore } from "react";

/**
 * 回答下方「记忆已更新」提示的临时状态（§6.4、§7.1）。
 * 只记哪些回答更新过记忆，保存在内存里，不写进对话文档；刷新后不再显示，记忆本身在「记忆」页可查。
 */
const updated = new Set<string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function recordMemoryNotice(messageId: string) {
  if (!messageId || updated.has(messageId)) return;
  updated.add(messageId);
  emit();
}

export function hasMemoryNotice(messageId: string | undefined): boolean {
  return Boolean(messageId && updated.has(messageId));
}

export function useMemoryNotice(messageId: string | undefined): boolean {
  return useSyncExternalStore(subscribe, () => hasMemoryNotice(messageId), () => false);
}

/** 测试用：清空所有提示。 */
export function resetMemoryNotices() {
  updated.clear();
  emit();
}
