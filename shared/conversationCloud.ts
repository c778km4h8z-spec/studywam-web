import { storedSearchStatus } from "./webSearch.ts";
import { validStoredDiagrams, studentDiagramText } from "./diagramMessage.ts";
import { isChatgptSubmission } from "./chatgptSubmission.ts";
import { validNodeAnnotation } from "./nodeAnnotation.ts";
import { explainCheckFrom, storedTeacherChoicesFrom } from "./teacherTools.ts";
import { reviewMarkFrom } from "./reviewChat.ts";
import { storedHomeworkCheckFrom } from "./storedHomeworkCheck.ts";
import { isDiagramForbidList } from "./practiceForbid.ts";
import { isNotebookStudyMode, validNotebookStudyId, type NotebookStudyPlacement } from "./notebookStudy.ts";
import type { ConversationSearchMetadata } from "./conversationSearchMetadata.ts";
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
/** Preserve the original identity for old writers; new metadata is part of its operation. */
export async function conversationOperationId(id: string, revision: number, hash: string, placement?: NotebookStudyPlacement, searchMetadata?: ConversationSearchMetadata): Promise<string> {
  return contentHash(`${id}:${revision}:${hash}${placement ? `:${await contentHash(stableJson(placement))}` : ""}${searchMetadata ? `:search:${await contentHash(stableJson(searchMetadata))}` : ""}`);
}
const sessionFields = ["subject", "historyType", "title", "problem", "explanation", "feedbackRaw", "hadImage", "wrongBookEntryId", "completed", "createdAt", "updatedAt", "activeDurationMs", "lastStoppedAt", "lastStoppedMessageId", "contextTarget", "revisions", "diagramForbid"];
// The teammates sidecar never goes on the schema-1 wire; teammate chats sync as separate `tm:` documents (teammatesCloud.ts).
// Legacy Android APKs still write selfClaim: accept it in the whitelist; readers ignore it.
// explainCheck (F18 U6) is the teacher's explanation check on a learner message: exactly the `explainCheck` stream event, read back
// through explainCheckFrom (so its text lengths, note count and sourceText size are bounded there).
// review (F19 R2) marks a message the page put into the conversation during a review: exactly reviewMarkFrom's form, assistant only.
// choices (F19 R3) are the teacher's tappable options on its reply and which one the learner chose: exactly storedTeacherChoicesFrom's
// form, assistant only.
// homeworkCheck (F20 H5) is the teacher's homework check on its reply (a pending job id, the whole list with the questions already gone
// through, or "failed"): exactly storedHomeworkCheckFrom's form, assistant only. A half list is never in this form.
const messageFields = ["role", "displayText", "hadImage", "imageCount", "evaluation", "selfClaim", "nodeAnnotation", "explainCheck", "review", "choices", "homeworkCheck", "revision", "generationStatus", "submission", "diagrams"];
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
/** Local edit identity includes sidecars, while schema-1 wire bytes stay frozen. */
export function canonicalLocalSession(source: any): ConversationDocument["session"] {
  const session = canonicalSession(source);
  Object.assign(session, pick(source, ["notebookId", "studyMode"]));
  session.messages = session.messages.map((message, index) => {
    const raw = source.messages[index];
    // No source list is kept: an older message that had one now only says the web was searched.
    const status = storedSearchStatus(raw);
    return { ...message,
      ...(message.role === "user" && raw.webSearch === true ? { webSearch: true } : {}),
      ...(message.role === "assistant" && status ? { searchStatus: status } : {}),
    };
  });
  return session;
}
export function validateConversation(value: any): asserts value is ConversationDocument {
  if (!value || value.schemaVersion !== 1 || !["text", "full"].includes(value.imageMode) || !Array.isArray(value.assets)) throw new Error("invalid_conversation");
  if (value.session?.notebookId !== undefined && value.session.notebookId !== null && !validNotebookStudyId(value.session.notebookId)) throw new Error("invalid_notebook_id");
  if (value.session?.studyMode !== undefined && value.session.studyMode !== null && !isNotebookStudyMode(value.session.studyMode)) throw new Error("invalid_notebook_study_mode");
  const canonical = canonicalSession(value.session);
  if (stableJson(canonical) !== stableJson(value.session)) throw new Error("unexpected_history_fields");
  if (canonical.notebookId !== undefined && canonical.notebookId !== null && !validNotebookStudyId(canonical.notebookId)) throw new Error("invalid_notebook_id");
  if (canonical.studyMode !== undefined && canonical.studyMode !== null && !isNotebookStudyMode(canonical.studyMode)) throw new Error("invalid_notebook_study_mode");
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
    // Only a learner message carries a check, and it must already be in the form explainCheckFrom produces: unknown keys, over-long
    // text or more than the allowed notes make it differ and the document is refused.
    if (m.explainCheck !== undefined && (m.role !== "user" || stableJson(explainCheckFrom(m.explainCheck)) !== stableJson(m.explainCheck))) throw new Error("invalid_explain_check");
    // A review mark sits only on a page-written (assistant) message, in its canonical form, and never with an AI evaluation.
    if (m.review !== undefined && (m.role !== "assistant" || m.evaluation !== undefined || stableJson(reviewMarkFrom(m.review)) !== stableJson(m.review))) throw new Error("invalid_review_mark");
    // Teacher choices sit only on an assistant message, in their canonical form (the chosen index must name one of the options).
    if (m.choices !== undefined && (m.role !== "assistant" || stableJson(storedTeacherChoicesFrom(m.choices)) !== stableJson(m.choices))) throw new Error("invalid_teacher_choices");
    // The homework check sits only on an assistant message, in its canonical form: a list that is not whole, unknown keys or a seen id
    // that is not in the list make it differ and the document is refused.
    if (m.homeworkCheck !== undefined && (m.role !== "assistant" || stableJson(storedHomeworkCheckFrom(m.homeworkCheck)) !== stableJson(m.homeworkCheck))) throw new Error("invalid_homework_check");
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
    // Only the pictures the message still records (imageCount): a message marked hadImage whose picture is no longer
    // stored has nothing to upload, and demanding one made every full-mode save of that conversation fail.
    const expected = m.imageCount || 0;
    if (value.assets.filter((a: ConversationAsset) => a.messageId === m.id).length !== expected) throw new Error("conversation_image_missing");
  }
  // No binary, local paths or incidental fields can bypass the asset boundary.
  const encoded = stableJson(value);
  if (/data:image\//i.test(encoded)) throw new Error("inline_images_forbidden");
  if (new TextEncoder().encode(encoded).length > MAX_CONVERSATION_BYTES) throw new Error("conversation_too_large");
}
