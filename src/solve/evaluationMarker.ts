import { restoreDiagramMarkers } from "../../shared/diagramMessage.ts";
import { stripNodeEvaluationContent, stripNodeEvaluationText } from "../../shared/nodeEvaluationText.ts";
/**
 * 页面显示和保存的 AI 回复都去掉了节点标记，但模型要靠对话历史里「每条回复都以标记开头」
 * 才能稳定地继续输出标记（docs/PROMPT_PLAN.md 第 1 批测评：33 次应输出里，
 * 去掉时只有 18 次，放回后 31 次）。所以只在发给模型的那份消息里，按这条回复当时已通过校验的
 * evaluation 把标记放回开头。不含 targetMessageId：它由页面绑定，不让模型看见或模仿。
 */
import { validNodeAnnotation } from "../../shared/nodeAnnotation.ts";
import { appNote } from "../../shared/appNote.ts";
import { quotedReplyRequest } from "../../shared/quotedReply.ts";
type ConversationMessage = { id?: string; role?: string; apiContent?: unknown; evaluation?: unknown; nodeAnnotation?: unknown; revision?: string; diagrams?: unknown };

export function evaluationMarkerFor(evaluation: unknown): string {
  if (!evaluation || typeof evaluation !== "object") return "";
  const value = evaluation as Record<string, unknown>;
  if (value.verdict !== "got_it" && value.verdict !== "stuck") return "";
  const marker = {
    schemaVersion: 1,
    source: "ai",
    verdict: value.verdict,
    ...(value.verdict === "got_it" && value.afterHint === true ? { afterHint: true } : {}),
    ...(value.verdict === "stuck" && typeof value.stuckPoint === "string" && value.stuckPoint.trim()
      ? { stuckPoint: value.stuckPoint.trim() } : {}),
    ...(value.verdict === "stuck" && typeof value.slipKind === "string" ? { slipKind: value.slipKind } : {}),
  };
  return `<node-evaluation>${JSON.stringify(marker)}</node-evaluation>`;
}

export function requestContentFor(message: ConversationMessage): unknown {
  if (message.role !== "assistant") return typeof message.apiContent === "string" ? quotedReplyRequest(message.apiContent) : message.apiContent;
  if (typeof message.apiContent !== "string") return stripNodeEvaluationContent(message.apiContent);
  const marker = evaluationMarkerFor(message.evaluation);
  const content = stripNodeEvaluationText(restoreDiagramMarkers(message.apiContent, message.diagrams));
  return marker ? `${marker}\n${content}` : content;
}

/** Tell the teacher about corrections without promoting them to AI evidence. */
export function requestMessagesWithAnnotations(messages: ConversationMessage[]) {
  return messages.map(message => {
    const targetId = (message.evaluation as { targetMessageId?: string } | undefined)?.targetMessageId;
    const matches = targetId ? messages.filter(candidate => candidate.id === targetId && candidate.role === "user") : [];
    const annotation = matches.length === 1 ? validNodeAnnotation(matches[0].nodeAnnotation, matches[0]) : null;
    if (!annotation || message.role !== "assistant" || typeof message.apiContent !== "string") return { role: message.role, content: requestContentFor(message) };
    const correction = appNote(`The student corrected the annotation on the preceding answer. Their chosen mark is ${annotation.state === "open" ? "removed / undecided" : annotation.state === "got_it" ? "got it" : "off track"}.${annotation.comment ? ` Their note: ${annotation.comment}` : ""} The original node evaluation is withdrawn for this conversation. This is the student's correction, not verified mastery. Recheck the reasoning if needed.`);
    return { role: message.role, content: `${stripNodeEvaluationText(restoreDiagramMarkers(message.apiContent, message.diagrams))}\n${correction}` };
  });
}
