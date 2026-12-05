import { formatExplainFeedbackForHistory } from "./feedback.ts";
import { normalizeExplainRevisions } from "./annotationModel.ts";
import { previousExplainNodes, type PreviousExplainNode } from "./comparison.ts";
import { aiStuckPointFromConversation, visibleStuckPoint } from "../study/stuckPoint.ts";
import type { CompressedStudyImage } from "../images/imageCompression.ts";
import { paperExplainCopy } from "../copy/paperExplain.ts";
import { cardBackReference, OMITTED_MIDDLE_MARKER, transcriptRoleLabel } from "../ai/modelText.ts";
import { storedProblemText } from "../study/questionLabel.ts";

/**
 * Contextual explain is addressed by a stable local record id.  The question
 * itself deliberately never goes in the URL: it belongs in Router state or
 * in the account-scoped local record lookup.
 */
export type ExplainContextKind = "session" | "wrong" | "card";
export type ExplainContextOrigin = "session-end" | "review" | "wrong-book";
export type ExplainContextTarget = {
  kind: ExplainContextKind;
  id: string;
};

export const EXPLAIN_ROUTE_STATE_KEY = "studywam.explain-context-v1";
export const EXPLAIN_CONTEXT_QUERY_KEY = "explainContext";
export const EXPLAIN_CONTEXT_ID_QUERY_KEY = "id";

export type ExplainLaunchState = {
  version: 1;
  reviewAttemptId?: string;
  target: ExplainContextTarget;
  /** Account scope for Router state; never serialized into the URL. */
  ownerId?: string;
  origin?: ExplainContextOrigin;
  subjectKey?: string;
  problemText?: string;
  studentExplanation?: string;
  historyReference?: string;
  stuckPoint?: string;
  historySessionId?: string;
  imageIds?: string[];
  images?: CompressedStudyImage[];
};

export type ExplainContextSource = "local-complete" | "local-record" | "cloud-summary" | "missing";

export type PreparedExplainContext = {
  reviewAttemptId?: string;
  target: ExplainContextTarget;
  origin: ExplainContextOrigin;
  subjectKey: string;
  problemText: string;
  studentExplanation: string;
  historyReference: string;
  stuckPoint: string;
  historySessionId: string;
  imageIds: string[];
  images: CompressedStudyImage[];
  source: ExplainContextSource;
  notice: string;
  imageNotice: string;
  bookEntryId?: string;
  bookName?: string;
  historyMessages?: unknown[];
  historyCreatedAt?: string;
  historyMode?: string;
  previousNodes?: PreviousExplainNode[];
};

type RecordLike = Record<string, unknown>;

