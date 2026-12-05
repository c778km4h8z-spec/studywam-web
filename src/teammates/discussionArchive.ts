import type { TeammateDiscussionArchive, TeammateMessage } from "../../shared/teammates.ts";
import { HISTORY_SUMMARY_INPUT_MAX_CHARS, HISTORY_SUMMARY_MAX_CHARS, HISTORY_SUMMARY_MESSAGE_MAX_CHARS, HISTORY_SUMMARY_SPEAKER_MAX_CHARS, type HistorySummaryMessage } from "../../shared/historySummary.ts";
import { requestHistorySummary, type SummaryAuth } from "../ai/historyRequest.ts";

/**
 * Teammate discussions as "archived summary + recent messages" (context-cost task C). Once the unarchived part
 * passes the trigger, its oldest messages are folded into the archive in one batch, keeping the recent ones word
 * for word; the request then stays the same at its start until the next batch, for every speaker in the room.
 */
export const DISCUSSION_ARCHIVE_TRIGGER_CHARS = 90_000;
export const DISCUSSION_RECENT_KEEP_CHARS = 24_000;
export const DISCUSSION_RECENT_KEEP_MESSAGES = 8;

const KEY_PREFIX = "studywam:teammate-archive:v1:";
const MAX_ROOMS = 100;
type Stored = Record<string, TeammateDiscussionArchive & { at: number }>;

const size = (message: TeammateMessage) => message.text.length + 48;

/** Which messages to fold in next, or null while the unarchived part is under the trigger. Pure. */
export function planDiscussionArchive(messages: readonly TeammateMessage[], archive: TeammateDiscussionArchive | null): { from: number; to: number } | null {
  const valid = archive && archive.covered > 0 && archive.covered < messages.length && messages[archive.covered - 1]?.id === archive.untilId;
  const from = valid ? archive!.covered : 0;
  const open = messages.slice(from);
  if (open.reduce((total, message) => total + size(message), 0) <= DISCUSSION_ARCHIVE_TRIGGER_CHARS) return null;
  let kept = 0, to = messages.length;
  while (to > from && (messages.length - to < DISCUSSION_RECENT_KEEP_MESSAGES || kept + size(messages[to - 1]) <= DISCUSSION_RECENT_KEEP_CHARS)) {
    kept += size(messages[to - 1]); to--;
  }
  return to > from ? { from, to } : null;
}

export function archiveInput(messages: readonly TeammateMessage[], previous: string, nameOf: (id: string) => string): { items: HistorySummaryMessage[]; consumed: number } {
  const items: HistorySummaryMessage[] = [];
  let total = previous.length, consumed = 0;
  for (const message of messages) {
    const text = message.text;
    if (text.length > HISTORY_SUMMARY_MESSAGE_MAX_CHARS) break;
    if (total + text.length > HISTORY_SUMMARY_INPUT_MAX_CHARS) break;
    consumed++;
    if (!text.trim()) continue;
    total += text.length;
    const who = message.role === "assistant" ? message.speaker : message.from;
    items.push({ role: message.role, text, ...(who ? { speaker: nameOf(who).slice(0, HISTORY_SUMMARY_SPEAKER_MAX_CHARS) || who } : {}) });
  }
  return { items, consumed };
}

function read(ownerId: string): Stored {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(KEY_PREFIX + ownerId) || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Stored : {};
  } catch { return {}; }
}

export function readDiscussionArchive(ownerId: string, sessionId: string): TeammateDiscussionArchive | null {
  const item = ownerId && sessionId ? read(ownerId)[sessionId] : undefined;
  return item && typeof item.text === "string" && Number.isSafeInteger(item.covered) && typeof item.untilId === "string"
    ? { text: item.text.slice(0, HISTORY_SUMMARY_MAX_CHARS), covered: item.covered, untilId: item.untilId } : null;
}

function writeDiscussionArchive(ownerId: string, sessionId: string, archive: TeammateDiscussionArchive) {
  try {
    const all = read(ownerId);
    all[sessionId] = { ...archive, at: Date.now() };
    const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_ROOMS);
    globalThis.localStorage?.setItem(KEY_PREFIX + ownerId, JSON.stringify(Object.fromEntries(kept)));
  } catch { /* Made again next time. */ }
}

/**
 * The archive to send with this round, extending it first when the discussion has grown past the trigger. A failed
 * summary keeps the previous archive (or none): the request then falls back to the old size budget, as before.
 */
export async function ensureDiscussionArchive({ ownerId, sessionId, messages, nameOf, auth, onUsage }: {
  ownerId: string; sessionId: string; messages: readonly TeammateMessage[]; nameOf: (id: string) => string;
  auth: SummaryAuth; onUsage?: (usage: unknown) => void;
}): Promise<TeammateDiscussionArchive | undefined> {
  const current = readDiscussionArchive(ownerId, sessionId);
  const plan = planDiscussionArchive(messages, current);
  const usable = current && current.covered > 0 && current.covered < messages.length && messages[current.covered - 1]?.id === current.untilId ? current : null;
  if (!plan || !auth.accessToken) return usable || undefined;
  const previous = plan.from > 0 && usable ? usable.text : "";
  const { items, consumed } = archiveInput(messages.slice(plan.from, plan.to), previous, nameOf);
  if (!items.length || !consumed) return usable || undefined;
  try {
    const result = await requestHistorySummary("teammates", previous, items, auth);
    if (result.usage) onUsage?.(result.usage);
    const next = { text: result.summary!, covered: plan.from + consumed, untilId: messages[plan.from + consumed - 1].id };
    writeDiscussionArchive(ownerId, sessionId, next);
    return next;
  } catch (error) {
    if (auth.signal?.aborted) throw error;
    return usable || undefined;
  }
}
