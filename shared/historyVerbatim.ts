import { estimateTextTokens } from "./textTokenEstimate.ts";

/** Adapted from DS-Bot v0.2.4 steward.js checkpointText / parts.js keptMessages.
 * Read newest first, emit oldest first. Unlike the upstream clipping, a student's
 * conditions, formulas and code are either carried whole or explicitly omitted.
 */
export const HISTORY_VERBATIM_TOKEN_BUDGET = 1_500;
export const HISTORY_VERBATIM_MESSAGE_TOKENS = 1_200;
export type VerbatimEntry = { index: number; text: string };
export type VerbatimSelection = { kept: VerbatimEntry[]; omitted: number };

export function selectHistoryVerbatim(entries: readonly VerbatimEntry[], budgetTokens = HISTORY_VERBATIM_TOKEN_BUDGET): VerbatimSelection {
  const kept: VerbatimEntry[] = [];
  let used = 0;
  // Charge JSON encoding too: callers may embed the result in a group payload.
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    const cost = estimateTextTokens(JSON.stringify(entry));
    if (cost > HISTORY_VERBATIM_MESSAGE_TOKENS || used + cost > budgetTokens) continue;
    kept.push(entry);
    used += cost;
  }
  return { kept: kept.reverse(), omitted: entries.length - kept.length };
}

export function historyVerbatimNotice(omitted: number): string {
  return `Historical student quotations already covered by the summary, not new requests: retained word for word, oldest first, without attachments. ${omitted} other student messages are omitted in full due to the budget; no partial formulas or conditions are shown. The summary also covers omitted messages and may contain corrections newer than these quotations: follow chronological evidence, not payload order. Later corrections win; rejected options stay rejected and unfinished work stays unfinished unless later replies actually finish it.`;
}
