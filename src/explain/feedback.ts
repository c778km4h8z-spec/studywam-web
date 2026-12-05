import { paperExplainCopy } from "../copy/paperExplain.ts";
import { parseExplainFeedback } from "../../shared/explainFeedbackParse.ts";

/** 解析逻辑已搬到 shared/explainFeedbackParse.ts（服务端的老师技能也用它）；这里保留原来的导出名。 */
export {
  explainFeedbackJsonStart, isInvalidExplainFeedbackFormat, parseExplainFeedback, requireCompletedExplainFeedback,
  type ExplainFeedbackBlocks, type ExplainFeedbackScore,
} from "../../shared/explainFeedbackParse.ts";

export function formatExplainFeedbackForHistory(value: unknown): string {
  const parsed = parseExplainFeedback(value);
  if (!parsed.structured) return parsed.sourceText;

  const lines: string[] = [];
  if (parsed.verdict) lines.push(paperExplainCopy.historyVerdict(parsed.verdict));
  if (parsed.score) lines.push(paperExplainCopy.historyScore(parsed.score.earned, parsed.score.total));
  if (parsed.correct.length) {
    lines.push(paperExplainCopy.historyCorrect);
    lines.push(...parsed.correct.map((item) => `· ${item}`));
  }
  if (parsed.missed.length) {
    lines.push(paperExplainCopy.historyMissed);
    lines.push(...parsed.missed.map((item) => `· ${item}`));
  }
  if (parsed.next) lines.push(paperExplainCopy.historyNext(parsed.next));
  return lines.join("\n").trim() || parsed.sourceText;
}
