import { extractDiagram } from "../../shared/diagramSpec.ts";
import { restoreLiveDiagramMarkers } from "../../shared/diagramMessage.ts";

type Message = { role?: unknown; id?: unknown; displayText?: unknown; content?: unknown; apiContent?: unknown; diagrams?: unknown; generationStatus?: unknown };

/** Ignore a blank current assistant placeholder when identifying the student's turn. */
export function bounceMessageContext(messages: readonly Message[], replyStarted: boolean) {
  const last = messages.at(-1);
  const reply = last?.role === "assistant" ? last : undefined;
  const body = reply?.displayText ?? reply?.content ?? reply?.apiContent;
  const source = restoreLiveDiagramMarkers(typeof body === "string" ? body : "", reply?.diagrams);
  const fragments = extractDiagram(source);
  return {
    drawing: fragments.some(fragment => fragment.kind === "diagram" && !fragment.closed),
    answerStarted: replyStarted && fragments.some(fragment => fragment.kind === "text" ? Boolean(fragment.text.trim()) : fragment.closed),
    cancelled: reply?.generationStatus === "incomplete",
  };
}
