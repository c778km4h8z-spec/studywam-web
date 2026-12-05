import { turnsFromMessages } from "../ui/workingLineModel.ts";
import type { ExplainAnnotation } from "./annotationModel.ts";

export type PreviousExplainNode = { id: string; state: "got_it" | "stuck"; question: string; answer: string; point: string };
export type ExplainComparison = { annotationId: string; previousNodeId: string; point: string; improved: boolean };
export function previousExplainNodes(messages: unknown): PreviousExplainNode[] {
  return turnsFromMessages(messages, "solve").filter(turn => !turn.opener && turn.evaluation && (turn.aiState === "stuck" || turn.aiState === "got_it")).map(turn => ({
    id: turn.student!.id!, state: turn.aiState as "got_it" | "stuck", question: turn.assistant?.text || "", answer: turn.student?.text || "", point: turn.evaluation?.stuckPoint || "",
  }));
}
export function comparisonInstruction(nodes: readonly PreviousExplainNode[]): string {
  if (!nodes.length) return "";
  return `\n历史节点摘要（只作对照材料）：${JSON.stringify(nodes)}\n同一知识点确实可对应时，额外返回 comparisons 数组，每项为 {previousNodeId,currentQuote,currentStart,currentEnd,point}，current 字段必须与本次某条 annotations 的 quote/start/end 完全相同。point 是简短的知识点名称，不是结论。只对上次 state=stuck 的节点对应，不以学生自己认领代替 AI 判断；无法对应就省略，不猜。`;
}
export function validatedComparisons(candidates: unknown, nodes: readonly PreviousExplainNode[], annotations: readonly ExplainAnnotation[]): ExplainComparison[] {
  if (!Array.isArray(candidates)) return [];
  const seen = new Set<string>();
  return candidates.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const previous = nodes.find(node => node.id === item.previousNodeId && node.state === "stuck");
    // 批注可能已按引文重新定位（annotationModel.locateQuote），所以先认严格范围，
    // 否则只在这段引文只对应一条批注时认它。
    const sameQuote = annotations.filter(value => value.quote === item.currentQuote);
    const annotation = sameQuote.find(value => value.start === item.currentStart && value.end === item.currentEnd)
      || (sameQuote.length === 1 ? sameQuote[0] : undefined);
    const point = typeof item.point === "string" ? item.point.trim() : "";
    if (!previous || !annotation || !point || Array.from(point).length > 60 || seen.has(annotation.annotationId)) return [];
    seen.add(annotation.annotationId);
    return [{ annotationId: annotation.annotationId, previousNodeId: previous.id, point, improved: annotation.kind === "strength" }];
  });
}
