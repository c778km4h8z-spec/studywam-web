import { answerSearchMetadata, type SearchMetadata } from "../search/searchMetadata.ts";
import { projectDiagramMessage, persistedDiagrams, restoreDiagramMarkers, studentDiagramText, type StoredDiagram } from "../../shared/diagramMessage.ts";
import { cleanAssistantHistoryText } from "./historyText.ts";
import { storedExplainCheck } from "../teacherTools/explainOnMessage.ts";
import { storedTeacherChoicesFrom, type ExplainCheckEvent, type StoredTeacherChoices } from "../../shared/teacherTools.ts";
import { reviewMarkFrom, type ReviewMark } from "../../shared/reviewChat.ts";
import { storedHomeworkCheckFrom, type StoredHomeworkCheck } from "../../shared/storedHomeworkCheck.ts";
export type HistoryMessageInput = {
  id?: unknown;
  role?: unknown;
  displayText?: unknown;
  diagrams?: unknown;
  imageDataUrls?: unknown;
  imageIds?: unknown;
  imageCount?: unknown;
  hadImage?: unknown;
  evaluation?: unknown;
  nodeAnnotation?: unknown;
  explainCheck?: unknown;
  review?: unknown;
  choices?: unknown;
  homeworkCheck?: unknown;
  revision?: unknown;
  generationStatus?: unknown;
  webSearch?: unknown;
  socraticTutor?: unknown;
  searchSources?: unknown;
  searchStatus?: unknown;
};

export type HistoryMessageRecord = SearchMetadata & {
  id?: string;
  webSearch?: boolean;
  /** Local-only per-message choice; cloud conversation projection excludes this field. */
  socraticTutor?: boolean;
  role: "user" | "assistant";
  displayText: string;
  diagrams?: StoredDiagram[];
  hadImage: boolean;
  imageCount?: number;
  imageIds?: string[];
  evaluation?: unknown;
  nodeAnnotation?: unknown;
  /** The teacher's explanation check on this learner message (F18 U6): exactly the `explainCheck` event. */
  explainCheck?: ExplainCheckEvent;
  /** A message the page put into the conversation during a review (F19 R2): what it is and, for an item, the learner's rating. */
  review?: ReviewMark;
  /** The teacher's tappable options on this reply and the one the learner chose (F19 R3). */
  choices?: StoredTeacherChoices;
  /** The teacher's homework check on this reply (F20 H5): a pending job, the whole list with the questions already gone through, or failed. Never a half list. */
  homeworkCheck?: StoredHomeworkCheck;
  revision?: string;
  generationStatus?: "incomplete";
};

function normalizedImageIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .map((id) => String(id || "").trim())
    .filter(Boolean))];
}

function positiveImageCount(value: unknown): number {
  const count = Number(value);
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

function imageDataUrlCount(message: HistoryMessageInput): number {
  return Array.isArray(message?.imageDataUrls) ? message.imageDataUrls.length : 0;
}

/**
 * Convert an in-memory conversation into the durable History shape.
 *
 * Current conversations keep imageDataUrls only in React state while the
 * request is active. They become metadata here; only imageIds already present
 * in an older History record are carried forward for legacy compatibility.
 */
export function buildHistoryMessageRecords(
  messages: HistoryMessageInput[] = [],
  { persistedMessageImageIds = {}, diagramForbid }: {
    persistedMessageImageIds?: Record<string, unknown>;
    diagramForbid?: string[];
  } = {},
): HistoryMessageRecord[] {
  if (!Array.isArray(messages)) return [];
  const diagramContext = { student: studentDiagramText(messages), forbid: diagramForbid };

  return messages.map((message, index) => {
    message = cleanAssistantHistoryText(message, diagramContext);
    const persistedIds = normalizedImageIds(persistedMessageImageIds?.[index]);
    const legacyIds = persistedIds.length > 0
      ? persistedIds
      : normalizedImageIds(message?.imageIds);
    const imageCount = Math.max(
      positiveImageCount(message?.imageCount),
      imageDataUrlCount(message),
      legacyIds.length,
    );
    const record: HistoryMessageRecord = {
      role: message?.role === "assistant" ? "assistant" : "user",
      displayText: String(message?.displayText || ""),
      hadImage: message?.hadImage === true || imageCount > 0,
    };
    if (record.role === "user" && message.webSearch === true) record.webSearch = true;
    if (record.role === "user" && typeof message.socraticTutor === "boolean") record.socraticTutor = message.socraticTutor;
    if (record.role === "assistant") {
      Object.assign(record, answerSearchMetadata(message));
      const source = diagramForbid?.length
        ? restoreDiagramMarkers(record.displayText, message.diagrams)
        : record.displayText;
      const projected = projectDiagramMessage(source, diagramContext);
      record.displayText = projected.displayText;
      const diagrams = persistedDiagrams(diagramForbid?.length ? projected.diagrams : message.diagrams ?? projected.diagrams);
      if (diagrams.length) record.diagrams = diagrams;
    }
    const messageId = typeof message?.id === "string" ? message.id.trim() : "";
    if (messageId) record.id = messageId;
    if (imageCount > 0) record.imageCount = imageCount;
    if (legacyIds.length > 0) record.imageIds = legacyIds;
    if (message?.evaluation && typeof message.evaluation === "object") record.evaluation = message.evaluation;
    if (record.role === "user" && message?.nodeAnnotation && typeof message.nodeAnnotation === "object") record.nodeAnnotation = message.nodeAnnotation;
    const explainCheck = record.role === "user" ? storedExplainCheck(message?.explainCheck) : null;
    if (explainCheck) record.explainCheck = explainCheck;
    const review = record.role === "assistant" && !record.evaluation ? reviewMarkFrom(message?.review) : null;
    if (review) record.review = review;
    const choices = record.role === "assistant" ? storedTeacherChoicesFrom(message?.choices) : null;
    if (choices) record.choices = choices;
    const homeworkCheck = record.role === "assistant" ? storedHomeworkCheckFrom(message?.homeworkCheck) : null;
    if (homeworkCheck) record.homeworkCheck = homeworkCheck;
    if (typeof message?.revision === "string" && message.revision.trim()) record.revision = message.revision.trim();
    if (message?.generationStatus === "incomplete") record.generationStatus = "incomplete";
    return record;
  });
}
