/**
 * 从页面别处带着问题打开会话内旁支（D1-4「这处为什么？」）。
 * 旁支只在挂着它的页面可用：有人在听就交给它并返回 true；没人听返回 false，调用方改在主对话里问。
 */
type Listener = (question: string) => void;
const listeners = new Set<Listener>();

export function onSideQuestion(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function requestSideQuestion(question: string): boolean {
  if (!listeners.size) return false;
  listeners.forEach(listener => listener(question));
  return true;
}

/** 当前页面有没有可用的旁支。 */
export const sideQuestionAvailable = (): boolean => listeners.size > 0;
