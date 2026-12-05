/**
 * Local-only message identity. It is intentionally independent from the
 * cloud record schema so message-level UI/evaluation work can evolve without
 * changing the existing study_records payload contract.
 */
export function makeMessageId(): string {
  const randomPart = typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : Math.random().toString(36).slice(2);
  return `msg-${Date.now()}-${randomPart}`;
}

export { isStableMessageId } from "../shared/messageIdentity.ts";

export function legacyMessageId(sessionId: unknown, index: number): string {
  return `legacy:${String(sessionId || "unknown")}:${index}`;
}
