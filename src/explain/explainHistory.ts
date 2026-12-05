import { answerSearchMetadata, type SearchMetadata } from "../search/searchMetadata.ts";
import { projectDiagramMessage, persistedDiagrams, type StoredDiagram } from "../../shared/diagramMessage.ts";
import { HISTORY_TYPES, fallbackHistoryTitle, normalizeHistoryTitle } from "../history.ts";
import { makeMessageId } from "../messageId.ts";
import type { ExplainHistorySession, ExplainMessage } from "./useExplainSession.ts";
import type { ExplainContextTarget } from "./explainContext.ts";
import type { ExplainRevisionRecord } from "./annotationModel.ts";
import { paperExplainCopy } from "../copy/paperExplain.ts";

/**
 * 讲题检查写进历史时的记录形状。
 *
 * 单独成一个纯模块，是为了让"追问也要能继续对话"这条语义可以直接测到：以前它
 * 只存第一轮检查，追问全丢；现在每轮追问后都用同一个 session.id 覆盖保存一份
 * 完整记录。schema 与迁移前逐字段一致。
 */

export type ExplainHistoryMessage = SearchMetadata & {
  webSearch?: boolean;
  id: string;
  role: string;
  displayText: string;
  diagrams?: StoredDiagram[];
  imageDataUrls?: string[];
  revision?: string;
  generationStatus?: "incomplete";
};

/**
 * 一条讲题历史的消息序列：第一条是题目加学生讲解，第二条是 AI 的检查结果，
 * 后面依次是追问往返。
 */
export function buildExplainHistoryMessages({
  question,
  explanation,
  feedback,
  images = [],
  followUps = [],
  baseMessageIds,
  revisionId,
  generationStatus,
  revisions = [],
}: {
  question: string;
  explanation: string;
  feedback: string;
  images?: Array<{ dataUrl?: string }>;
  followUps?: ExplainMessage[];
  baseMessageIds?: [string, string];
  revisionId?: string;
  generationStatus?: "incomplete";
  revisions?: readonly ExplainRevisionRecord[];
}): ExplainHistoryMessage[] {
  const userMessageId = baseMessageIds?.[0] || makeMessageId();
  const assistantMessageId = baseMessageIds?.[1] || makeMessageId();
  const studentSourceText = [explanation, ...revisions.filter(item => item.status !== "incomplete" && item.supplement).map(item => item.supplement)].join("\n\n");
  return [
    {
      id: userMessageId,
      role: "user",
      displayText: paperExplainCopy.historyUserText(question, String(explanation || "").trim(), String(revisions.find(item => item.explanationMessageId === userMessageId)?.supplement || "")),
      imageDataUrls: images.map((image) => image.dataUrl) as string[],
      ...(revisionId ? { revision: revisionId } : {}),
    },
    { id: assistantMessageId, role: "assistant", ...projectDiagramMessage(String(feedback).trim(), { student: studentSourceText }), ...(generationStatus ? { generationStatus } : {}) },
    ...revisions.filter(item => item.explanationMessageId !== userMessageId).map(item => ({
      id: item.explanationMessageId, role: "user", revision: item.id,
      displayText: item.supplement || item.text,
    })),
    ...followUps.map((message) => ({
      id: typeof message.id === "string" && message.id.trim()
        ? message.id.trim()
        : makeMessageId(),
      role: message.role,
      ...(message.role === "user" && message.webSearch === true ? { webSearch: true } : {}),
      ...(message.role === "assistant" ? answerSearchMetadata(message) : {}),
      displayText: String(message.displayText || ""),
      imageDataUrls: message.imageDataUrls || [],
      ...(message.diagrams !== undefined ? { diagrams: persistedDiagrams(message.diagrams) } : {}),
      ...(message.generationStatus === "incomplete" ? { generationStatus: "incomplete" as const } : {}),
    })),
  ];
}

/**
 * 一条讲题历史记录。explanation / feedbackRaw 只用来给"继续对话"复原页面状态，
 * History 页面展示仍然只看 messages 里那份人类可读的文本。
 */
export function buildExplainHistorySession({
  session,
  ownerId,
  subjectKey,
  defaultSubject,
  question,
  explanation,
  rawFeedback,
  feedback,
  hadImage,
  messageRecords,
  now,
  contextTarget,
  revisions,
}: {
  session: ExplainHistorySession;
  ownerId: string;
  /** 学科的默认值由调用方给，避免这里再造一个 DEFAULT_SUBJECT 事实来源。 */
  subjectKey: string;
  defaultSubject: string;
  question: string;
  explanation: string;
  rawFeedback: string;
  feedback: string;
  hadImage: boolean;
  messageRecords: Array<{ hadImage?: boolean }>;
  now: string;
  contextTarget?: ExplainContextTarget;
  revisions?: ExplainRevisionRecord[];
}) {
  return {
    id: session.id,
    ownerId,
    subject: subjectKey || defaultSubject,
    historyType: HISTORY_TYPES.explain,
    title: normalizeHistoryTitle(session.title) || fallbackHistoryTitle(question),
    problem: question,
    explanation: String(explanation || "").trim(),
    feedbackRaw: String(rawFeedback || feedback || "").trim(),
    hadImage: Boolean(
      hadImage
      || session.hadImage
      || messageRecords.some((message) => message.hadImage)
    ),
    wrongBookEntryId: null,
    ...(contextTarget ? { contextTarget } : {}),
    ...(revisions?.length ? { revisions } : {}),
    completed: Boolean(session.completed),
    createdAt: session.createdAt,
    updatedAt: now,
    messages: messageRecords,
  };
}