function record(value: unknown): RecordLike {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as RecordLike
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * App normally passes already account-scoped collections.  If a caller hands
 * the resolver a mixed collection, an explicit ownerId is still enforced;
 * legacy local rows without that field remain usable because their account
 * scope comes from the storage adapter rather than the row itself.
 */
function belongsToOwner(value: unknown, ownerId: string): boolean {
  if (!ownerId) return true;
  const rowOwnerId = text(record(value).ownerId);
  return !rowOwnerId || rowOwnerId === ownerId;
}

function imageIdsFor(value: unknown): string[] {
  const item = record(value);
  const values = Array.isArray(item.imageIds)
    ? item.imageIds
    : text(item.imageId)
      ? [item.imageId]
      : [];
  return [...new Set(values.map(text).filter(Boolean))];
}

function validKind(value: unknown): value is ExplainContextKind {
  return value === "session" || value === "wrong" || value === "card";
}

function validOrigin(value: unknown): value is ExplainContextOrigin {
  return value === "session-end" || value === "review" || value === "wrong-book";
}

export function normalizeExplainTarget(value: unknown): ExplainContextTarget | null {
  const candidate = record(value);
  const kind = candidate.kind;
  const id = text(candidate.id);
  if (!validKind(kind) || !id) return null;
  return { kind, id };
}

export function explainTargetKey(target: ExplainContextTarget | null | undefined): string {
  const normalized = normalizeExplainTarget(target);
  return normalized ? `${normalized.kind}:${normalized.id}` : "";
}

/** Query contains only the kind and opaque stable id; never pass question text here. */
export function queryForExplainTarget(target: ExplainContextTarget): string {
  const normalized = normalizeExplainTarget(target);
  if (!normalized) return "";
  const params = new URLSearchParams();
  params.set(EXPLAIN_CONTEXT_QUERY_KEY, normalized.kind);
  params.set(EXPLAIN_CONTEXT_ID_QUERY_KEY, normalized.id);
  return `?${params.toString()}`;
}

export function parseExplainTarget(search: string): ExplainContextTarget | null {
  try {
    const params = new URLSearchParams(String(search || ""));
    const kind = params.get(EXPLAIN_CONTEXT_QUERY_KEY);
    const id = params.get(EXPLAIN_CONTEXT_ID_QUERY_KEY);
    return normalizeExplainTarget({ kind, id });
  } catch {
    return null;
  }
}

function normalizedImages(value: unknown): CompressedStudyImage[] {
  if (!Array.isArray(value)) return [];
  return value.filter((image): image is CompressedStudyImage => {
    const candidate = record(image);
    return Boolean(text(candidate.dataUrl).startsWith("data:image/")
      && text(candidate.base64)
      && text(candidate.mediaType).startsWith("image/")
      && candidate.blob);
  });
}

export function normalizeExplainLaunchState(value: unknown): ExplainLaunchState | null {
  const candidate = record(value);
  const target = normalizeExplainTarget(candidate.target);
  if (!target || candidate.version !== 1) return null;
  const imageIds = Array.isArray(candidate.imageIds)
    ? [...new Set(candidate.imageIds.map(text).filter(Boolean))]
    : [];
  return {
    version: 1,
    target,
    ...(text(candidate.ownerId) ? { ownerId: text(candidate.ownerId) } : {}),
    ...(validOrigin(candidate.origin) ? { origin: candidate.origin } : {}),
    ...(text(candidate.subjectKey) ? { subjectKey: text(candidate.subjectKey) } : {}),
    ...(text(candidate.problemText) ? { problemText: text(candidate.problemText) } : {}),
    ...(text(candidate.reviewAttemptId) ? { reviewAttemptId: text(candidate.reviewAttemptId) } : {}),
    ...(typeof candidate.studentExplanation === "string" ? { studentExplanation: candidate.studentExplanation } : {}),
    ...(text(candidate.historyReference) ? { historyReference: text(candidate.historyReference) } : {}),
    ...(text(candidate.stuckPoint) ? { stuckPoint: text(candidate.stuckPoint) } : {}),
    ...(text(candidate.historySessionId) ? { historySessionId: text(candidate.historySessionId) } : {}),
    ...(imageIds.length ? { imageIds } : {}),
    ...(normalizedImages(candidate.images).length ? { images: normalizedImages(candidate.images) } : {}),
  };
}

export function createExplainLaunchState(
  target: ExplainContextTarget,
  fields: Omit<ExplainLaunchState, "version" | "target"> = {},
): ExplainLaunchState {
  const normalized = normalizeExplainTarget(target);
  if (!normalized) throw new Error("explain context is missing a valid record identity");
  return { version: 1, target: normalized, ...fields };
}

/**
 * Clip only the text sent as historical reference.  Keep both ends so a long
 * transcript does not silently lose its conclusion, and return the omitted
 * count so the caller can be truthful in the prompt/UI.
 */
export function clipExplainText(value: unknown, maxCharacters: number): {
  text: string;
  omittedCharacters: number;
} {
  const source = String(value || "").trim();
  const limit = Math.max(32, Math.floor(Number(maxCharacters) || 0));
  if (source.length <= limit) return { text: source, omittedCharacters: 0 };
  const marker = OMITTED_MIDDLE_MARKER;
  const available = Math.max(2, limit - marker.length);
  const headLength = Math.ceil(available * 0.68);
  const tailLength = Math.max(1, available - headLength);
  const omittedCharacters = source.length - headLength - tailLength;
  return {
    text: `${source.slice(0, headLength)}${marker}${source.slice(-tailLength)}`,
    omittedCharacters,
  };
}

function messageText(value: unknown): string {
  const message = record(value);
  const candidate = message.displayText ?? message.text ?? message.content;
  if (typeof candidate === "string") return candidate.trim();
  if (Array.isArray(candidate)) {
    return candidate.map((part) => messageText(part)).filter(Boolean).join("\n");
  }
  return "";
}

/** A text-only reference; image bytes are resolved separately through local storage. */
export function transcriptReference(session: unknown): string {
  const messages = Array.isArray(record(session).messages) ? record(session).messages as unknown[] : [];
  return messages.map((message) => {
    const role = transcriptRoleLabel(record(message).role === "assistant" ? "assistant" : "user");
    const body = messageText(message);
    return body ? `${role}：${body}` : "";
  }).filter(Boolean).join("\n\n");
}

/** Student-authored answers from a solve transcript, excluding the opener. */
export function studentExplanationFromMessages(messages: unknown): string {
  const source = Array.isArray(messages) ? messages : [];
  // Solve transcripts start with the submitted problem, which is a user
  // message but not the student's explanation. Drop only that explicit opener;
  // later user messages are the actual guided answers.
  const answers = source[0] && record(source[0]).role === "user" ? source.slice(1) : source;
  return answers
    .filter((message) => record(message).role === "user")
    .map(messageText)
    .filter(Boolean)
    .join("\n\n");
}

export function stuckPointTextFromMessages(messages: unknown): string {
  return aiStuckPointFromConversation(messages)?.text || "";
}

function sourceForHistory(session: RecordLike | null): ExplainContextSource {
  if (!session) return "missing";
  if (session.summaryOnly === true) return "cloud-summary";
  if (Array.isArray(session.messages) && session.messages.length > 0) return "local-complete";
  return "local-record";
}

function noticeForSource(source: ExplainContextSource, kind: ExplainContextKind): string {
  if (source === "cloud-summary") return paperExplainCopy.noticeCloudSummary;
  if (source === "missing") return paperExplainCopy.noticeMissing;
  if (kind === "card" && source === "local-record") return paperExplainCopy.noticeCard;
  if (source === "local-record") return paperExplainCopy.noticeNoTranscript;
  return "";
}

function subjectKeyForCard(card: RecordLike, labels: Readonly<Record<string, string>>, keys: Readonly<Record<string, string>>): string {
  const raw = text(card.subject);
  return keys[raw] || Object.entries(labels).find(([, label]) => label === raw)?.[0] || "math";
}

function safeStuckPoint(value: unknown): string {
  return visibleStuckPoint(value)?.text || "";
}

async function readLocalImages(
  imageIds: string[],
  supplied: CompressedStudyImage[],
  loadImage?: (imageId: string) => Promise<{ blob?: Blob } | null>,
  readImage?: (blob: Blob) => Promise<CompressedStudyImage>,
): Promise<{ images: CompressedStudyImage[]; notice: string }> {
  if (supplied.length > 0) return { images: supplied, notice: "" };
  if (imageIds.length === 0 || !loadImage || !readImage) return { images: [], notice: "" };
  const loaded: CompressedStudyImage[] = [];
  let missing = false;
  for (const imageId of imageIds) {
    try {
      const stored = await loadImage(imageId);
      if (!stored?.blob) {
        missing = true;
        continue;
      }
      loaded.push(await readImage(stored.blob));
    } catch {
      missing = true;
    }
  }
  return {
    images: loaded,
    notice: missing
      ? paperExplainCopy.noticeImagesMissing
      : "",
  };
}

export type ResolveExplainContextOptions = {
  target: ExplainContextTarget;
  launchState?: ExplainLaunchState | null;
  /** When supplied by App, state-only content must belong to this account. */
  currentOwnerId?: string;
  wrongEntries?: readonly unknown[];
  notebooks?: readonly unknown[];
  flashcards?: readonly unknown[];
  historySessions?: readonly unknown[];
  subjectLabels?: Readonly<Record<string, string>>;
  subjectKeysByLabel?: Readonly<Record<string, string>>;
  loadImage?: (imageId: string) => Promise<{ blob?: Blob } | null>;
  readImage?: (blob: Blob) => Promise<CompressedStudyImage>;
};

/**
 * Resolve the route's opaque target into local data. This is intentionally
 * feature-local and async: a deep link can look up IndexedDB without putting
 * storage ownership or image bytes into the URL/router policy.
 */
export async function resolveExplainContext({
  target,
  launchState = null,
  currentOwnerId = "",
  wrongEntries = [],
  notebooks = [],
  flashcards = [],
  historySessions = [],
  subjectLabels = {},
  subjectKeysByLabel = {},
  loadImage,
  readImage,
}: ResolveExplainContextOptions): Promise<PreparedExplainContext> {
  const normalizedTarget = normalizeExplainTarget(target) || target;
  const stateMatchesOwner = !String(currentOwnerId || "").trim()
    || text(launchState?.ownerId) === String(currentOwnerId).trim();
  const state = launchState
    && stateMatchesOwner
    && explainTargetKey(launchState.target) === explainTargetKey(normalizedTarget)
    ? launchState
    : null;
  const normalizedOwnerId = text(currentOwnerId);
  const sessions = historySessions
    .filter((session) => belongsToOwner(session, normalizedOwnerId))
    .map(record);
  const ownedWrongEntries = wrongEntries.filter((entry) => belongsToOwner(entry, normalizedOwnerId));
  const ownedFlashcards = flashcards.filter((card) => belongsToOwner(card, normalizedOwnerId));
  const origin = state?.origin;
  let subjectKey = text(state?.subjectKey) || "math";
  let problemText = storedProblemText(state?.problemText);
  let studentExplanation = typeof state?.studentExplanation === "string" ? state.studentExplanation : "";
  let historyReference = text(state?.historyReference);
  let stuckPoint = text(state?.stuckPoint);
  let historySessionId = text(state?.historySessionId);
  let imageIds = state?.imageIds || [];
  let source: ExplainContextSource = "missing";
  let resolvedOrigin: ExplainContextOrigin = origin && validOrigin(origin) ? origin : "wrong-book";

  if (normalizedTarget.kind === "session") {
    resolvedOrigin = state?.origin || "session-end";
    const session = sessions.find((candidate) => text(candidate.id) === normalizedTarget.id) || null;
    subjectKey = text(session?.subject) || subjectKey;
    problemText = storedProblemText(session?.problem) || problemText;
    studentExplanation = text(session?.explanation)
      || studentExplanationFromMessages(session?.messages)
      || studentExplanation;
    historySessionId = session ? normalizedTarget.id : historySessionId || normalizedTarget.id;
    historyReference = transcriptReference(session) || historyReference;
    if (!stuckPoint) {
      stuckPoint = safeStuckPoint(session?.stuckPoint)
        || aiStuckPointFromConversation(session?.messages)?.text
        || safeStuckPoint(state?.stuckPoint)
        || "";
    }
    const firstMessage = Array.isArray(session?.messages) ? session.messages[0] : null;
    imageIds = imageIdsFor(firstMessage).length
      ? imageIdsFor(firstMessage)
      : imageIdsFor(session).length
        ? imageIdsFor(session)
        : imageIds;
    source = sourceForHistory(session);
    if (!session && (problemText || historyReference || state?.images?.length)) source = "local-complete";
  } else if (normalizedTarget.kind === "wrong") {
    resolvedOrigin = state?.origin || "wrong-book";
    const entry = ownedWrongEntries.map(record).find((candidate) => text(candidate.id) === normalizedTarget.id) || null;
    const linkedSession = entry
      ? sessions.find((candidate) => (
          text(candidate.id) === text(entry.historySessionId || entry.explainHistorySessionId)
          || text(candidate.wrongBookEntryId) === normalizedTarget.id
        )) || null
      : null;
    subjectKey = text(entry?.subject) || text(linkedSession?.subject) || subjectKey;
    problemText = storedProblemText(entry?.problem) || storedProblemText(linkedSession?.problem) || problemText;
    studentExplanation = text(entry?.explanation)
      || text(linkedSession?.explanation)
      || studentExplanationFromMessages(linkedSession?.messages)
      || studentExplanation;
    stuckPoint = safeStuckPoint(entry?.stuckPoint)
      || safeStuckPoint(linkedSession?.stuckPoint)
      || aiStuckPointFromConversation(linkedSession?.messages)?.text
      || stuckPoint;
    historySessionId = text(entry?.historySessionId || entry?.explainHistorySessionId) || text(linkedSession?.id) || historySessionId;
    historyReference = transcriptReference(linkedSession) || historyReference;
    const entryImageIds = imageIdsFor(entry);
    const sessionImageIds = imageIdsFor(Array.isArray(linkedSession?.messages) ? linkedSession.messages[0] : null);
    imageIds = entryImageIds.length ? entryImageIds : sessionImageIds.length ? sessionImageIds : imageIds;
    source = entry ? (linkedSession ? sourceForHistory(linkedSession) : "local-record") : "missing";
  } else {
    resolvedOrigin = state?.origin || "review";
    const card = ownedFlashcards.map(record).find((candidate) => text(candidate.id) === normalizedTarget.id) || null;
    subjectKey = card ? subjectKeyForCard(card, subjectLabels, subjectKeysByLabel) : subjectKey;
    problemText = text(card?.front) || problemText;
    studentExplanation = text(card?.explanation) || studentExplanation;
    const cardBack = text(card?.back);
    historyReference = cardBack
      ? cardBackReference(cardBack)
      : historyReference;
    source = card ? "local-record" : "missing";
  }

  if (state?.reviewAttemptId && state.origin === "review") {
    problemText = state.problemText ?? problemText;
    studentExplanation = state.studentExplanation ?? "";
    historyReference = state.historyReference ?? historyReference;
  }
  const history = sessions.find(item => text(item.id) === historySessionId);
  const bookEntry = ownedWrongEntries.map(record).find(item =>
    normalizedTarget.kind === "wrong" ? text(item.id) === normalizedTarget.id
      : Boolean(historySessionId && (text(item.historySessionId) === historySessionId || text(history?.wrongBookEntryId) === text(item.id))));
  const book = bookEntry ? notebooks.filter(item => belongsToOwner(item, normalizedOwnerId)).map(record).find(item => text(item.id) === text(bookEntry.notebookId)) : null;
  const historyMessages = Array.isArray(history?.messages) ? [...history.messages] : [];
  if (!historyMessages.length && bookEntry?.explainProcess) {
    const process = record(bookEntry.explainProcess);
    const revisions = normalizeExplainRevisions(process.revisions);
    if (revisions.length) for (const revision of revisions) {
      historyMessages.push({ role: "user", id: revision.explanationMessageId, displayText: revision.supplement || revision.text });
      historyMessages.push({ role: "assistant", displayText: formatExplainFeedbackForHistory(revision.feedback) });
    } else if (text(process.original)) {
      historyMessages.push({ role: "user", displayText: text(process.original) });
      if (text(process.feedback)) historyMessages.push({ role: "assistant", displayText: formatExplainFeedbackForHistory(process.feedback) });
    }
  }
  const imageResult = await readLocalImages(
    imageIds,
    state?.images || [],
    loadImage,
    readImage,
  );
  const notices = [noticeForSource(source, normalizedTarget.kind), imageResult.notice].filter(Boolean);
  return {
    ...(state?.reviewAttemptId ? { reviewAttemptId: state.reviewAttemptId } : {}),
    target: normalizedTarget,
    origin: resolvedOrigin,
    subjectKey,
    problemText,
    studentExplanation,
    historyReference,
    stuckPoint,
    historySessionId,
    imageIds,
    images: imageResult.images,
    source,
    notice: notices.join(" "),
    imageNotice: imageResult.notice,
    ...(bookEntry ? { bookEntryId: text(bookEntry.id), bookName: text(book?.name) || text(book?.title), historyMessages, historyCreatedAt: text(history?.createdAt), historyMode: text(history?.historyType) || (bookEntry.explainProcess ? "explain" : "solve"), previousNodes: previousExplainNodes(historyMessages) } : {}),
  };
}

export type ExplainPromptContext = Pick<PreparedExplainContext, "historyReference" | "stuckPoint" | "source">;

/*
 * buildExplainPrompt（单次请求的 prompt 组装）和"要不要分段检查"的规划逻辑
 * 已经搬到 ./contextPlanner.ts（P1：Context Planner）。旧版本在这里用固定的
 * EXPLAIN_STUDENT_CHAR_BUDGET / EXPLAIN_CONTEXT_CHAR_BUDGET 对学生原文和历史
 * 参考做静默截断；新版本不再对学生原文做任何截断，只在真正放不下时才对历史
 * 参考做"如实告知省略字数"的动态裁剪，放不下学生原文时改为自动分段而不是
 * 截断。resolveExplainContext 之类的读取逻辑留在本文件，prompt 组装和分段
 * 规划见 contextPlanner.ts。
 */
