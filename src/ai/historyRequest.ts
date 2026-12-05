import { fetchWithAuthRetry, type AuthSessionGetter } from "../auth/sessionRequest.ts";
import type { HistorySummaryMessage, HistorySummaryMode } from "../../shared/historySummary.ts";
import { planHistoryRequest, stateAfterSummary, summaryMessages, type ApiMessage } from "./historyContext.ts";
import { readHistorySummary, writeHistorySummary } from "./historySummaryStore.ts";

export type SummaryAuth = { accessToken: string; getSession?: AuthSessionGetter; signal?: AbortSignal };

export async function requestHistorySummary(mode: HistorySummaryMode, previous: string, messages: HistorySummaryMessage[], auth: SummaryAuth) {
  const response = await fetchWithAuthRetry("/api/context-summary", {
    accessToken: auth.accessToken, getSession: auth.getSession,
    signal: auth.signal ? AbortSignal.any([auth.signal, AbortSignal.timeout(35_000)]) : AbortSignal.timeout(35_000),
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode, previous: previous || undefined, messages }),
  });
  const data = await response.json().catch(() => null) as { ok?: boolean; summary?: string; usage?: unknown } | null;
  if (!response.ok || !data?.ok || typeof data.summary !== "string" || !data.summary) throw new Error("context_summary_failed");
  return data;
}

/**
 * The messages to send for this turn. When the older part has grown past its threshold, it is summarized first
 * (a small separate request) and the summary is kept for later turns. Both the cached and freshly summarized
 * paths use the same bounded original-student-message planner. If summarizing fails the existing recent window
 * remains answerable; retaining originals never starts an additional model request.
 */
export async function historyRequestMessages({ messages, ids, ownerId, sessionId, mode, auth, onUsage }: {
  messages: ApiMessage[]; ids: string[]; ownerId: string; sessionId: string; mode: HistorySummaryMode;
  auth: SummaryAuth; onUsage?: (usage: unknown) => void;
}): Promise<ApiMessage[]> {
  const state = readHistorySummary(ownerId, sessionId);
  const plan = planHistoryRequest(messages, ids, state);
  if (!plan.summarize || !ownerId || !sessionId || !auth.accessToken) return plan.request;
  const { from, to, previous } = plan.summarize;
  const { items, consumed } = summaryMessages(messages.slice(from, to), previous);
  if (!items.length || !consumed) return plan.request;
  try {
    const result = await requestHistorySummary(mode, previous, items, auth);
    if (result.usage) onUsage?.(result.usage);
    const next = stateAfterSummary(ids, from + consumed, result.summary!);
    writeHistorySummary(ownerId, sessionId, next);
    return planHistoryRequest(messages, ids, next).request;
  } catch (error) {
    if (auth.signal?.aborted) throw error;
    return plan.request;
  }
}
