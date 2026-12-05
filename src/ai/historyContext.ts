import { estimateTextTokens } from "../../shared/textTokenEstimate.ts";
import { DEEPSEEK_IMAGE_CONTEXT_TOKENS } from "../../shared/deepseekModels.ts";
import { appNote } from "../../shared/appNote.ts";
import { HISTORY_VERBATIM_TOKEN_BUDGET, historyVerbatimNotice, selectHistoryVerbatim } from "../../shared/historyVerbatim.ts";
import {
  HISTORY_SUMMARY_INPUT_MAX_CHARS,
  HISTORY_SUMMARY_MESSAGE_MAX_CHARS,
  HISTORY_SUMMARY_TRIGGER_TOKENS,
  PINNED_FIRST_MESSAGE_MAX_TOKENS,
  RECENT_HISTORY_TOKEN_BUDGET,
  RECENT_IMAGE_MESSAGES,
  type HistorySummaryMessage,
} from "../../shared/historySummary.ts";
import { CONVERSATION_REQUEST_TOKEN_BUDGET, windowConversationForRequest } from "./conversationContextWindow.ts";

/**
 * What a long solve / chat conversation sends each turn (context-cost task B):
 *   first question → summary → budgeted older student originals → recent turns, word for word.
 * The canonical conversation and History keep every message; only the request is shaped here.
 */

export type ApiMessage = { role: string; content: unknown };
export type HistorySummaryState = { text: string; coveredCount: number; coveredUntilId: string };
export type HistoryPlan = {
  request: ApiMessage[];
  /** Older turns to fold into the summary before this request, as [from, to) of the conversation. */
  summarize: { from: number; to: number; previous: string } | null;
};

type Block = { type?: string; text?: unknown };
const IMAGE_PLACEHOLDER = "[An image the student sent earlier. It is not attached again; the replies after it say what it showed.]";
const SUMMARY_IMAGE_PLACEHOLDER = "[image placeholder]";

export function messageTokens(message: ApiMessage): number {
  const content = message?.content;
  if (Array.isArray(content)) {
    return (content as Block[]).reduce((total, block) => block?.type === "image" ? total + DEEPSEEK_IMAGE_CONTEXT_TOKENS
      : typeof block?.text === "string" ? total + estimateTextTokens(block.text) : total, 0);
  }
  return estimateTextTokens(content);
}
const tokensOf = (messages: readonly ApiMessage[]) => messages.reduce((total, message) => total + messageTokens(message), 0);
const hasImage = (message: ApiMessage) => Array.isArray(message.content) && (message.content as Block[]).some(block => block?.type === "image");

/** Pictures in older user messages are not sent again every turn: only the newest few keep theirs. */
export function withoutOldImages(messages: readonly ApiMessage[], keep = RECENT_IMAGE_MESSAGES, pinned = 0): ApiMessage[] {
  let kept = 0;
  const result = [...messages];
  for (let index = result.length - 1; index >= pinned; index--) {
    const message = result[index];
    if (message.role !== "user" || !hasImage(message)) continue;
    if (kept++ < keep) continue;
    const blocks = (message.content as Block[]).filter(block => block?.type !== "image");
    result[index] = { ...message, content: [...blocks, { type: "text", text: IMAGE_PLACEHOLDER }] };
  }
  return result;
}

/** Plain text of one message; pictures become a placeholder. Never cut a condition or formula. */
export function summaryText(message: ApiMessage): string {
  const content = message.content;
  const text = Array.isArray(content)
    ? (content as Block[]).map(block => block?.type === "image" ? SUMMARY_IMAGE_PLACEHOLDER : typeof block?.text === "string" ? block.text : "").filter(Boolean).join("\n")
    : String(content ?? "");
  return text;
}

/** The older turns as the summarizer gets them, and how many of them fit (the rest stay word for word). */
export function summaryMessages(messages: readonly ApiMessage[], previous: string): { items: HistorySummaryMessage[]; consumed: number } {
  const items: HistorySummaryMessage[] = [];
  let total = previous.length;
  let consumed = 0;
  for (const message of messages) {
    const text = summaryText(message);
    if (text.length > HISTORY_SUMMARY_MESSAGE_MAX_CHARS) break;
    if (text && total + text.length > HISTORY_SUMMARY_INPUT_MAX_CHARS) break;
    consumed++;
    if (!text) continue;
    total += text.length;
    items.push({ role: message.role === "user" ? "user" : "assistant", text });
  }
  return { items, consumed };
}

