/** Stable evidence identity; legacy positional ids cannot identify learning facts. */
export function isStableMessageId(value: unknown): boolean {
  return typeof value === "string" && /^msg-\d+-[^\s]+$/.test(value.trim());
}
