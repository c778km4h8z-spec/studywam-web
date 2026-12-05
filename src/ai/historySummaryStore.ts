import type { HistorySummaryState } from "./historyContext.ts";
import { HISTORY_SUMMARY_MAX_CHARS } from "../../shared/historySummary.ts";

/** Summaries of long conversations, per account, so a reload does not pay for them again. Only on this device:
 * another device makes its own the first time it needs one. */
const KEY_PREFIX = "studywam:history-summary:v1:";
const MAX_SESSIONS = 100;

type Stored = Record<string, HistorySummaryState & { at: number }>;

function read(ownerId: string): Stored {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(KEY_PREFIX + ownerId) || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Stored : {};
  } catch { return {}; }
}

export function readHistorySummary(ownerId: string, sessionId: string): HistorySummaryState | null {
  if (!ownerId || !sessionId) return null;
  const item = read(ownerId)[sessionId];
  return item && typeof item.text === "string" && Number.isSafeInteger(item.coveredCount) && typeof item.coveredUntilId === "string"
    ? { text: item.text.slice(0, HISTORY_SUMMARY_MAX_CHARS), coveredCount: item.coveredCount, coveredUntilId: item.coveredUntilId } : null;
}

export function writeHistorySummary(ownerId: string, sessionId: string, state: HistorySummaryState): void {
  if (!ownerId || !sessionId) return;
  try {
    const all = read(ownerId);
    all[sessionId] = { ...state, at: Date.now() };
    const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_SESSIONS);
    globalThis.localStorage?.setItem(KEY_PREFIX + ownerId, JSON.stringify(Object.fromEntries(kept)));
  } catch { /* A summary that cannot be kept is made again next time. */ }
}
