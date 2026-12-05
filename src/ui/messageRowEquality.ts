import { sameValue } from "./turnRowEquality.ts";

/** Snapshots may rebuild message objects; callbacks and other props keep reference semantics. */
export function messageRowPropsEqual<P extends object>(previous: P, next: P): boolean {
  const a = previous as Record<string, unknown>, b = next as Record<string, unknown>;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key =>
    key === "message" ? sameValue(a[key], b[key]) : Object.is(a[key], b[key]));
}
