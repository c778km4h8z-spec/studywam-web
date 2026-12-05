/**
 * Long solve / chat conversations (context-cost task B, docs/CONTEXT_COST_PLAN.md).
 *
 * A request carries the conversation's first question word for word, then one app-written summary of the older
 * turns, then the recent turns as they were. The summary is redone only once enough unsummarized text has piled
 * up again, so between two summaries the start of every request stays the same and the provider's prefix cache
 * keeps hitting.
 */
import { plainMarkedReply } from "./annotationMarks.ts";

/** Recent turns kept word for word after a summary is made. */
export const RECENT_HISTORY_TOKEN_BUDGET = 32_000;
/** Unsummarized text allowed on top of the recent budget before the older part is summarized again. */
export const HISTORY_SUMMARY_TRIGGER_TOKENS = 16_000;
/** The first question stays verbatim (its conditions are what the student asks about later) up to this size. */
export const PINNED_FIRST_MESSAGE_MAX_TOKENS = 6_000;
/** User messages, newest first, that still carry their pictures; older ones say a picture was there. */
export const RECENT_IMAGE_MESSAGES = 2;

export const HISTORY_SUMMARY_MAX_OUTPUT_TOKENS = 800;
export const HISTORY_SUMMARY_MAX_CHARS = 4_000;
export const HISTORY_SUMMARY_INPUT_MAX_CHARS = 240_000;
export const HISTORY_SUMMARY_MESSAGE_MAX_CHARS = 60_000;
export const HISTORY_SUMMARY_MAX_MESSAGES = 600;
export const HISTORY_SUMMARY_MODES = Object.freeze(["solve", "chat", "teammates"] as const);
export type HistorySummaryMode = typeof HISTORY_SUMMARY_MODES[number];

/** speaker: who said it, by display name (teammate chats have several speakers). */
export type HistorySummaryMessage = { role: "user" | "assistant"; text: string; speaker?: string };
export const HISTORY_SUMMARY_SPEAKER_MAX_CHARS = 40;

/** Server-side check of a summary request; null when anything is out of bounds. */
export function parseHistorySummaryRequest(body: unknown): { mode: HistorySummaryMode; previous: string; messages: HistorySummaryMessage[] } | null {
  if (!body || typeof body !== "object") return null;
  const raw = body as Record<string, unknown>;
  if (!HISTORY_SUMMARY_MODES.includes(raw.mode as HistorySummaryMode)) return null;
  const previous = raw.previous === undefined ? "" : raw.previous;
  if (typeof previous !== "string" || previous.length > HISTORY_SUMMARY_MAX_CHARS) return null;
  if (!Array.isArray(raw.messages) || !raw.messages.length || raw.messages.length > HISTORY_SUMMARY_MAX_MESSAGES) return null;
  let total = previous.length;
  const messages: HistorySummaryMessage[] = [];
  for (const item of raw.messages) {
    const message = item as Record<string, unknown> | null;
    if (!message || (message.role !== "user" && message.role !== "assistant") || typeof message.text !== "string") return null;
    if (message.text.length > HISTORY_SUMMARY_MESSAGE_MAX_CHARS) return null;
    if (message.speaker !== undefined && (typeof message.speaker !== "string" || !message.speaker.trim() || message.speaker.length > HISTORY_SUMMARY_SPEAKER_MAX_CHARS)) return null;
    total += message.text.length;
    // 老师回复里的批改代码块（D1）是页面格式，不进摘要。
    const text = message.role === "assistant" ? plainMarkedReply(message.text) : message.text;
    messages.push({ role: message.role, text, ...(typeof message.speaker === "string" ? { speaker: message.speaker.trim() } : {}) });
  }
  if (total > HISTORY_SUMMARY_INPUT_MAX_CHARS) return null;
  return { mode: raw.mode as HistorySummaryMode, previous, messages };
}

/** The summarizer's instructions. A prompt, not student-facing copy (English, like the other prompts). */
export const HISTORY_SUMMARY_SYSTEM = `You compress the earlier part of a tutoring conversation between a student and an AI teacher (in a group chat also AI classmates, named by speaker) so the participants can continue it later without the original messages.
Write a compact summary in the same language the student uses. Keep, as plain facts:
- the problem(s) being worked on, with every given condition, number, formula and what is asked;
- where the student got stuck and what they misunderstood or got wrong, in their own terms;
- the methods, steps and conclusions already explained or reached, with key results;
- anything the student asked for that is not finished yet, and preferences they stated (for example "hints only").
- corrections and changed conditions: the newest statement wins over conflicting earlier messages or summaries; remove stale claims;
- explicitly rejected options or methods, with the reason if stated, so they are not proposed again;
- remaining work, in the student's terms: count a result as done only if an actual reply already gave it; a request, plan or promise is not completion.
- in a group chat, who said what that still matters (who explained which point, who was wrong or unsure, open disagreements), by name.
If an earlier summary is given, merge it with the new messages into one summary; drop nothing still relevant and replace anything superseded. Later verbatim messages in the continuing conversation may supersede this historical summary.
Do not solve anything further, do not add advice, do not address the student. No headings or greetings; short lines are fine. Stay under 600 words.
Text marked as an image placeholder stands for a picture the student sent; describe it only through what the conversation says about it.`;
