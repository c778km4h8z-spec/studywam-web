// Frozen P4 validator from the remote baseline, before F11 placement.
import { validStoredDiagrams, studentDiagramText } from "../../shared/diagramMessage.ts";
import { isChatgptSubmission } from "../../shared/chatgptSubmission.ts";
import { validNodeAnnotation } from "../../shared/nodeAnnotation.ts";
import { isDiagramForbidList } from "../../shared/practiceForbid.ts";
/** Canonical history protocol. This is never a provider-context/summary format. */
export const CONVERSATION_SCHEMA = 1;
export const MAX_CONVERSATION_BYTES = 4 * 1024 * 1024;
export const MAX_CONVERSATION_IMAGE_BYTES = 12 * 1024 * 1024;
export type ConversationAsset = { messageId: string; slot: number; hash: string; type: string; size: number };
export type ConversationDocument = {
  schemaVersion: 1;
  imageMode: "text" | "full";
  session: Record<string, any> & { id: string; messages: Record<string, any>[] };
  assets: ConversationAsset[];
};
export const hashPattern = /^[a-f0-9]{64}$/;
export function conversationId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value)) throw new Error("invalid_conversation_id");
  return value;
}
export function stableJson(value: any): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
export async function contentHash(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const hash = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}
const sessionFields = ["subject", "historyType", "title", "problem", "explanation", "feedbackRaw", "hadImage", "wrongBookEntryId", "completed", "createdAt", "updatedAt", "activeDurationMs", "lastStoppedAt", "lastStoppedMessageId", "contextTarget", "revisions", "diagramForbid"];
// selfClaim (P6) is a student-message field kept separate from AI evaluation.
const messageFields = ["role", "displayText", "hadImage", "imageCount", "evaluation", "selfClaim", "nodeAnnotation", "revision", "generationStatus", "submission", "diagrams"];
function pick(source: any, fields: string[]) {
  return Object.fromEntries(fields.filter(k => source[k] !== undefined).map(k => [k, source[k]]));
}
export function canonicalSession(source: any): ConversationDocument["session"] {
  if (!source || source.summaryOnly || !Array.isArray(source.messages) || !source.messages.length) throw new Error("complete_history_required");
  const id = conversationId(source.id);
  const messages = source.messages.map((m: any, index: number) => ({
    ...pick(m, messageFields),
    ...(m.imageIds?.length && !m.imageCount ? { imageCount: m.imageIds.length } : {}),
    // Do not promote old positional identities into evidence-bearing msg-* ids.
    id: m.id || `legacy:${id}:${index}`,
  }));
  return { ...pick(source, sessionFields), id, messages };
}
export function validateConversation(value: any): asserts value is ConversationDocument {
  if (!value || value.schemaVersion !== 1 || !["text", "full"].includes(value.imageMode) || !Array.isArray(value.assets)) throw new Error("invalid_conversation");
  const canonical = canonicalSession(value.session);
  if (stableJson(canonical) !== stableJson(value.session)) throw new Error("unexpected_history_fields");
  if (canonical.diagramForbid !== undefined && !isDiagramForbidList(canonical.diagramForbid)) {
    throw new Error("invalid_diagram_forbid");
  }
  const ids = new Set<string>();
  for (const m of canonical.messages) {
    if (typeof m.id !== "string" || !m.id || ids.has(m.id) || !["user", "assistant"].includes(m.role) || typeof m.displayText !== "string") throw new Error("invalid_message_identity");
    if (m.diagrams !== undefined && (m.role !== "assistant" || !validStoredDiagrams(m.diagrams, m.displayText, { student: studentDiagramText(canonical.messages), forbid: canonical.diagramForbid }))) throw new Error("invalid_diagrams");
    if (m.imageCount !== undefined && (!Number.isSafeInteger(m.imageCount) || m.imageCount < 0)) throw new Error("invalid_image_count");
    if (m.generationStatus !== undefined && (m.generationStatus !== "incomplete" || m.role !== "assistant" || m.evaluation)) throw new Error("invalid_generation_status");
    if (m.selfClaim !== undefined && (m.role !== "user" || !m.selfClaim || typeof m.selfClaim !== "object" || Array.isArray(m.selfClaim)
      || m.selfClaim.schemaVersion !== 1 || typeof m.selfClaim.claimedAt !== "string" || !Number.isFinite(Date.parse(m.selfClaim.claimedAt))
      || Object.keys(m.selfClaim).some((key: string) => !["schemaVersion", "claimedAt", "targetRevision"].includes(key))
      || (m.selfClaim.targetRevision !== undefined && typeof m.selfClaim.targetRevision !== "string"))) throw new Error("invalid_self_claim");
    if (m.submission !== undefined && !isChatgptSubmission(m.submission)) throw new Error("invalid_submission_provenance");
    if (m.nodeAnnotation !== undefined && !validNodeAnnotation(m.nodeAnnotation, m)) throw new Error("invalid_node_annotation");
    ids.add(m.id);
  }
  // Preserve evidence exactly; never re-target an evaluation to another message.
  for (const m of canonical.messages) {
    if (m.evaluation?.targetMessageId && !ids.has(m.evaluation.targetMessageId)) throw new Error("dangling_learning_state");
  }
  if (canonical.lastStoppedMessageId && !ids.has(canonical.lastStoppedMessageId)) throw new Error("dangling_stopped_message");
  if (canonical.revisions !== undefined) {
    if (!Array.isArray(canonical.revisions)) throw new Error("invalid_revisions");
    const revisions = new Set<string>();
    for (const revision of canonical.revisions) {
      if (!revision || typeof revision.id !== "string" || revisions.has(revision.id) || !ids.has(revision.explanationMessageId) || !Array.isArray(revision.annotations)) throw new Error("invalid_revision_link");
      if (revision.retryCause !== undefined && (revision.retryCause !== "invalid_supplement" || revision.status !== "incomplete"
        || typeof revision.supplement !== "string" || !revision.supplement.trim())) throw new Error("invalid_revision_retry_cause");
      revisions.add(revision.id);
      for (const annotation of revision.annotations) {
        if (annotation.sessionId !== canonical.id || annotation.explanationMessageId !== revision.explanationMessageId || annotation.revisionId !== revision.id) throw new Error("invalid_annotation_link");
      }
    }
  }
  const slots = new Set<string>();
  for (const a of value.assets) {
    const key = `${a.messageId}:${a.slot}`;
    const m = canonical.messages.find(m => m.id === a.messageId);
    if (!m || !Number.isSafeInteger(a.slot) || a.slot < 0 || a.slot >= (m.imageCount || 0) || slots.has(key) || !hashPattern.test(a.hash) || !["image/jpeg", "image/png", "image/webp"].includes(a.type) || !Number.isSafeInteger(a.size) || a.size <= 0 || a.size > MAX_CONVERSATION_IMAGE_BYTES) throw new Error("invalid_image_link");
    slots.add(key);
  }
  // Text-mode writes may retain references already in the cloud after downgrade.
  // Only the authenticated server can verify that these are not new uploads.
  if (value.imageMode === "full") for (const m of canonical.messages) {
    const expected = m.imageCount || (m.hadImage ? 1 : 0);
    if (value.assets.filter((a: ConversationAsset) => a.messageId === m.id).length !== expected) throw new Error("conversation_image_missing");
  }
  // No binary, local paths or incidental fields can bypass the asset boundary.
  const encoded = stableJson(value);
  if (/data:image\//i.test(encoded)) throw new Error("inline_images_forbidden");
  if (new TextEncoder().encode(encoded).length > MAX_CONVERSATION_BYTES) throw new Error("conversation_too_large");
}
