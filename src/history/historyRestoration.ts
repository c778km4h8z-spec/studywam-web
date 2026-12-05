import { answerSearchMetadata, type SearchMetadata } from "../search/searchMetadata.ts";
import { persistedDiagrams, projectDiagramMessage, restoreDiagramMarkers, studentDiagramText, type StoredDiagram } from "../../shared/diagramMessage.ts";
import { normalizeDiagramForbidList } from "../../shared/practiceForbid.ts";
import { legacyMessageId } from "../messageId.ts";
import { IMAGE_ONLY_TEXT } from "../ai/modelText.ts";
import { cleanHistorySessionText } from "./historyText.ts";
import { storedExplainCheck } from "../teacherTools/explainOnMessage.ts";
import { storedTeacherChoicesFrom, type ExplainCheckEvent, type StoredTeacherChoices } from "../../shared/teacherTools.ts";
import { reviewMarkFrom, type ReviewMark } from "../../shared/reviewChat.ts";
import { storedHomeworkCheckFrom, type StoredHomeworkCheck } from "../../shared/storedHomeworkCheck.ts";

export type StoredHistoryImage = {
  blob?: Blob;
  [key: string]: unknown;
};

export type RestoredHistoryMessage = SearchMetadata & {
  id?: string;
  role: unknown;
  webSearch?: boolean;
  socraticTutor?: boolean;
  displayText: string;
  diagrams?: StoredDiagram[];
  apiContent: unknown;
  imageDataUrls: string[];
  imageObjects: unknown[];
  evaluation?: unknown;
  nodeAnnotation?: unknown;
  explainCheck?: ExplainCheckEvent;
  review?: ReviewMark;
  choices?: StoredTeacherChoices;
  homeworkCheck?: StoredHomeworkCheck;
  revision?: string;
  generationStatus?: "incomplete";
};

type HistorySession = {
  id?: unknown;
  cloudCanonical?: boolean;
  diagramForbid?: unknown;
  messages?: Array<{
    id?: unknown;
    role?: unknown;
    displayText?: unknown;
    diagrams?: unknown;
    imageIds?: unknown;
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
  }>;
};

/**
 * Rehydrate legacy History image references for the Continue action.
 * Missing or unreadable image assets intentionally degrade to text-only
 * messages so an old History record can still be opened safely.
 */
export async function restoreHistoryMessages(
  session: HistorySession,
  {
    getImage,
    readImage,
    fallbackImageIds = [],
  }: {
    getImage: (imageId: string) => Promise<StoredHistoryImage | null>;
    readImage: (blob: Blob) => Promise<{ dataUrl: string; mediaType: string; base64: string }>;
    /** Only legacy records without canonical image references may use this fallback. */
    fallbackImageIds?: string[];
  },
): Promise<RestoredHistoryMessage[]> {
  const cleanedSession = cleanHistorySessionText(session);
  const messages = Array.isArray(cleanedSession.messages) ? cleanedSession.messages : [];
  const diagramForbid = normalizeDiagramForbidList(session?.diagramForbid);
  const diagramContext = diagramForbid?.length
    ? { student: studentDiagramText(messages), forbid: diagramForbid }
    : null;
  const restored: RestoredHistoryMessage[] = [];
  for (const [index, message] of messages.entries()) {
    const messageImageIds = Array.isArray(message?.imageIds) ? message.imageIds : [];
    const imageIds = !session.cloudCanonical && messageImageIds.length === 0 && restored.length === 0 && fallbackImageIds.length > 0
      ? fallbackImageIds
      : messageImageIds;
    let imageObjects: Array<{ dataUrl: string; mediaType: string; base64: string }> = [];
    if (imageIds.length > 0) {
      try {
        const stored = await Promise.all(
          imageIds.map((id) => getImage(String(id || ""))),
        );
        const readable = stored.filter((item): item is StoredHistoryImage => Boolean(item?.blob));
        imageObjects = await Promise.all(readable.map((item) => readImage(item.blob as Blob)));
      } catch {
        imageObjects = [];
      }
    }
    const rawText = String(message?.displayText || "");
    const projected = message?.role === "assistant" && diagramContext
      ? projectDiagramMessage(restoreDiagramMarkers(rawText, message.diagrams), diagramContext)
      : null;
    const displayText = projected?.displayText ?? rawText;
    const diagrams = persistedDiagrams(projected ? projected.diagrams : message.diagrams);
    const imageDataUrls = imageObjects.map((image) => image.dataUrl);
    const imageBlocks = imageObjects.map((image) => ({
      type: "image",
      source: { type: "base64", media_type: image.mediaType, data: image.base64 },
    }));
    const apiContent =
      message?.role === "user" && imageBlocks.length > 0
        ? [...imageBlocks, { type: "text", text: displayText || IMAGE_ONLY_TEXT }]
        : displayText;
    const explainCheck = message?.role === "user" ? storedExplainCheck(message?.explainCheck) : null;
    const review = message?.role === "assistant" ? reviewMarkFrom(message?.review) : null;
    const choices = message?.role === "assistant" ? storedTeacherChoicesFrom(message?.choices) : null;
    const homeworkCheck = message?.role === "assistant" ? storedHomeworkCheckFrom(message?.homeworkCheck) : null;
    restored.push({
      id: typeof message?.id === "string" && message.id.trim()
        ? message.id.trim()
        : legacyMessageId(session?.id, index),
      role: message?.role,
      ...(message?.role === "user" && message.webSearch === true ? { webSearch: true } : {}),
      ...(message?.role === "user" && typeof message.socraticTutor === "boolean" ? { socraticTutor: message.socraticTutor } : {}),
      ...(message?.role === "assistant" ? answerSearchMetadata(message) : {}),
      displayText,
      apiContent,
      imageDataUrls,
      imageObjects,
      ...(projected || message.diagrams !== undefined ? { diagrams } : {}),
      ...(message?.evaluation && typeof message.evaluation === "object" ? { evaluation: message.evaluation } : {}),
      ...(message?.role === "user" && message?.nodeAnnotation && typeof message.nodeAnnotation === "object" ? { nodeAnnotation: message.nodeAnnotation } : {}),
      ...(explainCheck ? { explainCheck } : {}),
      ...(review ? { review } : {}),
      ...(choices ? { choices } : {}),
      ...(homeworkCheck ? { homeworkCheck } : {}),
      ...(typeof message?.revision === "string" && message.revision.trim() ? { revision: message.revision.trim() } : {}),
      ...(message?.generationStatus === "incomplete" ? { generationStatus: "incomplete" as const } : {}),
    });
  }
  return restored;
}
