import { normalizeSlipKind, type SlipKind } from "../../shared/slipKind.ts";
import { isStableMessageId } from "../messageId.ts";

export type NodeEvaluation = {
  schemaVersion: 1;
  targetMessageId: string;
  source: "ai";
  verdict: "got_it" | "stuck";
  targetRevision?: string;
  stuckPoint?: string;
  afterHint?: true;
  slipKind?: SlipKind;
};

const EMPTY_ANSWER = /^(不知道|不清楚|不会|不会做|没思路|没有思路|我不知道)[。！!？?，,、\s]*$/u;

/** 整条回答只是"不知道"之类的无作答短语。AI 的 got_it 不能挂在它上面。 */
export function isEmptyAnswerText(text: unknown): boolean {
  return EMPTY_ANSWER.test(String(text || "").trim());
}

export function validNodeEvaluation(
  value: unknown,
  target: { id?: string; role?: string; text?: string; revision?: string },
): NodeEvaluation | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.schemaVersion !== 1 || candidate.source !== "ai") return null;
  if (typeof candidate.targetMessageId !== "string" || candidate.targetMessageId !== target.id) return null;
  if (target.role !== "user" || typeof target.id !== "string" || !isStableMessageId(target.id)) return null;
  if (candidate.verdict !== "got_it" && candidate.verdict !== "stuck") return null;
  if (candidate.targetRevision !== undefined
    && (typeof target.revision !== "string" || candidate.targetRevision !== target.revision)) return null;
  // Reject only answers that are entirely a no-answer phrase. Do not reject a
  // substantive answer merely because it contains “不知道” as a clause.
  if (candidate.verdict === "got_it" && isEmptyAnswerText(target.text)) return null;
  const slipKind = candidate.verdict === "stuck" ? normalizeSlipKind(candidate.slipKind) : undefined;
  const stuckPoint = candidate.verdict === "stuck" && typeof candidate.stuckPoint === "string" ? candidate.stuckPoint.trim().slice(0, 120) : "";
  return {
    ...(slipKind ? { slipKind } : {}),
    ...(stuckPoint ? { stuckPoint } : {}),
    schemaVersion: 1,
    targetMessageId: target.id,
    source: "ai",
    verdict: candidate.verdict,
    ...(candidate.verdict === "got_it" && candidate.afterHint === true ? { afterHint: true as const } : {}),
    ...(typeof candidate.targetRevision === "string" ? { targetRevision: candidate.targetRevision } : {}),
  };
}
