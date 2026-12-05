import { hasUnreadyDraftImages } from "../images/studyImagePreupload.ts";
import { useImageDraftPreparation, isUnpreparedImage } from "../images/useImageDraftPreparation.ts";
import { studyImageUploadCopy } from "../copy/studyImageUpload.ts";
import { currentSearchChoice, searchForTurn } from "../search/searchPreference.ts";
import { answerSearchMetadata, mergeSearchUpdate, withSearchMetadata, type SearchMetadata, type SearchMessageMetadata, type SearchUpdate } from "../search/searchMetadata.ts";
import { persistedDiagrams, studentDiagramText } from "../../shared/diagramMessage.ts";
import type { TeachingReplySnapshot } from "../../shared/teachingReply.ts";
import { formatQuotedReply, quotedReplyRequest, quotedReplySourceMatches, type QuotedReplyReference } from "../../shared/quotedReply.ts";
import { getLocale } from "../i18n/locale.ts";
import type { ExplainReviewDraft } from "../review/reviewDrafts.ts";
import { reviewCopy } from "../copy/review.ts";
import { paperExplainCopy } from "../copy/paperExplain.ts";
import { comparisonInstruction } from "./comparison.ts";
import { applySupplementFeedback, buildSupplementPrompt } from "./supplement.ts";
import { projectExplainStream } from "./streamingFeedback.ts";
import { recordAnswerMemory } from "../memory/recordAnswerMemory.ts";
import type { TeacherStreamEvent } from "../teacherTools/teacherTurn.ts";
import { handleTeacherStreamEvent } from "../teacherTools/teacherTurnStore.ts";
import { currentThinkingChoice, thinkingForTurn } from "../ai/thinkingPreference.ts";
import { explainStreamCopy } from "../copy/explainStream.ts";
import { observeAnswerVisibility } from "../ai/answerVisibility.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { aiErrorMessage, askClaude, isRetryableAiError, stopStudyReply, retryStudyReplyCancellations } from "../ai/studyApi.ts";
import { finishReplyRecovery, finishSessionReplyRecoveries, forgetSessionReplyRecoveries, listReplyRecoveries, stopSessionReplyRecoveries, recoveryMatchesHistory, stopReplyRecovery, findStoppedReplyRecovery, stopUnadmittedReplyRecovery, type ReplyRecoveryRecord } from "../ai/replyRecoveryStorage.ts";
import { readAllHistorySessionsRaw } from "../localStudyStorage.ts";
import { replyRecoveryCopy } from "../copy/replyRecovery.ts";
import { replyStopMessage, type ReplyStopOutcome } from "../ai/replyStop.ts";
import { beginStudyTiming, timeStudySave, timeLocalMessageSave } from "../ai/studyTiming.ts";
import { incompleteReply, requireReplySave } from "../ai/replyLifecycle.ts";
import { checkpointReplyOnHide, ReplyDeparture } from "../ai/replyDeparture.ts";
import {
  type CompressedStudyImage,
} from "../images/imageCompression.ts";
import { phaseForStudyProgress } from "../ui/statusPhrases.ts";
import { HISTORY_TITLE_INSTRUCTION, fallbackHistoryTitle, parseGeneratedHistoryTitle } from "../history.ts";
import { makeMessageId } from "../messageId.ts";
import { formatExplainFeedbackForHistory, isInvalidExplainFeedbackFormat, parseExplainFeedback, requireCompletedExplainFeedback } from "./feedback.ts";
import {
  explainFeedbackInstructionFor,
  EXPLAIN_AGGREGATE_FEEDBACK_INSTRUCTION,
  EXPLAIN_CHUNK_FEEDBACK_INSTRUCTION,
} from "./prompts.ts";
import {
  annotationNoticeFor,
  normalizeExplainRevisions,
  validateAnnotationCandidates,
  type ExplainAnnotation,
  type ExplainRevisionRecord,
} from "./annotationModel.ts";
import {
  explainTargetKey,
  type ExplainContextTarget,
  type PreparedExplainContext,
} from "./explainContext.ts";
import {
  buildAggregationPrompt,
  buildChunkPrompt,
  buildExplainPrompt,
  buildFollowUpContextMessages,
  CHUNK_TAIL_PREVIEW_CHARS,
  CONTEXT_OVERFLOW_MAX_LOCAL_SPLITS,
  CONTEXT_OVERFLOW_MAX_REPLANS,
  CONTEXT_OVERFLOW_SHRINK_FACTOR,
  dedupeAnnotationCandidates,
  dedupeTextPoints,
  parseChunkFeedbackJson,
  planExplainCheck,
  remapChunkAnnotations,
  resplitChunkSegment,
} from "./contextPlanner.ts";
import { solveSessionCopy } from "../copy/solveSession.ts";
import { verifiedAnnotationCandidates } from "../ai/modelText.ts";
import { readTeacherProfile } from "../teammates/teacherProfile.ts";

/**
 * 讲题检查的一次会话。
 *
 * Phase 6 把这份 runtime 从 App.jsx 整体搬到 explain feature 下面：题目、讲解、
 * 反馈、追问、图片、请求生命周期、会话身份都归它管。请求体、模型、prompt、
 * 扣量/退量、错误分类全部原样保留——本阶段只换归属。
 *
 * 它仍然由 App 调用，也就是说生命周期跟迁移前一样：ExplainRoute 卸载不会带走
 * 会话，发起检查后去别的页面再回来，反馈和在途请求都还在。
 *
 * 历史写入不在这里：会话身份（sessionRef）归本模块，真正落盘的那一步通过
 * persistExplainHistory 注入，保持 History 那一侧的单一写入方。
 */

export type ExplainMessage = SearchMessageMetadata & {
  webSearch?: boolean;
  id?: string;
  /** 这一轮追问发送时固定的深度思考选择。 */
  thinking?: boolean;
  role: string;
  apiContent?: unknown;
  displayText?: string;
  diagrams?: import("../../shared/diagramMessage.ts").StoredDiagram[];
  hasInlineDiagram?: true;
  imageDataUrls?: string[];
  revision?: string;
  generationStatus?: "incomplete";
};

export type ExplainHistorySession = {
  id: string;
  createdAt: string;
  problem: string;
  title: string;
  completed?: boolean;
  hadImage?: boolean;
  persistedMessageImageIds?: unknown;
  /** Runtime-only ids for the two base messages reconstructed during history saves. */
  baseMessageIds?: [string, string];
  /** Local-only association back to the source item that opened this check. */
  contextTarget?: ExplainContextTarget;
  /** Local-only immutable explanation versions and their validated annotations. */
  revisions?: ExplainRevisionRecord[];
};

type PersistPayload = {
  isCurrent?: () => boolean;
  session: ExplainHistorySession;
  question: string;
  subjectKey: string;
  explanation: string;
  feedback: string;
  rawFeedback: string;
  hadImage: boolean;
  images: CompressedStudyImage[];
  followUps: ExplainMessage[];
  contextKey?: string;
  revisionId?: string;
  revisions?: ExplainRevisionRecord[];
  generationStatus?: "incomplete";
  /** 只等「会话已可恢复地写下」；云同步排队、刷新本地数据改到请求发出后在后台做。 */
  deferMaintenance?: boolean;
};

type PendingExplainBaseMessageIds = {
  user: string;
  assistant?: string;
};

export interface ExplainSessionDeps {
  historyOwnerId: string;
  accessToken: string;
  refreshSession: any;
  clearSession: any;
  authSessionMessage: string;
  /** 当前学科；讲题检查按它选 prompt 并写进历史。 */
  subject: string;
  applyUsageResult: (usage: unknown) => void;
  onQuotaExhausted?: (reason: string) => void;
  /** 没有历史功能时一条都不写，也不建立会话身份。 */
  canPersistHistory: () => boolean;
  persistExplainHistory: (payload: PersistPayload) => Promise<void | boolean>;
  /** Prevent an old context/account completion from writing after navigation. */
  isCurrentContext?: (contextKey: string) => boolean;
  makeSessionId: () => string;
  /** 免费/管理员以外的账号停止生成前要先确认一次。 */
  confirmStop: (run: () => void) => void;
  maxImagesThisTurn: number;
}

