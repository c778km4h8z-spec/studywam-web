import { normalizeSlipKind, type SlipKind } from "./slipKind.ts";
import { batchCheckCopy, batchCheckText } from "./copy/batchCheck.ts";
import type { Locale } from "./i18n.ts";
import { readNodeEvaluationText } from "./nodeEvaluationText.ts";
export const CORRECT_ANSWER_CLARIFICATION_MARKER = "<已正确待确认/>";

/** 中文原句（旧记录、测试沿用）；显示时用 correctAnswerClarificationText() 按界面语言取。 */
export const CORRECT_ANSWER_CLARIFICATION_TEXT = batchCheckText.zh.correctAnswerClarification;

export function correctAnswerClarificationText(locale?: Locale): string {
  return batchCheckCopy(locale).correctAnswerClarification;
}

export type ParsedSolveReply = {
  text: string;
  replyKind: "correct_answer_clarification" | "guidance";
  evaluation?: {
    schemaVersion: 1;
    targetMessageId: string;
    source: "ai";
    verdict: "got_it" | "stuck";
    /** Only a stuck evaluation may carry a user-facing "卡在哪里" candidate. */
    stuckPoint?: string;
    afterHint?: true;
    slipKind?: SlipKind;
    targetRevision?: string;
  };
};

export function parseSolveReply(value: unknown, expectedTargetMessageId?: string): ParsedSolveReply {
  const original = String(value || "").trim();
  const projected = readNodeEvaluationText(original);
  const text = projected.text.trim();
  let evaluation: ParsedSolveReply["evaluation"];
  if (projected.json !== undefined) {
    try {
      const candidate = JSON.parse(projected.json);
      const explicitTargetMessageId = typeof candidate?.targetMessageId === "string"
        ? candidate.targetMessageId.trim()
        : "";
      // The model's target is never authoritative. A marker without the
      // request-bound target is metadata we cannot safely attach to a local
      // student message, even when the model happened to include an id.
      const boundTargetMessageId = String(expectedTargetMessageId || "").trim();
      const targetMatchesRequest = Boolean(boundTargetMessageId)
        && (!explicitTargetMessageId || explicitTargetMessageId === boundTargetMessageId);
      if (candidate?.schemaVersion === 1 && candidate?.source === "ai"
        && Boolean(boundTargetMessageId)
        && targetMatchesRequest
        && ["got_it", "stuck"].includes(candidate?.verdict)) {
        const stuckPoint = candidate.verdict === "stuck" && typeof candidate.stuckPoint === "string"
          ? candidate.stuckPoint.trim()
          : "";
        const targetRevision = typeof candidate.targetRevision === "string"
          ? candidate.targetRevision.trim()
          : "";
        const slipKind = candidate.verdict === "stuck" ? normalizeSlipKind(candidate.slipKind) : undefined;
        evaluation = {
          schemaVersion: 1,
          targetMessageId: boundTargetMessageId,
          source: "ai",
          verdict: candidate.verdict,
          ...(candidate.verdict === "got_it" && candidate.afterHint === true ? { afterHint: true as const } : {}),
          ...(slipKind ? { slipKind } : {}),
          ...(stuckPoint ? { stuckPoint } : {}),
          ...(targetRevision ? { targetRevision } : {}),
        };
      }
    } catch { /* malformed optional metadata must not break the reply */ }
  }
  if (!text.includes(CORRECT_ANSWER_CLARIFICATION_MARKER)) {
    return { text, replyKind: "guidance", ...(evaluation ? { evaluation } : {}) };
  }

  return {
    text: correctAnswerClarificationText(),
    replyKind: "correct_answer_clarification",
    ...(evaluation ? { evaluation } : {}),
  };
}
