/**
 * 转录里「一轮」的 memo 比较。
 *
 * turnsFromMessages 每次渲染都会生成全新的 Turn / 消息对象，引用比较永远不等，
 * 所以按内容比较：先比引用，再逐层比普通对象和数组（有深度上限，超出视为不同）。
 * 流式期间历史轮次内容没变 → 相等 → 不重渲染；只有正在出字的那一轮变化。
 */
const MAX_DEPTH = 8;

export function sameValue(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (depth >= MAX_DEPTH) return false;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const arrayA = Array.isArray(a);
  if (arrayA !== Array.isArray(b)) return false;
  if (arrayA) {
    const listA = a as unknown[];
    const listB = b as unknown[];
    if (listA.length !== listB.length) return false;
    for (let i = 0; i < listA.length; i += 1) if (!sameValue(listA[i], listB[i], depth + 1)) return false;
    return true;
  }
  const proto = Object.getPrototypeOf(a);
  if (proto !== Object.getPrototypeOf(b) || (proto !== Object.prototype && proto !== null)) return false;
  const recordA = a as Record<string, unknown>;
  const recordB = b as Record<string, unknown>;
  const keysA = Object.keys(recordA);
  if (keysA.length !== Object.keys(recordB).length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(recordB, key)) return false;
    if (!sameValue(recordA[key], recordB[key], depth + 1)) return false;
  }
  return true;
}

/** 这些 prop 每次渲染都是新对象，按内容比较；其余 prop 按引用比较。 */
const CONTENT_PROPS = new Set(["turn", "replyMarks", "sheetMarks"]);

export function turnRowPropsEqual<P extends object>(previous: P, next: P): boolean {
  const a = previous as Record<string, unknown>;
  const b = next as Record<string, unknown>;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (CONTENT_PROPS.has(key) ? !sameValue(a[key], b[key]) : !Object.is(a[key], b[key])) return false;
  }
  return true;
}
