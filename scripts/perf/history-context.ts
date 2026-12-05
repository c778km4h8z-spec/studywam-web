// Offline before/after of task B: tokens sent per turn for a synthetic 100-round solve conversation.
// Before = the old whole-history window; after = first question + summary + recent turns. No network, no model.
import { writeFile } from "node:fs/promises";
import { windowConversationForRequest } from "../../src/ai/conversationContextWindow.ts";
import { messageTokens, planHistoryRequest, stateAfterSummary, type ApiMessage, type HistorySummaryState } from "../../src/ai/historyContext.ts";
import { estimateProviderReservation, resolveProviderTokenPricing } from "../../shared/providerTokenBilling.ts";
import { DEEPSEEK_MAX_OUTPUT_TOKENS, studyModeMaxOutputTokens } from "../../shared/tokenBilling.ts";

const SUMMARY_TOKENS_ASSUMED = 700;
const turn = (round: number, role: string) => `${role} ${round}: ` + "step ".repeat(900);
const tokens = (messages: ApiMessage[]) => messages.reduce((total, message) => total + messageTokens(message), 0);
const messages: ApiMessage[] = [{ role: "user", content: "Problem: a ball is thrown at 20 m/s at 30 degrees from a 15 m cliff." }];
const rows: Record<string, number>[] = [];
let state: HistorySummaryState | null = null, summaries = 0;
for (let round = 1; round <= 100; round++) {
  messages.push({ role: "assistant", content: turn(round, "teacher") }, { role: "user", content: turn(round, "student") });
  const ids = messages.map((_, index) => `m${index}`);
  const before = tokens(windowConversationForRequest(messages));
  let plan = planHistoryRequest(messages, ids, state);
  if (plan.summarize) { summaries++; state = stateAfterSummary(ids, plan.summarize.to, "s".repeat(SUMMARY_TOKENS_ASSUMED * 4)); plan = planHistoryRequest(messages, ids, state); }
  if ([1, 10, 25, 50, 75, 100].includes(round)) rows.push({ round, historyTokensBefore: before, historyTokensAfter: tokens(plan.request), summariesSoFar: summaries });
}
const pricing = resolveProviderTokenPricing("deepseek", "deepseek-flash");
const reserve = (maxTokens: number) => estimateProviderReservation({ messages: [{ content: "x".repeat(2000) }], system: "x".repeat(16_000), imageCount: 0, maxTokens, pricing }).reservedCredits;
const report = {
  schemaVersion: 1,
  measurement: "Synthetic 100-round conversation, ~900-word turns; planning-estimate tokens (shared/textTokenEstimate.ts), not DeepSeek tokenization or live cache hits.",
  rows,
  outputCap: { before: DEEPSEEK_MAX_OUTPUT_TOKENS, after: { solve: studyModeMaxOutputTokens("solve"), explain: studyModeMaxOutputTokens("explain"), chat: studyModeMaxOutputTokens("chat") },
    reservedCreditsForASmallTurn: { before: reserve(DEEPSEEK_MAX_OUTPUT_TOKENS), afterSolve: reserve(studyModeMaxOutputTokens("solve")), afterChat: reserve(studyModeMaxOutputTokens("chat")) } },
};
console.table(rows);
console.log(report.outputCap);
if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(report, null, 2) + "\n");
