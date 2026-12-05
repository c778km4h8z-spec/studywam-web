import { persistedDiagrams, projectDiagramMessage, restoreDiagramMarkers, studentDiagramText } from "../../shared/diagramMessage.ts";
import type { DiagramContext } from "../../shared/diagramSpec.ts";
import { stripNodeEvaluationText } from "../../shared/nodeEvaluationText.ts";
import { normalizeDiagramForbidList } from "../../shared/practiceForbid.ts";

type HistoryTextMessage = { role?: unknown; displayText?: unknown; text?: unknown; content?: unknown; diagrams?: unknown };

/** Project old assistant records at read boundaries without changing stored evidence. */
export function cleanAssistantHistoryText<T extends HistoryTextMessage>(message: T, context: DiagramContext = {}): T {
  if (message?.role !== "assistant") return message;
  let cleaned = message;
  for (const key of ["displayText", "text", "content"] as const) {
    const original = message[key];
    if (typeof original !== "string") continue;
    const text = stripNodeEvaluationText(original);
    if (text === original) continue;
    if (cleaned === message) cleaned = { ...message };
    cleaned[key] = text;
    if (key === "displayText" && persistedDiagrams(message.diagrams).length > 0) {
      // Stored diagram offsets refer to the original body. Reconstruct first so
      // removing hidden text also moves the offsets to the cleaned body.
      const projected = projectDiagramMessage(stripNodeEvaluationText(restoreDiagramMarkers(original, message.diagrams)), context);
      cleaned.displayText = projected.displayText;
      cleaned.diagrams = persistedDiagrams(projected.diagrams);
    }
  }
  return cleaned;
}

export function cleanHistorySessionText<T extends { messages?: unknown[]; diagramForbid?: unknown }>(session: T): T {
  if (!Array.isArray(session?.messages)) return session;
  const records = session.messages.filter((message): message is HistoryTextMessage => Boolean(message) && typeof message === "object");
  const context: DiagramContext = {
    student: studentDiagramText(records),
    forbid: normalizeDiagramForbidList(session.diagramForbid) ?? undefined,
  };
  const messages = session.messages.map(message => message && typeof message === "object"
    ? cleanAssistantHistoryText(message as HistoryTextMessage, context) : message);
  return messages.some((message, index) => message !== session.messages![index])
    ? { ...session, messages } : session;
}
