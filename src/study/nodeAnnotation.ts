import { validNodeAnnotation, type NodeAnnotationEdit } from "../../shared/nodeAnnotation.ts";
import { validNodeEvaluation } from "../ui/nodeEvidence.ts";

export type EditNodeAnnotation = (messageId: string, edit: NodeAnnotationEdit | null) => Promise<boolean>;

export function withNodeAnnotation<T extends Record<string, any>>(messages: T[], id: string, edit: NodeAnnotationEdit | null, now = () => new Date()): T[] {
  const matches = messages.filter(message => message.id === id);
  if (matches.length !== 1) return messages;
  const target = matches[0];
  if (target.role !== "user") return messages;
  if (edit === null) {
    if (!target.nodeAnnotation) return messages;
    return messages.map(message => {
      if (message !== target) return message;
      const { nodeAnnotation: _removed, ...rest } = message;
      return rest as T;
    });
  }
  const normalized = { ...target, text: target.displayText ?? target.text };
  const evaluation = validNodeEvaluation(target.evaluation, normalized)
    || messages.slice(messages.indexOf(target) + 1).map(message => validNodeEvaluation(message.evaluation, normalized)).find(Boolean);
  if (!evaluation) return messages;
  const annotation = {
    schemaVersion: 1, source: "student", targetMessageId: id,
    ...(typeof target.revision === "string" ? { targetRevision: target.revision } : {}),
    state: edit.state, comment: edit.comment.trim().slice(0, 240), updatedAt: now().toISOString(),
  };
  if (!validNodeAnnotation(annotation, target)) return messages;
  return messages.map(message => message === target ? { ...message, nodeAnnotation: annotation } : message);
}

/** Retries keep their sent content/settings, but must retain edits to earlier annotations. */
export function withCurrentNodeAnnotations<T extends Record<string, any>>(snapshot: T[], current: T[]): T[] {
  return snapshot.map(message => {
    if (message.role !== "user") return message;
    const matches = current.filter(candidate => candidate.id === message.id && candidate.role === "user" && candidate.revision === message.revision);
    if (matches.length !== 1) return message;
    const { nodeAnnotation: _old, ...rest } = message;
    const annotation = validNodeAnnotation(matches[0].nodeAnnotation, message);
    return (annotation ? { ...rest, nodeAnnotation: annotation } : rest) as T;
  });
}