export const summaryNote = (text: string): ApiMessage => ({
  role: "user",
  content: appNote(`Historical summary of the earlier conversation, written by the app. Some student originals may follow; all others are omitted in full, never clipped. Later corrections override earlier claims; rejected options stay rejected; remaining work is not done unless an actual later reply completed it:\n${text}`),
});

/** Index of the first message that fits the recent budget, counting back from the newest (which always stays). */
function recentStart(messages: readonly ApiMessage[], from: number, budget: number): number {
  let used = 0;
  let start = messages.length;
  for (let index = messages.length - 1; index >= from; index--) {
    const cost = messageTokens(messages[index]);
    if (index !== messages.length - 1 && used + cost > budget) break;
    used += cost;
    start = index;
  }
  return start;
}

/**
 * Pure plan for one request. `ids` are the conversation's message ids, index for index with `messages`, so a
 * stored summary is only reused while the messages it covers are still the same ones.
 */
export function planHistoryRequest(messages: readonly ApiMessage[], ids: readonly string[], state: HistorySummaryState | null, budgetTokens = CONVERSATION_REQUEST_TOKEN_BUDGET): HistoryPlan {
  if (messages.length && messageTokens(messages[messages.length - 1]) > budgetTokens) throw new Error("conversation_context_large");
  if (messages.length <= 1) return { request: [...messages], summarize: null };
  const pinned = messages[0].role === "user" && messageTokens(messages[0]) <= PINNED_FIRST_MESSAGE_MAX_TOKENS ? 1 : 0;
  const valid = state && state.text && state.coveredCount > pinned && state.coveredCount < messages.length
    && ids[state.coveredCount - 1] === state.coveredUntilId;
  const covered = valid ? state!.coveredCount : pinned;
  const previous = valid ? state!.text : "";
  const tail = messages.slice(covered);
  let summarize: HistoryPlan["summarize"] = null;
  if (tokensOf(tail) > RECENT_HISTORY_TOKEN_BUDGET + HISTORY_SUMMARY_TRIGGER_TOKENS) {
    const to = recentStart(messages, covered, RECENT_HISTORY_TOKEN_BUDGET);
    if (to > covered) summarize = { from: covered, to, previous };
  }
  const head = [...messages.slice(0, pinned), ...(previous ? [summaryNote(previous)] : [])];
  const currentCost = messageTokens(messages[messages.length - 1]);
  if (tokensOf(head) + currentCost > budgetTokens) throw new Error("conversation_context_large");
  // The existing recent window wins over optional originals when a request approaches its hard limit.
  const recent = windowConversationForRequest(tail, budgetTokens - tokensOf(head));
  const candidates = previous ? messages.slice(pinned, covered).flatMap((message, offset) => {
    if (message.role !== "user") return [];
    const text = typeof message.content === "string" ? message.content : Array.isArray(message.content)
      ? (message.content as Block[]).filter(block => block?.type === "text" && typeof block.text === "string").map(block => block.text).join("\n") : "";
    return text ? [{ index: pinned + offset, text }] : [];
  }) : [];
  const notice = { role: "user", content: appNote(historyVerbatimNotice(candidates.length)) };
  const available = budgetTokens - tokensOf(head) - tokensOf(recent);
  const reserve = candidates.length && available >= messageTokens(notice)
    ? Math.min(available, HISTORY_VERBATIM_TOKEN_BUDGET + messageTokens(notice)) : 0;
  const selected = selectHistoryVerbatim(candidates, Math.max(0, reserve - messageTokens(notice)));
  const originals: ApiMessage[] = reserve ? [
    { role: "user", content: appNote(historyVerbatimNotice(selected.omitted)) },
    ...selected.kept.map(entry => ({ role: "user", content: entry.text })),
  ] : [];
  // Without a (new) summary the tail is still capped by the old full-window rule, so a failed summary never
  // blocks the turn; it only costs what it cost before.
  const request = [...head, ...originals, ...recent];
  return { request: withoutOldImages(request, RECENT_IMAGE_MESSAGES, pinned), summarize };
}

export function stateAfterSummary(ids: readonly string[], to: number, text: string): HistorySummaryState {
  return { text, coveredCount: to, coveredUntilId: ids[to - 1] };
}