export default function useExplainSession(deps: ExplainSessionDeps) {
  const [problem, setProblem] = useState("");
  const [text, setText] = useState("");
  const [supplement, setSupplement] = useState("");
  const [supplementing, setSupplementing] = useState(false);
  const [savedBookEntryId, setSavedBookEntryId] = useState("");
  const [feedback, setFeedback] = useState("");
  const [checkPreview, setCheckPreview] = useState<{ text: string; incomplete: boolean } | null>(null);
  const checkRetryRef = useRef<{
    generation: number; problem: string; text: string; subject: string; images: CompressedStudyImage[];
    userId: string; assistantId: string; isRevision: boolean; supplement?: string;
    /** 首轮检查发送时固定的深度思考选择；重试沿用。 */
    thinking?: boolean;
    calls: Map<string, { text: string; usage: Record<string, unknown> | null; batchCheck: unknown }>;
    recoveryJobIds?: Set<string>;
    saveOnly?: () => Promise<unknown>;
    saveOnlyCompletes?: boolean;
    protocolRejected?: boolean;
    /** Completed invalid results need a new provider identity, unlike stops. */
    formatRejected?: boolean;
    stopped?: boolean;
    stopReceipt?: Promise<void>;
    admissionSaved?: Promise<unknown>;
  } | null>(null);
  const [messages, setMessages] = useState<ExplainMessage[]>([]);
  const [sessionCompleted, setSessionCompleted] = useState(false);
  const [followUpInput, setFollowUpInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [thinkingPhase, setThinkingPhase] = useState("preparing");
  /** 分段检查（Context Planner 的 chunked 分支）的进度；direct 分支始终为 null。 */
  const [chunkProgress, setChunkProgress] = useState<{ index: number; total: number } | null>(null);
  const [error, setError] = useState("");
  const [images, setImages] = useState<CompressedStudyImage[]>([]);
  const [imgError, setImgError] = useState("");
  const [retryable, setRetryable] = useState(false);
  const [errorRefunded, setErrorRefunded] = useState(false);
  const [context, setContext] = useState<PreparedExplainContext | null>(null);
  const [annotations, setAnnotations] = useState<ExplainAnnotation[]>([]);
  const [annotationNotice, setAnnotationNotice] = useState("");
  const [revisionId, setRevisionId] = useState("");
  const [revisionHistory, setRevisionHistory] = useState<ExplainRevisionRecord[]>([]);
  const contextRef = useRef<PreparedExplainContext | null>(null);
  contextRef.current = context;
  const requestControllerRef = useRef<AbortController | null>(null);
  const requestKindRef = useRef<"check" | "follow-up" | null>(null);
  const activeRecoveryRef = useRef<{ ownerId: string; generationKey: string; sessionId: string; studentMessageId: string; replyMessageId: string; stopOutcome?: ReplyStopOutcome; completed?: true } | null>(null);
  const resetActiveRecovery = () => { activeRecoveryRef.current = null; };
  const resumeRetryLookupRef = useRef<object | null>(null);
  const recoveryRef = useRef<() => Promise<void>>(async () => {});
  const recoveringRef = useRef(false);
  const mountedRef = useRef(true);
  const hydrationRef = useRef<ReplyRecoveryRecord | null>(null);
  const [recoveryVersion, setRecoveryVersion] = useState(0);
  const partialRepliesRef = useRef(new Map<string, TeachingReplySnapshot>());
  const contextGenerationRef = useRef(0);
  const ownerRef = useRef(deps.historyOwnerId);
  ownerRef.current = deps.historyOwnerId;
  const sessionOwnerRef = useRef(deps.historyOwnerId);
  const releaseDepartureRef = useRef<(() => void) | null>(null);
  const departure = useMemo(() => new ReplyDeparture(), [deps.historyOwnerId]);
  useEffect(() => checkpointReplyOnHide(departure), [departure]);
  useEffect(() => {
    const recover = () => { queueMicrotask(() => { void recoveryRef.current(); }); };
    const visible = () => { if (document.visibilityState === "visible") recover(); };
    recover(); window.addEventListener("online", recover); window.addEventListener("pageshow", recover); document.addEventListener("visibilitychange", visible);
    return () => { window.removeEventListener("online", recover); window.removeEventListener("pageshow", recover); document.removeEventListener("visibilitychange", visible); };
  }, [deps.historyOwnerId]);
  useEffect(() => { mountedRef.current = true; return () => {
    mountedRef.current = false;
    contextGenerationRef.current += 1;
    requestControllerRef.current?.abort();
    requestControllerRef.current = null;
    partialRepliesRef.current.clear();
    releaseDepartureRef.current?.();
    releaseDepartureRef.current = null;
  }; }, []);
  const prepareImages = useImageDraftPreparation(deps.historyOwnerId, images, String(contextGenerationRef.current));
  const contextKeyRef = useRef("");
  // 讲题检查需要一个"当前会话"的稳定引用，好让追问跟着累加进同一条历史记录，
  // 而不是每次检查都开一条新的、追问也存不进去。
  const sessionRef = useRef<ExplainHistorySession | null>(null);
  // 两条基础历史消息的身份属于"发起一次检查"这件业务事实，不应在每次保存、
  // 恢复或渲染时重新生成。助手 id 在首轮流开始前创建；中断历史必须带 incomplete，避免失败请求
  // 伪造一条看似存在的助手证据。
  const pendingBaseMessageIdsRef = useRef<PendingExplainBaseMessageIds | null>(null);
  const followUpRetryRef = useRef<{
    generation: number; question: string; pending: ExplainMessage[]; replyId: string; completed?: ExplainMessage[]; recoveryJobId?: string; stopped?: true;
  } | null>(null);
  const revisionHistoryRef = useRef<ExplainRevisionRecord[]>([]);
  const revisionIdRef = useRef("");
  const revisionDraftRef = useRef(false);
  const revisionSourceRef = useRef({ problem: "", imageKey: "" });

  const updateRevisionHistory = (next: ExplainRevisionRecord[]) => {
    revisionHistoryRef.current = next;
    setRevisionHistory(next);
  };

  const resetAnnotations = () => {
    setSupplement("");
    setSupplementing(false);
    setSavedBookEntryId("");
    setAnnotations([]);
    setAnnotationNotice("");
    setRevisionId("");
    revisionIdRef.current = "";
    revisionDraftRef.current = false;
    revisionSourceRef.current = { problem: "", imageKey: "" };
    updateRevisionHistory([]);
  };

  useEffect(() => {
    if (sessionOwnerRef.current === deps.historyOwnerId) return;
    sessionOwnerRef.current = deps.historyOwnerId;
    contextGenerationRef.current += 1;
    requestControllerRef.current?.abort();
    requestControllerRef.current = null;
    partialRepliesRef.current.clear();
    releaseDepartureRef.current?.();
    releaseDepartureRef.current = null;
    checkRetryRef.current = null;
    followUpRetryRef.current = null;
    sessionRef.current = null;
    pendingBaseMessageIdsRef.current = null;
    contextKeyRef.current = "";
    contextRef.current = null;
    resetAnnotations();
    setContext(null);
    setProblem(""); setText(""); setImages([]); setFeedback(""); setMessages([]);
    setCheckPreview(null); setFollowUpInput(""); setSessionCompleted(false);
    setBusy(false); setChunkProgress(null); setThinkingPhase("preparing");
    setError(""); setRetryable(false); setErrorRefunded(false); setImgError("");
  }, [deps.historyOwnerId]);

  const isCurrentRequest = (controller: AbortController, generation: number) => (
    requestControllerRef.current === controller
    && contextGenerationRef.current === generation
    && ownerRef.current === deps.historyOwnerId
    && !controller.signal.aborted
  );

  const ensureHistorySession = (question: string): string => {
    if (sessionRef.current) return sessionRef.current.id;
    // Keep the historical contract: accounts without History do not receive a
    // durable session identity merely because an annotation was parsed.
    if (!deps.canPersistHistory()) return "";
    const pending = pendingBaseMessageIdsRef.current;
    const baseMessageIds: [string, string] = [
      pending?.user || makeMessageId(),
      pending?.assistant || makeMessageId(),
    ];
    pendingBaseMessageIdsRef.current = {
      user: baseMessageIds[0],
      assistant: baseMessageIds[1],
    };
    const contextTarget = contextRef.current?.target;
    sessionRef.current = {
      id: deps.makeSessionId(),
      createdAt: new Date().toISOString(),
      problem: question,
      title: fallbackHistoryTitle(question),
      ...(contextTarget ? { contextTarget } : {}),
      baseMessageIds,
    };
    return sessionRef.current.id;
  };

  /**
   * 写一次讲题历史。
   *
   * 守卫顺序跟迁移前完全一致：没有历史功能或还没有反馈，就一条都不写，也不会
   * 提前占用一个会话 id。
   */
  const persistHistory = async ({
    problem: rawProblem,
    explanation,
    feedback: feedbackText,
    rawFeedback,
    hadImage,
    title,
    images: sessionImages = [],
    followUps = [],
    revisionId: currentRevisionId = "",
    isCurrent,
    generationStatus,
    subjectKey,
    deferMaintenance,
  }: {
    problem: string;
    explanation: string;
    feedback: string;
    rawFeedback?: string;
    hadImage: boolean;
    title?: string;
    images?: CompressedStudyImage[];
    followUps?: ExplainMessage[];
    revisionId?: string;
    isCurrent?: () => boolean;
    generationStatus?: "incomplete";
    subjectKey?: string;
    deferMaintenance?: boolean;
  }) => {
    if (ownerRef.current !== deps.historyOwnerId) return false;
    if (!deps.canPersistHistory() || (!generationStatus && !String(feedbackText || "").trim())) return;
    const contextKey = contextKeyRef.current;
    if (isCurrent ? !isCurrent() : contextKey && deps.isCurrentContext && !deps.isCurrentContext(contextKey)) return false;
    const question = String(rawProblem || "").trim() || (hadImage ? paperExplainCopy.imageProblem : paperExplainCopy.untitled);
    ensureHistorySession(question);
    const session = sessionRef.current;
    if (!session) return;
    // A revision replaces the current visible base messages while its prior
    // source/annotations remain in `revisions`. Keep the latest message id in
    // the durable current record without changing any earlier revision.
    const pending = pendingBaseMessageIdsRef.current;
    if (pending?.user && pending.assistant && currentRevisionId) {
      session.baseMessageIds = [pending.user, pending.assistant];
    }
    if (title) session.title = title;
    return deps.persistExplainHistory({
      ...(isCurrent ? { isCurrent } : {}),
      session,
      question,
      subjectKey: subjectKey || deps.subject,
      explanation: String(explanation || "").trim(),
      feedback: String(feedbackText).trim(),
      rawFeedback: String(rawFeedback || feedbackText || "").trim(),
      hadImage,
      images: sessionImages,
      followUps,
      ...(generationStatus ? { generationStatus } : {}),
      ...(deferMaintenance ? { deferMaintenance: true } : {}),
      ...(currentRevisionId ? { revisionId: currentRevisionId } : {}),
      ...(revisionHistoryRef.current.length ? { revisions: revisionHistoryRef.current } : {}),
      ...(contextKey ? { contextKey } : {}),
    });
  };

  const notifyQuota = (failure: any) => {
    if (failure?.reason === "quota_exhausted" || failure?.reason === "advance_pending_exhausted") {
      deps.onQuotaExhausted?.(failure.reason);
    }
  };

  const commitValidatedAnnotations = ({
    feedbackText,
    sourceText,
    explanationMessageId,
    sessionId,
    currentRevisionId,
    patchedAnnotations,
    supplementText,
  }: {
    feedbackText: string;
    sourceText: string;
    explanationMessageId: string;
    sessionId: string;
    currentRevisionId: string;
    patchedAnnotations?: ExplainAnnotation[];
    supplementText?: string;
  }) => {
    const parsed = parseExplainFeedback(feedbackText);
    const validation = validateAnnotationCandidates(parsed.annotationCandidates, {
      sourceText,
      sessionId,
      explanationMessageId,
      revisionId: currentRevisionId,
    });
    const nextAnnotations = patchedAnnotations
      ? patchedAnnotations.map(item => ({ ...item, sessionId, explanationMessageId, revisionId: currentRevisionId }))
      : validation.annotations;
    setAnnotations(nextAnnotations);
    setAnnotationNotice(annotationNoticeFor(validation));
    const nextRevision: ExplainRevisionRecord = {
      schemaVersion: 1,
      id: currentRevisionId,
      explanationMessageId,
      text: sourceText,
      feedback: feedbackText,
      annotations: nextAnnotations,
      createdAt: new Date().toISOString(),
      ...(supplementText ? { supplement: supplementText } : {}),
    };
    updateRevisionHistory([...revisionHistoryRef.current.filter(item => item.id !== currentRevisionId), nextRevision]);
    return nextRevision;
  };

  const checkExplain = async (recovering = false) => {
    if (hasUnreadyDraftImages(images)) { setImgError(studyImageUploadCopy.wait); return; }
    if (ownerRef.current !== deps.historyOwnerId || sessionOwnerRef.current !== deps.historyOwnerId) return;
    if (busy || departure.saving) return;
    if (images.length > deps.maxImagesThisTurn) { setError(reviewCopy.imageOverflow(deps.maxImagesThisTurn)); return; }
    if ((!problem.trim() && !images.length) || !text.trim()) return;
    const previous = checkRetryRef.current;
    const checkSubject = recovering === true ? previous?.subject || deps.subject : deps.subject;
    const supplementText = supplementing ? supplement.trim() : "";
    const imageKey = images.map(image => image.base64 || image.dataUrl || "").join("|");
    const sameRevisionSource = revisionSourceRef.current.problem === problem && revisionSourceRef.current.imageKey === imageKey;
    if (supplementing && sameRevisionSource && !supplementText) return;
    const retry = previous && previous.generation === contextGenerationRef.current
      && previous.problem === problem && previous.text === text && (previous.supplement || "") === supplementText && previous.subject === checkSubject
      && previous.images.length === images.length && previous.images.every((image, i) => image.base64 === images[i].base64)
      ? previous : null;
    if (retry?.stopped && !retry.saveOnlyCompletes) { setError(replyRecoveryCopy.stopped); setRetryable(false); return; }
    if (previous && !retry) {
      const leaving = departure.beforeLeave();
      if (leaving && !await leaving) return;
    }
    if (retry?.saveOnly) {
      const belongs = () => contextGenerationRef.current === retry.generation && ownerRef.current === deps.historyOwnerId;
      setBusy(true);
      try {
        await retry.saveOnly();
        if (belongs() && checkRetryRef.current === retry) {
          const complete = retry.saveOnlyCompletes;
          retry.saveOnly = undefined;
          if (complete) { checkRetryRef.current = null; setSupplement(""); setSupplementing(false); }
          setError(complete ? "" : retry.stopped ? activeRecoveryRef.current ? replyStopMessage(activeRecoveryRef.current.stopOutcome) : solveSessionCopy.stoppedKept : retry.formatRejected ? explainStreamCopy.invalidFormat : retry.protocolRejected ? paperExplainCopy.invalidSupplement : explainStreamCopy.stopped); setRetryable(!complete && !retry.stopped);
        }
      }
      catch { if (belongs() && checkRetryRef.current === retry) setError(explainStreamCopy.saveFailed); }
      finally { if (belongs()) setBusy(false); }
      return;
    }
    resumeRetryLookupRef.current = null;
    const timingOrigin = beginStudyTiming();
    let timing = timingOrigin;
    let timingCalls = 0;
    const explainModel = "default";
    const controller = new AbortController();
    const requestGeneration = contextGenerationRef.current;
    requestControllerRef.current = controller;
    requestKindRef.current = "check";
    resetActiveRecovery();
    setBusy(true);
    setThinkingPhase(images.length ? "reading" : "reasoning");
    setError("");
    setRetryable(false);
    setErrorRefunded(false);
    setCheckPreview({ text: retry ? checkPreview?.text || "" : "", incomplete: false });
    setFollowUpInput("");
    const isRevisionCheck = retry?.isRevision || (supplementing || revisionDraftRef.current) && sameRevisionSource;
    if (!isRevisionCheck) { partialRepliesRef.current.clear(); setFeedback(""); setMessages([]); setSupplementing(false); setSupplement(""); }
    // 普通“按新题重新检查”开启新历史；“按批注再想一次”沿用同一个
    // session id，但把新原文和新批注追加到本地 revisions。
    if (!isRevisionCheck && !retry) {
      sessionRef.current = null;
      pendingBaseMessageIdsRef.current = { user: makeMessageId() };
      setSessionCompleted(false);
      updateRevisionHistory([]);
    }
    revisionDraftRef.current = false;
    revisionSourceRef.current = { problem, imageKey };
    // A completed malformed image job cannot be resumed. Replace the existing
    // persisted message identity once, then normal stops/reloads resume that
    // replacement job through the same history fields as every other check.
    if (retry?.protocolRejected || retry?.formatRejected) {
      updateRevisionHistory(revisionHistoryRef.current.filter(item => !(item.explanationMessageId === retry.userId
        && (item.status === "incomplete" || retry.formatRejected))));
    }
    if (retry?.formatRejected || retry?.protocolRejected) {
      retry.userId = makeMessageId();
      retry.assistantId = makeMessageId();
    }
    const explanationMessageId = retry?.userId || (isRevisionCheck
      ? makeMessageId()
      : pendingBaseMessageIdsRef.current?.user || makeMessageId());
    const currentRevisionId = `revision-${explanationMessageId}`;
    revisionIdRef.current = currentRevisionId;
    setRevisionId(currentRevisionId);
    if (!isRevisionCheck) setAnnotations([]);
    setAnnotationNotice("");
    const run: NonNullable<typeof checkRetryRef.current> = retry || {
      generation: requestGeneration, problem, text, subject: checkSubject, images,
      userId: explanationMessageId, assistantId: makeMessageId(), isRevision: Boolean(isRevisionCheck),
      thinking: currentThinkingChoice(),
      ...(isRevisionCheck ? { supplement: supplementText } : {}),
      calls: new Map(),
    };
    run.formatRejected = false;
    run.protocolRejected = false;
    checkRetryRef.current = run;
    pendingBaseMessageIdsRef.current = { user: explanationMessageId, assistant: run.assistantId };
    if (isRevisionCheck && !revisionHistoryRef.current.some(item => item.id === currentRevisionId)) {
      const sessionId = sessionRef.current?.id || annotations[0]?.sessionId || `runtime:${explanationMessageId}`;
      updateRevisionHistory([...revisionHistoryRef.current, {
        schemaVersion: 1, id: currentRevisionId, explanationMessageId, text, feedback,
        annotations: annotations.map(item => ({ ...item, sessionId, explanationMessageId, revisionId: currentRevisionId })),
        supplement: supplementText, status: "incomplete", createdAt: new Date().toISOString(),
      }]);
    }
    let previewText = retry ? checkPreview?.text || "" : "";
    let completed: { text: string; title: string } | null = null;
    let rejectedFeedback = "";
    let lastCallPrompt = "";
    let departing = false;
    let saving: Promise<unknown> | null = null;
    const belongs = () => contextGenerationRef.current === requestGeneration && checkRetryRef.current === run && ownerRef.current === deps.historyOwnerId;
    const save = (admission = false) => {
      const pending = timeStudySave(!admission && deps.canPersistHistory() ? timing : undefined, () => requireReplySave(() => persistHistory({
        problem: problem.trim() || (images.length ? paperExplainCopy.imageProblem : paperExplainCopy.untitled),
        explanation: text, feedback: completed ? formatExplainFeedbackForHistory(completed.text) : isRevisionCheck ? formatExplainFeedbackForHistory(feedback) : previewText,
        rawFeedback: completed?.text || (isRevisionCheck ? feedback : rejectedFeedback || previewText), hadImage: images.length > 0,
        title: completed?.title, images, followUps: isRevisionCheck ? messages : [], revisionId: currentRevisionId, isCurrent: belongs, subjectKey: checkSubject,
        ...(admission ? { deferMaintenance: true } : {}),
        ...(completed ? {} : { generationStatus: "incomplete" as const }),
      }))).then(async saved => { if (completed && sessionRef.current && deps.canPersistHistory()) await finishSessionReplyRecoveries(deps.historyOwnerId, sessionRef.current.id, run.assistantId, run.recoveryJobIds); return saved; });
      saving = pending;
      void pending.finally(() => { if (saving === pending) saving = null; }).catch(() => {});
      return pending;
    };
    const releaseDeparture = departure.register(async () => {
      if (!belongs()) return false;
      departing = true; controller.abort();
      previewText = projectExplainStream(previewText);
      if (!completed) setCheckPreview({ text: previewText, incomplete: true });
      setError(completed ? explainStreamCopy.saveFailed : explainStreamCopy.stopped);
      setRetryable(!run.stopped);
      try { await (saving || save()); releaseDeparture(); return belongs(); }
      catch {
        if (belongs()) {
          run.saveOnly = async () => { await save(); releaseDeparture(); };
          run.saveOnlyCompletes = Boolean(completed);
          setError(completed ? explainStreamCopy.saveFailed : explainStreamCopy.savePartialFailed);
        }
        return false;
      }
      finally { if (belongs()) setBusy(false); }
    }, async () => { if (!belongs()) return false; await (saving || save()); return belongs(); });
    releaseDepartureRef.current = releaseDeparture;
    if (isRevisionCheck) setSessionCompleted(false);
    setChunkProgress(null);
    try {
      run.admissionSaved = save(true);
      await run.admissionSaved;
      if (!isCurrentRequest(controller, requestGeneration)) return;
      const caption = problem.trim();
      const feedbackInstruction = explainFeedbackInstructionFor(checkSubject) + comparisonInstruction(context?.previousNodes || []);
      const imageBlocks = images.map((image) => ({
        type: "image",
        source: { type: "base64", media_type: image.mediaType, data: image.base64 },
      }));
      const withImages = (promptText: string): unknown =>
        (imageBlocks.length ? [...imageBlocks, { type: "text", text: promptText }] : promptText);
      const callExplain = async (promptText: string, stream: boolean, callKey: string) => {
        lastCallPrompt = promptText;
        const cached = run.calls.get(promptText);
        if (cached) return cached;
        let rawPreview = "";
        if (stream && !retry) { previewText = ""; setCheckPreview({ text: "", incomplete: false }); }
        timing = timingCalls++ === 0 ? timingOrigin : timingOrigin?.fork();
        const generationKey = `${explanationMessageId}:check:${callKey}`;
        const requestSession = sessionRef.current;
        // Legacy callers explicitly without History keep their original
        // foreground contract. Choose before admission; a failed durable save
        // for a History-capable caller never falls back to a new live request.
        const historySupported = deps.canPersistHistory();
        if (historySupported && !requestSession) throw new Error(replyRecoveryCopy.storageFailed);
        activeRecoveryRef.current = historySupported && requestSession
          ? { ownerId: deps.historyOwnerId, generationKey, sessionId: requestSession.id, studentMessageId: explanationMessageId, replyMessageId: run.assistantId }
          : null;
        const result = await askClaude(
          [{ role: "user", content: withImages(promptText) }] as any,
          checkSubject,
          "explain",
          deps.accessToken,
          explainModel,
          {
            getSession: deps.refreshSession,
            onAuthRetry: () => setError(deps.authSessionMessage),
            onAuthFailure: deps.clearSession,
            signal: controller.signal,
            timing,
            timingStructured: true,
            timingImages: images,
            thinking: run.thinking ?? currentThinkingChoice(),
            // 首轮检查是结构化结果、可能分段调用，没有可挂「已记住」提示的回答：只参考记忆，不带记忆工具。
            memoryTools: false,
            generationKey,
            retryFailed: Boolean(retry) && recovering !== true,
            onRecoveryJob: (jobId: string) => { (run.recoveryJobIds ||= new Set()).add(jobId); },
            recovery: historySupported && requestSession ? { ownerId: deps.historyOwnerId, sessionId: requestSession.id, studentMessageId: explanationMessageId, replyMessageId: run.assistantId, kind: "explain-check",
              snapshot: { session: requestSession, problem, text, images, feedback, messages, context, contextKey: contextKeyRef.current,
                revisions: revisionHistoryRef.current, annotations, supplement: supplementText, supplementing: isRevisionCheck,
                subject: checkSubject, run: { userId: run.userId, assistantId: run.assistantId, isRevision: run.isRevision, thinking: run.thinking, supplement: run.supplement } } } : undefined,
            onStructuredReset: () => { rawPreview = ""; },
            onStructuredDelta: stream ? (delta: string) => {
              if (!isCurrentRequest(controller, requestGeneration)) return;
              rawPreview += delta;
              previewText = projectExplainStream(rawPreview, { pendingDiagrams: true, streaming: true }) || previewText;
              if (previewText) {
                timing?.mark("first_answer_received");
                setThinkingPhase("composing");
              }
              setCheckPreview({ text: previewText, incomplete: false });
            } : undefined,
            onProgress: (progress: unknown) => {
              if (isCurrentRequest(controller, requestGeneration) && !previewText) {
                setThinkingPhase(phaseForStudyProgress(progress, { hasImages: images.length > 0 }));
              }
            },
          } as any
        );
        run.calls.set(promptText, result);
        return result;
      };
      observeAnswerVisibility(timingOrigin, undefined, controller.signal, () => belongs()
        ? document.querySelector<HTMLElement>(".msc-explain-stream-text") : null);

      // Context Planner（P1）：完整讲解 + 完整历史参考能放进单次请求就直接发
      // 一次；放不下学生原文才自动分段，绝不对学生原文做静默截断。
      //
      // 自动降级分两种，代价不同，不能混为一谈：
      //   · direct 整体撞限——这时还没有任何一段成功，用更保守的预算把整个
      //     请求重新规划成分段计划，不浪费已完成的工作（因为压根没有）。
      //   · 分段执行途中某一段单独撞限——前面已经成功的段全部保留、不重新
      //     处理、不重新计费；只把撞限的这一段自己按更小的预算再拆开，
      //     插回队列原来的位置继续往下走。
      let parsedFeedback: { text: string; title: string } | null = null;
      let patchedAnnotations: ExplainAnnotation[] | undefined;
      if (isRevisionCheck) {
        const result = await callExplain(buildSupplementPrompt(caption, text, revisionHistoryRef.current, annotations, supplementText), false, "supplement");
        if (!isCurrentRequest(controller, requestGeneration)) return;
        if (result.usage) deps.applyUsageResult(result.usage);
        const patched = applySupplementFeedback(result.text, feedback, annotations);
        patchedAnnotations = patched.annotations;
        parsedFeedback = { text: patched.feedback, title: sessionRef.current?.title || "" };
      }
      let plan = planExplainCheck({
        problem: caption,
        explanation: text,
        historyReference: context?.historyReference || "",
        stuckPoint: context?.stuckPoint || "",
        imageCount: images.length,
        feedbackInstruction,
        titleInstruction: HISTORY_TITLE_INSTRUCTION,
        contextSource: context?.source,
      });

      if (!parsedFeedback && plan.mode === "direct") {
        let directResult: { text: string; usage: unknown } | null = null;
        for (let replanAttempt = 0; replanAttempt <= CONTEXT_OVERFLOW_MAX_REPLANS; replanAttempt += 1) {
          if (plan.mode !== "direct") break; // 已经被重规划成 chunked，交给下面的分段执行处理
          try {
            directResult = await callExplain(plan.prompt, true, `direct-${replanAttempt}`);
            break;
          } catch (directError: any) {
            const canReplan = directError?.reason === "provider_context_overflow"
              && replanAttempt < CONTEXT_OVERFLOW_MAX_REPLANS
              && isCurrentRequest(controller, requestGeneration);
            if (!canReplan) throw directError;
            // 还没有任何请求成功，整体重规划不浪费已完成的工作。
            plan = planExplainCheck({
              problem: caption,
              explanation: text,
              historyReference: context?.historyReference || "",
              stuckPoint: context?.stuckPoint || "",
              imageCount: images.length,
              feedbackInstruction,
              titleInstruction: HISTORY_TITLE_INSTRUCTION,
              contextSource: context?.source,
              budgetScale: Math.pow(CONTEXT_OVERFLOW_SHRINK_FACTOR, replanAttempt + 1),
            });
          }
        }
        if (directResult) {
          if (!isCurrentRequest(controller, requestGeneration)) return;
          setThinkingPhase("composing");
          if (directResult.usage) deps.applyUsageResult(directResult.usage);
          parsedFeedback = parseGeneratedHistoryTitle(directResult.text);
          requireCompletedExplainFeedback(parsedFeedback.text);
        }
      }

      if (!parsedFeedback && plan.mode === "chunked") {
        const correctPoints: string[] = [];
        const missedPoints: string[] = [];
        const remappedAnnotations: ReturnType<typeof remapChunkAnnotations> = [];
        // 队列而不是固定数组：某一段撞限时用它的子段就地替换，前面已处理过
        // 的下标不会再被回头访问，后面还没处理的段原样排在队列末尾不受影响。
        const queue: Array<{ startOffset: number; endOffset: number; text: string; precedingContext: string; splitDepth: number }> =
          plan.segments.map((segment) => ({
            startOffset: segment.startOffset,
            endOffset: segment.endOffset,
            text: segment.text,
            precedingContext: segment.precedingContext,
            splitDepth: 0,
          }));
        let cursor = 0;
        while (cursor < queue.length) {
          if (!isCurrentRequest(controller, requestGeneration)) return;
          const item = queue[cursor];
          setChunkProgress({ index: cursor, total: queue.length });
          const chunkPrompt = buildChunkPrompt({
            problem: caption,
            imageCount: images.length,
            segmentText: item.text,
            precedingContext: item.precedingContext,
            segmentIndex: cursor,
            segmentTotal: queue.length,
            chunkFeedbackInstruction: EXPLAIN_CHUNK_FEEDBACK_INSTRUCTION,
          });
          try {
            const chunkResult = await callExplain(chunkPrompt, false, `chunk-${item.startOffset}-${item.endOffset}-${item.splitDepth}`);
            if (!isCurrentRequest(controller, requestGeneration)) return;
            if (chunkResult.usage) deps.applyUsageResult(chunkResult.usage);
            const chunkText = requireCompletedExplainFeedback(chunkResult.text, { chunk: true });
            const parsedChunk = parseChunkFeedbackJson(chunkText);
            correctPoints.push(...parsedChunk.correct);
            missedPoints.push(...parsedChunk.missed);
            remappedAnnotations.push(...remapChunkAnnotations(parsedChunk.annotationCandidates, item));
            cursor += 1;
          } catch (chunkError: any) {
            const canResplit = chunkError?.reason === "provider_context_overflow"
              && item.splitDepth < CONTEXT_OVERFLOW_MAX_LOCAL_SPLITS
              && isCurrentRequest(controller, requestGeneration);
            if (!canResplit) throw chunkError;
            // 只重新拆这一段自己；队列里它前面的段已经成功、不会被重新访问，
            // 后面的段还留在队列里，位置不受影响。
            const smallerBudget = Math.max(
              200,
              Math.floor(plan.perChunkBudgetTokens * Math.pow(CONTEXT_OVERFLOW_SHRINK_FACTOR, item.splitDepth + 1)),
            );
            const subPieces = resplitChunkSegment(item, smallerBudget);
            const subItems = subPieces.map((piece, pieceIndex) => ({
              startOffset: piece.startOffset,
              endOffset: piece.endOffset,
              text: piece.text,
              precedingContext: pieceIndex === 0
                ? item.precedingContext
                : subPieces[pieceIndex - 1].text.slice(-CHUNK_TAIL_PREVIEW_CHARS),
              splitDepth: item.splitDepth + 1,
            }));
            queue.splice(cursor, 1, ...subItems);
            // cursor 不动：下一轮循环处理刚插入的第一个子段。
          }
        }
        setChunkProgress(null);
        if (!isCurrentRequest(controller, requestGeneration)) return;
        setThinkingPhase("composing");
        const dedupedCorrect = dedupeTextPoints(correctPoints);
        const dedupedMissed = dedupeTextPoints(missedPoints);
        const dedupedAnnotations = dedupeAnnotationCandidates(remappedAnnotations);

        // 汇总请求的输入是已经压缩过的要点列表（不是原始讲解），正常不会
        // 撞到上下文上限；万一撞到，先去掉历史参考这一份非必要的支持性
        // 内容再试一次，这就是 correct/missed/annotations 之外唯一还能精简
        // 的部分——仍然撞限就放弃，不无限重试。
        let aggregateResult: { text: string; usage: unknown } | null = null;
        for (let aggregateAttempt = 0; aggregateAttempt <= 1; aggregateAttempt += 1) {
          const aggregatePrompt = buildAggregationPrompt({
            problem: caption,
            correctPoints: dedupedCorrect,
            missedPoints: dedupedMissed,
            historyReference: aggregateAttempt === 0 ? (context?.historyReference || "") : "",
            stuckPoint: context?.stuckPoint || "",
            contextSource: context?.source,
            aggregateFeedbackInstruction: EXPLAIN_AGGREGATE_FEEDBACK_INSTRUCTION + comparisonInstruction(context?.previousNodes || []) + verifiedAnnotationCandidates(JSON.stringify(dedupedAnnotations)),
            titleInstruction: HISTORY_TITLE_INSTRUCTION,
          });
          try {
            aggregateResult = await callExplain(aggregatePrompt, true, `aggregate-${aggregateAttempt}`);
            break;
          } catch (aggregateError: any) {
            const canRetry = aggregateError?.reason === "provider_context_overflow"
              && aggregateAttempt < 1
              && isCurrentRequest(controller, requestGeneration);
            if (!canRetry) throw aggregateError;
          }
        }
        if (aggregateResult) {
          if (!isCurrentRequest(controller, requestGeneration)) return;
          if (aggregateResult.usage) deps.applyUsageResult(aggregateResult.usage);
          const aggregateParsed = parseGeneratedHistoryTitle(aggregateResult.text);
          requireCompletedExplainFeedback(aggregateParsed.text);
          const aggregateJson = parseExplainFeedback(aggregateParsed.text);
          // 批注坐标已经由代码从各分段结果换算、去重完成；汇总请求不再重新猜
          // 一遍全文坐标（那正是旧实现最容易出错位的地方）。correct/missed
          // 优先用汇总模型综合过的措辞，它给不出内容时才退回分段结果本身。
          const mergedFeedback = {
            verdict: aggregateJson.verdict,
            correct: aggregateJson.correct.length ? aggregateJson.correct : dedupedCorrect,
            missed: aggregateJson.missed.length ? aggregateJson.missed : dedupedMissed,
            next: aggregateJson.next,
            score: aggregateJson.score,
            takeaway: aggregateJson.takeaway,
            comparisons: aggregateJson.comparisons,
            annotations: dedupedAnnotations,
          };
          parsedFeedback = { text: JSON.stringify(mergedFeedback), title: aggregateParsed.title };
        }
      }

      if (!parsedFeedback) {
        // 正常控制流要么已经拿到结果，要么在上面某处直接 throw 了；到这里
        // 说明控制流被破坏，按空响应处理，不让页面卡在没有结果的状态。
        const noResult: any = new Error(paperExplainCopy.noResult);
        noResult.reason = "empty_ai_response";
        throw noResult;
      }

      // 只有成功收到检查结果后才把助手侧基础消息定下来；重复保存会沿用同一对 id。
      pendingBaseMessageIdsRef.current = {
        ...(pendingBaseMessageIdsRef.current || { user: makeMessageId() }),
        assistant: run.assistantId,
      };
      const parsedForAnnotations = commitValidatedAnnotations({
        feedbackText: parsedFeedback.text,
        sourceText: text,
        explanationMessageId,
        sessionId: ensureHistorySession(
          caption || (images.length ? paperExplainCopy.imageProblem : paperExplainCopy.untitled),
        ) || `runtime:${contextKeyRef.current || explanationMessageId}`,
        currentRevisionId,
        patchedAnnotations,
        supplementText: isRevisionCheck ? supplementText : undefined,
      });
      timing?.mark("first_answer_received");
      const feedbackMessageId = pendingBaseMessageIdsRef.current.assistant;
      observeAnswerVisibility(timing, undefined, controller.signal, () => {
        if (contextGenerationRef.current !== requestGeneration
          || pendingBaseMessageIdsRef.current?.assistant !== feedbackMessageId) return null;
        return document.querySelector<HTMLElement>(".msc-explain-feedback-stage .msc-feedback-score");
      });
      completed = parsedFeedback;
      if (activeRecoveryRef.current?.replyMessageId === run.assistantId) activeRecoveryRef.current.completed = true;
      setCheckPreview(null);
      setFeedback(parsedFeedback.text);
      setError("");
      setThinkingPhase("finalizing");
      if (!isCurrentRequest(controller, requestGeneration)) return;
      await save();
      releaseDeparture();
      if (belongs()) {
        checkRetryRef.current = null;
        setSupplement("");
        setSupplementing(false);
      }
    } catch (e: any) {
      if (departing || !belongs()) return;
      if (completed) {
        run.saveOnly = async () => { await save(); releaseDeparture(); };
        run.saveOnlyCompletes = true;
        setError(explainStreamCopy.saveFailed);
        setRetryable(true);
        return;
      }
      const invalidSupplement = isRevisionCheck && /^invalid_supplement_/.test(String(e?.message || ""));
      if (invalidSupplement) {
        run.protocolRejected = true;
        run.calls.delete(lastCallPrompt);
        updateRevisionHistory(revisionHistoryRef.current.map(item => item.id === currentRevisionId
          ? { ...item, status: "incomplete", retryCause: "invalid_supplement" } : item));
      }
      const invalidFormat = e?.reason === "invalid_explain_feedback_format";
      if (invalidFormat) {
        run.formatRejected = true;
        run.calls.delete(lastCallPrompt);
        rejectedFeedback = String(e.feedbackText || "");
        previewText = projectExplainStream(rejectedFeedback) || previewText;
      }
      previewText = projectExplainStream(previewText);
      setCheckPreview({ text: previewText, incomplete: true });
      if (e?.reason === "study_job_cancelled") run.stopped = true;
      setRetryable(!run.stopped);
      setErrorRefunded(e?.usageRefunded === true);
      setError(controller.signal.aborted ? activeRecoveryRef.current ? replyStopMessage(activeRecoveryRef.current.stopOutcome) : solveSessionCopy.stoppedKept : invalidSupplement ? paperExplainCopy.invalidSupplement : invalidFormat ? explainStreamCopy.invalidFormat : aiErrorMessage(e));
      try { await save(); releaseDeparture(); }
      catch {
        if (belongs()) {
          run.saveOnly = async () => { await save(); releaseDeparture(); };
          run.saveOnlyCompletes = false;
          setError(explainStreamCopy.savePartialFailed);
        }
      }
      if (!controller.signal.aborted) notifyQuota(e);
    } finally {
      try { await run.stopReceipt; }
      catch { if (belongs()) { setError(replyRecoveryCopy.storageFailed); setRetryable(false); } }
      setChunkProgress(null);
      if (requestControllerRef.current === controller) requestControllerRef.current = null;
      if (requestControllerRef.current === null && contextGenerationRef.current === requestGeneration) setBusy(false);
    }
  };

  // First checks and follow-ups share cancellation and incomplete-history semantics.
  // Stopping delivery never assumes a refund or starts a replacement image job.
  const stop = () => {
    const run = () => {
      const recovery = activeRecoveryRef.current;
      if (recovery?.completed) return;
      if (checkRetryRef.current && requestKindRef.current === "check") checkRetryRef.current.stopped = true;
      const selectedSession = sessionRef.current;
      const generation = contextGenerationRef.current;
      const stoppedCheck = checkRetryRef.current;
      if (!recovery && requestKindRef.current === "check" && stoppedCheck && selectedSession && deps.canPersistHistory()) {
        const owner = ownerRef.current;
        const belongs = () => mountedRef.current && ownerRef.current === owner && sessionRef.current === selectedSession
          && contextGenerationRef.current === generation && checkRetryRef.current === stoppedCheck;
        stoppedCheck.stopReceipt = stopUnadmittedReplyRecovery({ ownerId: owner, sessionId: selectedSession.id,
          studentMessageId: stoppedCheck.userId, replyMessageId: stoppedCheck.assistantId, kind: "explain-check", snapshot: {} }, "explain",
          () => ownerRef.current === owner, stoppedCheck.admissionSaved || Promise.resolve()).then(async records => {
          for (const record of records) if (!record.notAdmitted) {
            const receipt = await stopStudyReply(owner, record.generationKey, deps.accessToken, { cancelMode: "explain", expectedJobId: record.jobId,
              isCurrent: () => ownerRef.current === owner });
            if (belongs()) setError(replyStopMessage(receipt?.providerStartedAt ? "started" : "queued"));
          }
        });
        void stoppedCheck.stopReceipt.catch(() => {});
      }
      const currentStop = () => mountedRef.current && ownerRef.current === recovery?.ownerId && activeRecoveryRef.current === recovery
        && sessionRef.current === selectedSession && contextGenerationRef.current === generation;
      if (recovery) recovery.stopOutcome = "pending";
      if (recovery) {
        setRetryable(Boolean(checkRetryRef.current?.saveOnly));
        if (requestKindRef.current === "follow-up" && !followUpRetryRef.current?.completed) {
          if (followUpRetryRef.current?.replyId === recovery.replyMessageId) followUpRetryRef.current.stopped = true;
          setFollowUpInput("");
        }
      }
      if (recovery) void stopStudyReply(recovery.ownerId, recovery.generationKey, deps.accessToken, { cancelMode: "explain", recovery: { ...recovery, kind: "reply", snapshot: {} }, isCurrent: () => ownerRef.current === recovery.ownerId }).then(async receipt => {
        recovery.stopOutcome = receipt?.providerStartedAt ? "started" : "queued";
        await stopSessionReplyRecoveries(recovery.ownerId, recovery.sessionId, recovery.replyMessageId);
        if (currentStop()) setError(replyStopMessage(recovery.stopOutcome));
      }).catch(() => { if (currentStop()) setError(replyStopMessage(recovery.stopOutcome)); });
      requestControllerRef.current?.abort();
    };
    deps.confirmStop(run);
  };

  const feedbackMessageId = () => pendingBaseMessageIdsRef.current?.assistant || sessionRef.current?.baseMessageIds?.[1] || "";
  const quoteSessionId = () => sessionRef.current?.id
    || (pendingBaseMessageIdsRef.current?.user ? `runtime:${pendingBaseMessageIdsRef.current.user}` : "");

  const followUp = async (followUpText: string, quote?: QuotedReplyReference, recovering = false) => {
    if (hasUnreadyDraftImages(images)) { setImgError(studyImageUploadCopy.wait); return; }
    if (ownerRef.current !== deps.historyOwnerId || sessionOwnerRef.current !== deps.historyOwnerId) return;
    const question = String(followUpText || "").trim();
    if (!feedback || !question || busy || departure.saving) return;
    if (quote && (requestControllerRef.current || !quotedReplySourceMatches(quote, quoteSessionId(), [
      { id: feedbackMessageId(), role: "assistant" }, ...messages,
    ]))) return;
    resumeRetryLookupRef.current = null;
    const displayText = quote ? formatQuotedReply(quote, question, getLocale()) : question;
    const requestText = quote ? quotedReplyRequest(displayText, quote) : question;
    const timing = beginStudyTiming();
    const explainModel = "default";

    const retry = followUpRetryRef.current?.generation === contextGenerationRef.current
      && followUpRetryRef.current.question === displayText ? followUpRetryRef.current : null;
    if (retry?.stopped) { setError(replyRecoveryCopy.stopped); setRetryable(false); return; }
    const userMessage: ExplainMessage = {
      id: makeMessageId(),
      role: "user",
      apiContent: requestText,
      displayText,
      thinking: currentThinkingChoice(),
      ...(currentSearchChoice() ? { webSearch: true } : {}),
    };
    const pendingMessages = retry?.pending || [...messages, userMessage];
    const controller = new AbortController();
    const requestGeneration = contextGenerationRef.current;
    const requestSession = sessionRef.current;
    const historySupported = deps.canPersistHistory();
    const generationKey = `${requestSession?.id}:${pendingMessages.at(-1)?.id}`;
    const belongs = () => contextGenerationRef.current === requestGeneration && sessionRef.current === requestSession && ownerRef.current === deps.historyOwnerId;
    requestControllerRef.current = controller;
    requestKindRef.current = "follow-up";
    if (!retry?.completed) setMessages(pendingMessages);
    setFollowUpInput("");
    setBusy(true);
    setThinkingPhase(images.length ? "reading" : "reasoning");
    setError("");
    setRetryable(false);
    setErrorRefunded(false);
    let assistantId = "";
    const replyMessageId = retry?.replyId || makeMessageId();
    activeRecoveryRef.current = historySupported && requestSession
      ? { ownerId: deps.historyOwnerId, generationKey, sessionId: requestSession.id, studentMessageId: String(pendingMessages.at(-1)?.id || ""), replyMessageId }
      : null;
    const retainedText = messages.find(message => message.id === replyMessageId)?.displayText || "";
    const retainedReply: TeachingReplySnapshot = partialRepliesRef.current.get(replyMessageId)
      || { apiContent: retainedText, displayText: retainedText };
    let replySnapshot: TeachingReplySnapshot = retainedReply;
    let searchMetadata: SearchMetadata = {};
    // What memory searches looked up; kept on the finished reply too (shown above it on this visit).
    const memoryRecall: string[] = [];
    const partialReply = (id: string): ExplainMessage[] => {
      const partial: ExplainMessage[] = incompleteReply(pendingMessages, id, "");
      if (id) partial[partial.length - 1] = { ...partial[partial.length - 1], ...replySnapshot, ...searchMetadata };
      return partial;
    };
    let completed = retry?.completed;
    let recoveryJobId = retry?.recoveryJobId;
    let departing = false;
    let saving: Promise<unknown> | null = null;
    followUpRetryRef.current = { generation: requestGeneration, question: displayText, pending: pendingMessages, replyId: replyMessageId, recoveryJobId };
    const save = (followUps: ExplainMessage[]) => {
      const pending = timeLocalMessageSave(replyMessageId, () => requireReplySave(() => persistHistory({
        problem: problem.trim() || (images.length ? paperExplainCopy.imageProblem : paperExplainCopy.untitled),
        explanation: text, feedback: formatExplainFeedbackForHistory(feedback), rawFeedback: feedback,
        hadImage: images.length > 0, images, followUps, isCurrent: belongs,
      }))).then(async saved => { if (completed && followUps === completed && historySupported && requestSession) await finishReplyRecovery(deps.historyOwnerId, generationKey, recoveryJobId); return saved; });
      saving = pending;
      void pending.finally(() => { if (saving === pending) saving = null; }).catch(() => {});
      return pending;
    };
    const releaseDeparture = departure.register(async () => {
      if (!belongs()) return false;
      departing = true;
      controller.abort();
      const snapshot = completed || partialReply(assistantId || replyMessageId);
      setMessages(snapshot);
      setFollowUpInput(completed ? "" : displayText);
      setError(completed ? paperExplainCopy.keptSaving : paperExplainCopy.stoppedResend);
      setBusy(true);
      try {
        await (saving || save(snapshot));
        releaseDeparture();
        if (completed && belongs()) setError("");
        return belongs();
      } catch {
        if (belongs()) {
          // Completed here means a frozen save-only snapshot, not a successful
          // provider completion; generationStatus remains incomplete if needed.
          followUpRetryRef.current = { generation: requestGeneration, question: displayText, pending: pendingMessages, replyId: replyMessageId, completed: snapshot, recoveryJobId };
          setFollowUpInput(displayText);
          setError(paperExplainCopy.saveFailedResend);
        }
        return false;
      } finally { if (belongs()) setBusy(false); }
    }, async () => { if (!belongs()) return false; await (saving || save(completed || partialReply(replyMessageId))); return belongs(); });
    releaseDepartureRef.current = releaseDeparture;

    try {
      if (completed) {
        await save(completed);
        releaseDeparture();
        if (isCurrentRequest(controller, requestGeneration)) followUpRetryRef.current = null;
        return;
      }
      await save(partialReply(replyMessageId));
      if (!isCurrentRequest(controller, requestGeneration)) return;
      if (historySupported && !requestSession) throw new Error(replyRecoveryCopy.storageFailed);
      // Context Builder（P1 item 3）：追问轮次不设上限，但发给模型的内容必须
      // 有界——完整原文和完整追问记录仍然原样保存在 `messages`/History 里，
      // 这里只决定这一次请求要带哪些内容，不覆盖、不删除任何已保存的消息。
      const studentSourceText = [text, ...revisionHistoryRef.current.filter(item => item.status !== "incomplete" && item.supplement).map(item => item.supplement)].join("\n\n");
      const { apiMessages: contextMessages } = buildFollowUpContextMessages({
        problem,
        explanation: studentSourceText,
        feedbackForHistory: formatExplainFeedbackForHistory(feedback),
        priorMessages: pendingMessages,
        imageCount: images.length,
      });
      const [firstContextMessage, ...restContextMessages] = contextMessages;
      const firstContextContent: unknown = images.length
        ? [
            ...images.map((image) => ({
              type: "image",
              source: { type: "base64", media_type: image.mediaType, data: image.base64 },
            })),
            { type: "text", text: firstContextMessage.content },
          ]
        : firstContextMessage.content;
      const apiMessages = [
        { role: firstContextMessage.role, content: firstContextContent },
        ...restContextMessages,
      ];
      assistantId = replyMessageId;
      let streamStarted = false;
      if (assistantId) {
        setMessages([
          ...pendingMessages,
          { id: assistantId, role: "assistant", ...retainedReply, ...searchMetadata,
            ...(retainedReply.displayText || retainedReply.diagrams?.length || retainedReply.hasInlineDiagram
              ? { generationStatus: "incomplete" as const } : {}) },
        ]);
      }
      const result = await askClaude(
        apiMessages as any,
        deps.subject,
        "explain",
        deps.accessToken,
        explainModel,
        {
          getSession: deps.refreshSession,
          onAuthRetry: () => setError(deps.authSessionMessage),
          onAuthFailure: deps.clearSession,
          signal: controller.signal,
          timing,
          timingMessageId: replyMessageId,
          generationKey,
          retryFailed: Boolean(retry) && recovering !== true,
          onRecoveryJob: (jobId: string) => { recoveryJobId = jobId; },
          recovery: historySupported && requestSession ? { ownerId: deps.historyOwnerId, sessionId: requestSession.id, studentMessageId: String(pendingMessages.at(-1)?.id || ""), replyMessageId, kind: "reply",
            snapshot: { session: requestSession, problem, text, images, feedback, messages, context, contextKey: contextKeyRef.current,
              revisions: revisionHistoryRef.current, annotations, subject: deps.subject, question, pending: pendingMessages } } : undefined,
          timingImages: images,
          thinking: thinkingForTurn(pendingMessages),
          webSearch: searchForTurn(pendingMessages),
          teacherProfile: readTeacherProfile(deps.historyOwnerId) || undefined,
          onSearch: (update: SearchUpdate) => {
            if (!isCurrentRequest(controller, requestGeneration)) return;
            searchMetadata = mergeSearchUpdate(searchMetadata, update);
            if (!streamStarted) setThinkingPhase(update.status === "searching" ? "searching" : "reasoning");
            setMessages(current => current.map(message => message.id === assistantId ? withSearchMetadata(message, searchMetadata, update.status === "searching") : message));
          },
          // The explain page has no place for offer buttons (no free-form send): it only shows what the teacher is doing while waiting.
          onTeacherEvent: (event: TeacherStreamEvent) => {
            if (!isCurrentRequest(controller, requestGeneration)) return;
            handleTeacherStreamEvent(event, { messageId: "", setPhase: streamStarted ? undefined : setThinkingPhase });
          },
          onRecall: (update: { status: "recalling" | "done"; query?: string }) => {
            if (!isCurrentRequest(controller, requestGeneration)) return;
            if (!streamStarted) setThinkingPhase(update.status === "recalling" ? "recalling" : "reasoning");
            if (update.query) memoryRecall.push(update.query);
            if (update.query) setMessages(current => current.map(message => message.id === assistantId
              ? { ...message, memoryRecall: [...((message as { memoryRecall?: string[] }).memoryRecall || []), update.query!] } : message));
          },
          replyContext: {
            student: [studentSourceText, studentDiagramText(pendingMessages)].join("\n\n"),
            evaluation: false,
            conversationDiagramCompatibility: true,
            retained: retainedReply,
          },
          onReply: assistantId
            ? (projected: TeachingReplySnapshot, delivery?: "initial" | "delta" | "stop") => {
                if (!belongs() || requestControllerRef.current !== controller
                  || (delivery !== "stop" && !isCurrentRequest(controller, requestGeneration))) return;
                replySnapshot = projected;
                partialRepliesRef.current.set(replyMessageId, projected);
                if (delivery === "delta" && !streamStarted) {
                  streamStarted = true;
                  setThinkingPhase("composing");
                }
                setMessages((current) => current.map((message) => message.id === assistantId
                  ? { ...message, ...projected, diagrams: projected.diagrams, hasInlineDiagram: projected.hasInlineDiagram,
                      ...(delivery === "delta" ? { generationStatus: undefined } : {}) }
                  : message));
              }
            : undefined,
          onProgress: (progress: unknown) => {
            if (isCurrentRequest(controller, requestGeneration) && !streamStarted) {
              setThinkingPhase(phaseForStudyProgress(progress, { hasImages: images.length > 0 }));
            }
          },
        } as any
      );
      if (!isCurrentRequest(controller, requestGeneration)) return;
      setThinkingPhase("composing");
      if (result.usage) deps.applyUsageResult(result.usage);
      recordAnswerMemory(assistantId || replyMessageId, result.memory);
      const reply = result.reply;
      if (!reply) throw new Error(aiErrorMessage(null));
      const nextMessages: ExplainMessage[] = [
        ...pendingMessages,
        {
          id: assistantId || replyMessageId,
          role: "assistant",
          ...answerSearchMetadata(result),
          ...(memoryRecall.length ? { memoryRecall: [...memoryRecall] } : {}),
          apiContent: reply.apiContent,
          displayText: reply.displayText,
          ...(reply.diagrams ? { diagrams: reply.diagrams } : {}),
        },
      ];
      completed = nextMessages;
      if (activeRecoveryRef.current?.generationKey === generationKey) activeRecoveryRef.current.completed = true;
      partialRepliesRef.current.delete(replyMessageId);
      setMessages(nextMessages);
      setError("");
      setThinkingPhase("finalizing");
      if (!isCurrentRequest(controller, requestGeneration)) return;
      // 追问也要能"继续对话"，所以每轮追问后都跟做题一样重新写一次历史，
      // 而不是只在第一次检查完成时存一次。
      await save(nextMessages);
      releaseDeparture();
      if (isCurrentRequest(controller, requestGeneration)) followUpRetryRef.current = null;
    } catch (failure: any) {
      if (departing) return;
      if (contextGenerationRef.current !== requestGeneration || requestControllerRef.current !== controller) return;
      setFollowUpInput(controller.signal.aborted && historySupported && !completed ? "" : displayText);
      if (completed) {
        followUpRetryRef.current = { generation: requestGeneration, question: displayText, pending: pendingMessages, replyId: replyMessageId, completed, recoveryJobId };
        setError(paperExplainCopy.historyFailedResend);
        return;
      }
      const partial = partialReply(assistantId);
      setMessages(partial);
      try { await save(partial); releaseDeparture(); } catch { /* The visible partial remains unconfirmed. */ }
      if (contextGenerationRef.current !== requestGeneration || requestControllerRef.current !== controller) return;
      if (controller.signal.aborted) {
        if (historySupported && followUpRetryRef.current?.replyId === replyMessageId) followUpRetryRef.current.stopped = true;
        setError(activeRecoveryRef.current ? replyStopMessage(activeRecoveryRef.current.stopOutcome) : solveSessionCopy.stoppedKept);
        setRetryable(false);
        setErrorRefunded(false);
        return;
      }
      setError(aiErrorMessage(failure));
      setRetryable(false);
      setErrorRefunded(failure?.usageRefunded === true);
      notifyQuota(failure);
    } finally {
      if (requestControllerRef.current === controller) requestControllerRef.current = null;
      if (requestControllerRef.current === null && contextGenerationRef.current === requestGeneration) setBusy(false);
    }
  };

  const toggleSessionCompleted = () => {
    const next = !sessionCompleted;
    setSessionCompleted(next);
    if (sessionRef.current) {
      sessionRef.current.completed = next;
      void persistHistory({
        problem: problem.trim() || (images.length ? paperExplainCopy.imageProblem : paperExplainCopy.untitled),
        explanation: text,
        feedback: formatExplainFeedbackForHistory(feedback),
        rawFeedback: feedback,
        hadImage: images.length > 0,
        images,
        followUps: messages,
      });
    }
  };

  const selectImages = async (files: File[]) => {
    setImgError("");
    const remainingSlots = deps.maxImagesThisTurn - images.length;
    if (remainingSlots <= 0) {
      setImgError(solveSessionCopy.imageLimit(deps.maxImagesThisTurn));
      return;
    }
    const selectedGeneration = contextGenerationRef.current, selectedOwner = ownerRef.current;
    const current = () => selectedGeneration === contextGenerationRef.current && selectedOwner === ownerRef.current;
    const { errors, dropped, isCurrent } = await prepareImages(files, setImages, deps.maxImagesThisTurn, current);
    if (!isCurrent()) return;
    if (dropped) {
      setImgError(solveSessionCopy.imageLimitDropped(deps.maxImagesThisTurn));
    } else if (errors.length) {
      setImgError(errors[0]);
    }
  };

  /** Start a new immutable revision while preserving the current version. */
  const beginRevision = async () => {
    if (supplementing || !feedback || annotations.length === 0) return;
    const leaving = departure.beforeLeave();
    if (leaving && !await leaving) return;
    checkRetryRef.current = null;
    setCheckPreview(null);
    revisionDraftRef.current = true;
    revisionSourceRef.current = {
      problem,
      imageKey: images.map((image) => image.base64 || image.dataUrl || "").join("|"),
    };
    setSupplement("");
    setSupplementing(true);
    setSessionCompleted(false);
    setError("");
    setRetryable(false);
    setErrorRefunded(false);
    setThinkingPhase("preparing");
    setChunkProgress(null);
  };

  /** Enter a contextual check without putting the question body in the URL. */
  const prepareContext = async (next: PreparedExplainContext, contextKey = explainTargetKey(next.target)) => {
    const leaving = departure.beforeLeave();
    if (leaving && !await leaving) return;
    checkRetryRef.current = null;
    setCheckPreview(null);
    requestControllerRef.current?.abort();
    requestControllerRef.current = null;
    partialRepliesRef.current.clear();
    contextGenerationRef.current += 1;
    contextKeyRef.current = contextKey;
    contextRef.current = next;
    sessionRef.current = null;
    pendingBaseMessageIdsRef.current = null;
    resetAnnotations();
    setContext(next);
    setProblem(next.problemText || "");
    setText(next.reviewAttemptId ? next.studentExplanation || "" : next.bookEntryId ? "" : next.studentExplanation || "");
    setImages(next.images || []);
    setFeedback("");
    setMessages([]);
    setFollowUpInput("");
    setSessionCompleted(false);
    setError("");
    setRetryable(false);
    setErrorRefunded(false);
    setImgError(next.imageNotice || "");
    setBusy(false);
    setThinkingPhase("preparing");
    setChunkProgress(null);
  };

  const clearContext = async () => {
    const leaving = departure.beforeLeave();
    if (leaving && !await leaving) return;
    checkRetryRef.current = null;
    setCheckPreview(null);
    requestControllerRef.current?.abort();
    requestControllerRef.current = null;
    partialRepliesRef.current.clear();
    contextGenerationRef.current += 1;
    contextKeyRef.current = "";
    contextRef.current = null;
    resetAnnotations();
    setContext(null);
    setImgError("");
  };

  const startNewQuestion = async () => {
    const leaving = departure.beforeLeave();
    if (leaving && !await leaving) return false;
    await clearContext();
    sessionRef.current = null;
    pendingBaseMessageIdsRef.current = null;
    setProblem(""); setText(""); setImages([]); setFeedback(""); setMessages([]);
    setFollowUpInput(""); setSessionCompleted(false); setError(""); setRetryable(false);
    return true;
  };

  /** 历史记录里点"继续对话"：把那条讲题检查恢复成当前会话，接着追问。 */
  const resume = async (
    session: {
      id: string;
      createdAt: string;
      subject?: string;
      problem?: string;
      title?: string;
      explanation?: string;
      feedbackRaw?: string;
      persistedMessageImageIds?: unknown;
      contextTarget?: ExplainContextTarget;
      revisions?: unknown;
    },
    restoredMessages: any[],
  ) => {
    const leaving = departure.beforeLeave();
    if (leaving && !await leaving) return;
    const checkStopped = deps.canPersistHistory();
    checkRetryRef.current = null;
    followUpRetryRef.current = null;
    setCheckPreview(null);
    requestControllerRef.current?.abort();
    requestControllerRef.current = null;
    partialRepliesRef.current.clear();
    contextGenerationRef.current += 1;
    contextKeyRef.current = "";
    contextRef.current = null;
    resetAnnotations();
    setContext(null);
    pendingBaseMessageIdsRef.current = null;
    setBusy(false);
    setChunkProgress(null);
    setError("");
    setRetryable(false);
    setErrorRefunded(false);
    sessionRef.current = {
      id: session.id,
      createdAt: session.createdAt,
      problem: session.problem || "",
      title: session.title || "",
      persistedMessageImageIds: session.persistedMessageImageIds,
      ...(session.contextTarget ? { contextTarget: session.contextTarget } : {}),
      ...(normalizeExplainRevisions(session.revisions).length
        ? { revisions: normalizeExplainRevisions(session.revisions) }
        : {}),
      ...(restoredMessages[0]?.id && restoredMessages[1]?.id
        ? {
            baseMessageIds: [restoredMessages[0].id, restoredMessages[1].id] as [string, string],
          }
        : {}),
      completed: false,
    };
    setSessionCompleted(false);
    setProblem(session.problem || "");
    setText(session.explanation || "");
    const invalidFormat = isInvalidExplainFeedbackFormat(session.feedbackRaw);
    const partialCheck = restoredMessages[1]?.generationStatus === "incomplete" || invalidFormat;
    setFeedback(partialCheck ? "" : session.feedbackRaw || "");
    if (partialCheck) {
      setCheckPreview({ text: invalidFormat ? projectExplainStream(session.feedbackRaw || "") : restoredMessages[1]?.displayText || "", incomplete: true });
      checkRetryRef.current = {
        generation: contextGenerationRef.current, problem: session.problem || "", text: session.explanation || "",
        subject: session.subject || deps.subject, images: restoredMessages[0]?.imageObjects || [],
        userId: restoredMessages[0].id, assistantId: restoredMessages[1].id, isRevision: false, calls: new Map(),
        ...(invalidFormat ? { formatRejected: true } : {}),
      };
      setRetryable(!checkStopped); setError(invalidFormat ? explainStreamCopy.invalidFormat : explainStreamCopy.restored);
    }
    const restoredRevisions = normalizeExplainRevisions(session.revisions);
    updateRevisionHistory(restoredRevisions);
    const restoredRevision = restoredRevisions[restoredRevisions.length - 1];
    setAnnotations(restoredRevision?.annotations || []);
    setAnnotationNotice("");
    setRevisionId(restoredRevision?.id || restoredMessages[0]?.revision || "");
    revisionIdRef.current = restoredRevision?.id || restoredMessages[0]?.revision || "";
    revisionDraftRef.current = false;
    revisionSourceRef.current = {
      problem: session.problem || "",
      imageKey: (restoredMessages[0]?.imageObjects || []).map((image: CompressedStudyImage) => image.base64 || image.dataUrl || "").join("|"),
    };
    if (restoredRevision?.status === "incomplete" && restoredRevision.supplement) {
      setFeedback(restoredRevision.feedback);
      setCheckPreview(null);
      setSupplement(restoredRevision.supplement);
      setSupplementing(true);
      revisionDraftRef.current = true;
      checkRetryRef.current = {
        generation: contextGenerationRef.current, problem: session.problem || "", text: session.explanation || "",
        subject: session.subject || deps.subject, images: restoredMessages[0]?.imageObjects || [],
        userId: restoredRevision.explanationMessageId, assistantId: restoredMessages[1]?.id || makeMessageId(),
        isRevision: true, supplement: restoredRevision.supplement, calls: new Map(),
        ...(restoredRevision.retryCause === "invalid_supplement" ? { protocolRejected: true } : {}),
      };
      setRetryable(!checkStopped); setError(restoredRevision.retryCause === "invalid_supplement" ? paperExplainCopy.invalidSupplement : explainStreamCopy.restored);
    }
    setImages(restoredMessages[0]?.imageObjects || []);
    const followUpMessages = restoredMessages.slice(2).filter(message => !restoredRevisions.some(item => item.explanationMessageId === message.id));
    setMessages(
      followUpMessages.map((message) => ({
        id: message.id,
        role: message.role,
        apiContent: message.apiContent,
        displayText: message.displayText,
        ...(message.role === "assistant" && message.diagrams !== undefined ? { diagrams: persistedDiagrams(message.diagrams) } : {}),
        revision: message.revision,
        generationStatus: message.generationStatus,
      })),
    );
    setFollowUpInput("");
    const followUps = followUpMessages;
    const partial = followUps.at(-1);
    if (partial?.generationStatus === "incomplete" && followUps.at(-2)?.role === "user") {
      const question = String(followUps.at(-2)?.displayText || "");
      followUpRetryRef.current = { generation: contextGenerationRef.current, question, pending: followUps.slice(0, -1), replyId: partial.id || makeMessageId() };
      if (!checkStopped) setFollowUpInput(question);
      setError(paperExplainCopy.followUpUnfinished);
    }
    if (checkStopped && (checkRetryRef.current || followUpRetryRef.current)) {
      const lookup = {}; resumeRetryLookupRef.current = lookup;
      const selectedSession = sessionRef.current;
      const owner = ownerRef.current, generation = contextGenerationRef.current;
      const checkCandidate = checkRetryRef.current, followUpCandidate = followUpRetryRef.current;
      setRetryable(false);
      if (followUpCandidate) setFollowUpInput("");
      // A pending revision and an older partial follow-up can coexist. Each
      // candidate needs its own exact receipt; cancelling one cannot stop the other.
      const [checkStoppedRecord, followUpStoppedRecord] = await Promise.all([
        checkCandidate ? findStoppedReplyRecovery(owner, "explain", session.id,
          String(checkCandidate.userId || ""), String(checkCandidate.assistantId || "")).catch(() => undefined) : undefined,
        followUpCandidate ? findStoppedReplyRecovery(owner, "explain", session.id,
          String(followUpCandidate.pending.at(-1)?.id || ""), String(followUpCandidate.replyId || "")).catch(() => undefined) : undefined,
      ]);
      if (!mountedRef.current || ownerRef.current !== owner || sessionRef.current !== selectedSession
        || contextGenerationRef.current !== generation || resumeRetryLookupRef.current !== lookup
        || checkRetryRef.current !== checkCandidate || followUpRetryRef.current !== followUpCandidate) return;
      if (checkStoppedRecord && checkCandidate) checkCandidate.stopped = true;
      if (followUpStoppedRecord && followUpCandidate) followUpCandidate.stopped = true;
      setRetryable(Boolean(checkCandidate && !checkStoppedRecord));
      if (followUpCandidate && !followUpStoppedRecord) setFollowUpInput(current => current || followUpCandidate.question);
      // A still-retryable check owns its existing error. An older stopped
      // follow-up must not replace the new revision's recovery explanation.
      if (checkStoppedRecord || (!checkCandidate && followUpStoppedRecord)) setError(replyRecoveryCopy.stopped);
    }
    queueMicrotask(() => { void recoveryRef.current(); });
  };

  recoveryRef.current = async () => {
    const recoveryOwner = ownerRef.current;
    const selectedSession = sessionRef.current;
    const generation = contextGenerationRef.current;
    const belongs = () => mountedRef.current && ownerRef.current === recoveryOwner && sessionRef.current === selectedSession && contextGenerationRef.current === generation && !requestControllerRef.current;
    if (!deps.canPersistHistory() || !mountedRef.current || !recoveryOwner || requestControllerRef.current || recoveringRef.current || hydrationRef.current) return;
    recoveringRef.current = true;
    try {
      await retryStudyReplyCancellations(recoveryOwner, deps.accessToken, { isCurrent: () => ownerRef.current === recoveryOwner });
      if (!belongs()) return;
      const records = await listReplyRecoveries(recoveryOwner, "explain");
      if (!belongs()) return;
      const record = records.find(record => (record.state === "pending" || record.state === "complete")
        && (!sessionRef.current || record.sessionId === sessionRef.current.id));
      if (!record) return;
      const history = await readAllHistorySessionsRaw(recoveryOwner);
      if (!belongs()) return;
      if (!history.some(session => session.id === record.sessionId)) { await forgetSessionReplyRecoveries(recoveryOwner, record.sessionId); return; }
      const stored = history.find(session => session.id === record.sessionId)!;
      if (!recoveryMatchesHistory(record, stored)) { await stopReplyRecovery(recoveryOwner, record.generationKey); return; }
      const saved = record.snapshot;
      sessionRef.current = saved.session;
      contextKeyRef.current = saved.contextKey || ""; contextRef.current = saved.context || null;
      setContext(saved.context || null); setProblem(saved.problem); setText(saved.text); setImages(saved.images || []);
      setFeedback(saved.feedback || ""); setMessages(saved.messages || []); setAnnotations(saved.annotations || []);
      updateRevisionHistory(saved.revisions || []);
      if (record.kind === "explain-check") {
        checkRetryRef.current = { ...saved.run, generation, problem: saved.problem, text: saved.text,
          subject: saved.subject, images: saved.images || [], calls: new Map() };
        pendingBaseMessageIdsRef.current = { user: record.studentMessageId, assistant: record.replyMessageId };
        setSupplement(saved.supplement || ""); setSupplementing(Boolean(saved.supplementing));
        revisionSourceRef.current = { problem: saved.problem, imageKey: (saved.images || []).map((image: CompressedStudyImage) => image.base64 || image.dataUrl || "").join("|") };
      } else {
        checkRetryRef.current = null;
        followUpRetryRef.current = { generation, question: saved.question, pending: saved.pending, replyId: record.replyMessageId };
      }
      hydrationRef.current = record;
      setRecoveryVersion(value => value + 1);
    } catch (failure) { if (belongs()) setError(aiErrorMessage(failure)); }
    finally { recoveringRef.current = false; if (mountedRef.current && (ownerRef.current !== recoveryOwner || (sessionRef.current && (sessionRef.current !== selectedSession || contextGenerationRef.current !== generation)))) queueMicrotask(() => { void recoveryRef.current(); }); }
  };

  useEffect(() => {
    const record = hydrationRef.current;
    if (!record) return;
    hydrationRef.current = null;
    if (ownerRef.current !== record.ownerId || sessionRef.current?.id !== record.sessionId || requestControllerRef.current) return;
    if (record.kind === "explain-check") void checkExplain(true);
    else void followUp(record.snapshot.question, undefined, true);
  }, [recoveryVersion]);

  /** History 页面改名时，当前会话如果就是它，标题跟着改，下一次覆盖保存才不会写回旧名。 */
  const renameActiveSession = (id: string, nextTitle: string) => {
    if (sessionRef.current?.id === id) sessionRef.current.title = nextTitle;
  };

  const reviewDraft = useMemo<ExplainReviewDraft | undefined>(() => context?.reviewAttemptId ? {
    ownerId: deps.historyOwnerId || "", context, problem, text, images: images.filter(image => !isUnpreparedImage(image)), feedback, messages,
    session: sessionRef.current ? { ...sessionRef.current } : null, completed: sessionCompleted,
    wasBusy: busy, annotations, annotationNotice, revisionId, revisions: revisionHistory,
    supplement, supplementing, followUp: followUpInput,
  } : undefined, [deps.historyOwnerId, context, problem, text, images, feedback, messages, sessionCompleted, busy, annotations, annotationNotice, revisionId, revisionHistory, supplement, supplementing, followUpInput]);
  const restoreReviewDraft = (draft: ExplainReviewDraft) => {
    if (draft.ownerId !== deps.historyOwnerId || !draft.context?.reviewAttemptId || !Array.isArray(draft.images) || !Array.isArray(draft.messages)) return false;
    requestControllerRef.current?.abort(); contextGenerationRef.current += 1;
    partialRepliesRef.current.clear();
    contextKeyRef.current = explainTargetKey(draft.context.target); contextRef.current = draft.context;
    sessionRef.current = draft.session; setContext(draft.context);
    setProblem(draft.problem); setText(draft.text); setImages(draft.images);
    setFeedback(draft.feedback); setMessages(draft.messages); setSessionCompleted(draft.completed);
    setAnnotations(draft.annotations); setAnnotationNotice(draft.annotationNotice);
    setRevisionId(draft.revisionId); revisionIdRef.current = draft.revisionId; updateRevisionHistory(draft.revisions);
    revisionSourceRef.current = { problem: draft.problem, imageKey: draft.images.map(image => image.base64 || image.dataUrl || "").join("|") };
    setSupplement(draft.supplement); setSupplementing(draft.supplementing); setFollowUpInput(draft.followUp);
    setBusy(false); setCheckPreview(null); setError(draft.wasBusy ? reviewCopy.interrupted : "");
    return true;
  };

  return {
    reviewDraft, restoreReviewDraft,
    problem,
    setProblem,
    text,
    supplement, setSupplement, supplementing,
    bookEntryId: savedBookEntryId || context?.bookEntryId || "",
    markBookSaved: setSavedBookEntryId,
    problemChanged: Boolean(feedback && (revisionSourceRef.current.problem !== problem || revisionSourceRef.current.imageKey !== images.map(image => image.base64 || image.dataUrl || "").join("|"))),
    /** 当前这条会话的稳定标识；没开始会话时为空串。 */
    sessionId: sessionRef.current?.id || "",
    quoteSessionId: quoteSessionId(),
    setText,
    feedback,
    feedbackMessageId: feedbackMessageId(),
    checkPreview,
    messages,
    sessionCompleted,
    followUpInput,
    setFollowUpInput,
    busy,
    thinkingPhase,
    chunkProgress,
    error,
    images,
    setImages,
    imgError,
    retryable,
    errorRefunded,
    context,
    annotations,
    annotationNotice,
    revisionId,
    revisionHistory,
    checkExplain,
    stop,
    followUp,
    toggleSessionCompleted,
    selectImages,
    resume,
    renameActiveSession,
    prepareContext,
    clearContext,
    beginRevision,
    startNewQuestion,
  };
}
