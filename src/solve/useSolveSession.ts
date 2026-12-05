import { hasUnreadyDraftImages } from "../images/studyImagePreupload.ts";
import { useImageDraftPreparation, isUnpreparedImage } from "../images/useImageDraftPreparation.ts";
import { studyImageUploadCopy } from "../copy/studyImageUpload.ts";
import { currentSearchChoice, searchForTurn } from "../search/searchPreference.ts";
import { answerSearchMetadata, mergeSearchUpdate, withSearchMetadata, type SearchMetadata, type SearchUpdate } from "../search/searchMetadata.ts";
import { diagramCopy } from "../copy/diagram.ts";
import { studentDiagramText } from "../../shared/diagramMessage.ts";
import type { TeachingReplySnapshot } from "../../shared/teachingReply.ts";
import { formatQuotedReply, quotedReplyRequest, quotedReplySourceMatches } from "../../shared/quotedReply.ts";
import { getLocale } from "../i18n/locale.ts";
import { normalizeDiagramForbidList } from "../../shared/practiceForbid.ts";
import type { SolveReviewDraft } from "../review/reviewDrafts.ts";
import { reviewCopy } from "../copy/review.ts";
import { solvePageCopy } from '../copy/solvePage.ts';
import { redoHistoryNote, relatedRedoHistory } from './redoContext.ts';
import { restoreRedoImages } from './restoreRedoImages.ts';
import { redoImageIds } from './redoImageIds.ts';
import { useEffect, useMemo, useRef, useState } from "react";
import { recordAnswerMemory } from "../memory/recordAnswerMemory.ts";
import { teacherToolsCopy } from "../copy/teacherTools.ts";
import type { TeacherStreamEvent } from "../teacherTools/teacherTurn.ts";
import { clearTeacherTurn, handleTeacherStreamEvent } from "../teacherTools/teacherTurnStore.ts";
import { lastLearnerMessageId, withExplainCheckOnMessage } from "../teacherTools/explainOnMessage.ts";
import type { ExplainCheckEvent } from "../../shared/teacherTools.ts";
import { currentThinkingChoice, thinkingForTurn } from "../ai/thinkingPreference.ts";
import { currentSocraticTutorChoice, socraticTutorForTurn } from "../ai/socraticTutorPreference.ts";
import { AUTH_SESSION_MESSAGE } from "../auth/sessionRequest.ts";
import { aiErrorMessage, askClaude, isRetryableAiError, stopStudyReply, retryStudyReplyCancellations } from "../ai/studyApi.ts";
import { finishReplyRecovery, forgetSessionReplyRecoveries, listReplyRecoveries, recoveryMatchesHistory, stopReplyRecovery, finishDiscoveryRecoveries, saveDiscoveryQueue, getReplyRecovery, findStoppedReplyRecovery } from "../ai/replyRecoveryStorage.ts";
import { readAllHistorySessionsRaw } from "../localStudyStorage.ts";
import { replyRecoveryCopy } from "../copy/replyRecovery.ts";
import { replyStopMessage, type ReplyStopOutcome } from "../ai/replyStop.ts";
import { beginStudyTiming, timeLocalMessageSave } from "../ai/studyTiming.ts";
import { incompleteReply, requireQuestionSave, requireReplySave } from "../ai/replyLifecycle.ts";
import { checkpointReplyOnHide, ReplyDeparture } from "../ai/replyDeparture.ts";
import { historyRequestMessages } from "../ai/historyRequest.ts";
import { readStoredImage } from "../images/imageCompression.ts";
import { getWrongBookImage } from "../localStudyStorage.ts";
import { entryImageIds } from "../study/studyData.ts";
import { latestUserMessageHasImages, phaseForStudyProgress } from "../ui/statusPhrases.ts";
import { createThinkingClock } from "./thinkingProgress.ts";
import { fallbackHistoryTitle } from "../history.ts";
import { appNote } from "../../shared/appNote.ts";
import { sessionAsksSubject, redoRecallText, solveFirstTurnNote } from "./firstTurnPrompt.ts";
import { requestMessagesWithAnnotations } from "./evaluationMarker.ts";
import { isReviewConversation, reviewRequestBase } from "../reviewChat/reviewChatModel.ts";
import { choicesForReply, withTeacherChoiceChosen, type TeacherChoicePick } from "../teacherTools/storedChoices.ts";
import type { HomeworkCheckEvent, TeacherChoices } from "../../shared/teacherTools.ts";
import {
  homeworkForTurn, homeworkIssueTurn, withCurrentHomeworkChecks, withHomeworkCheckOnMessage, withHomeworkFeedback,
  withHomeworkIssueSeen, settleHomeworkCheck, homeworkCheckOf, type HomeworkIssuePick,
} from "../teacherTools/homeworkOnMessage.ts";
import { storedHomeworkCheckFrom, type StoredHomeworkCheck } from "../../shared/storedHomeworkCheck.ts";
import useHomeworkCheckJobs from "./useHomeworkCheckJobs.ts";
import { recordBatchCheckFeedback } from "./batchCheck.ts";
import type { ReviewItem } from "../../shared/reviewChat.ts";
import { withCurrentNodeAnnotations, withNodeAnnotation } from "../study/nodeAnnotation.ts";
import type { NodeAnnotationEdit } from "../../shared/nodeAnnotation.ts";
import { paperSolveCopy } from "../copy/paperSolve.ts";
import { splitQuestions } from "../lib/splitQuestions.ts";
import { makeMessageId } from "../messageId.ts";
import { openTurnOf, turnsFromMessages } from "../ui/workingLineModel.ts";
import useActiveStudyDuration, { type ActiveDurationCommit } from "./useActiveStudyDuration.ts";
import { normalizeActiveDuration } from "./activeStudyDuration.ts";
import {
  createTextQuestionQueue,
  parseQuestionExtraction,
  sourceImagesForQuestion,
} from "./questionQueue.ts";
import { PROBLEM_TRANSCRIPT_INSTRUCTION } from "./prompts.ts";
import type { QuestionQueue } from "./useQuestionQueue.ts";
import { QuestionWorkspace } from "./questionWorkspace.ts";
import { unansweredResume } from "./unansweredResume.ts";
import { solveSessionCopy } from "../copy/solveSession.ts";
import { historyCopy } from "../copy/history.ts";
import {
  addedImagesPlaceholder,
  addedImagesRequest,
  BATCH_ISSUE_FOCUS,
  imageCaptionNote,
  imageCountNote,
  imageQuestionText,
  QUESTION_IMAGE_PLACEHOLDER,
  SELECTED_QUESTION_FOCUS,
  textQuestion,
  transcribedQuestion,
} from "../ai/modelText.ts";
import { storedProblemText } from "../study/questionLabel.ts";
import { readTeacherProfile } from "../teammates/teacherProfile.ts";

/**
 * 做题页的一次会话。
 *
 * Phase 7 把这份 runtime 从 App.jsx 整体搬到 solve feature 下面：题目、图片、
 * 对话、AI 请求生命周期、重试、停止、当前错题、重做、拆题队列的协同、批量找错题
 * 的协同、会话身份都归它管。
 *
 * provider / model / prompt / 请求体 / 扣量与退量 / 错误分类一律原样保留——本阶段
 * 只换归属，不碰 AI 语义。
 *
 * 它仍然由 App 调用，也就是说生命周期跟迁移前一样：SolveRoute 卸载不会带走会话，
 * 发起请求后去别的页面再回来，对话、在途请求和重试上下文都还在。
 *
 * subject 与 activeSubject 是两件事，不能合并：subject 是顶部选择器当前选中的
 * 学科（由 App 拥有），activeSubject 是这一次对话开始那一刻锁定下来的学科，对话
 * 中途切换顶部选择器不会改变已经开始的这一轮用的提示词。
 *
 * 历史写入不在这里：会话身份（sessionRef）归本模块，真正落盘那一步通过
 * persistHistorySnapshot 注入，保持 History 那一侧的单一写入方。
 */

export type SolveHistorySession = {
  id: string;
  createdAt: string;
  problem: string;
  title: string;
  hadImage?: boolean;
  wrongBookEntryId?: string | null;
  source?: string;
  diagramForbid?: string[];
  completed?: boolean;
  activeDurationMs?: number;
  lastStoppedAt?: string;
  lastStoppedMessageId?: string | null;
  persistedMessageImageIds?: Record<string, string[]>;
};

const CONCRETE_SUBJECTS = ["math", "chemistry", "physics", "biology"] as const;
type ConcreteSubject = typeof CONCRETE_SUBJECTS[number];
const isConcreteSubject = (value: unknown): value is ConcreteSubject => CONCRETE_SUBJECTS.includes(value as ConcreteSubject);

type SolveRequestCancelReason = "user" | "switch" | "reset" | "unmount";

type SolveRequestIdentity = {
  id: number;
  ownerId: string;
  sessionId: string;
  generation: number;
  session: SolveHistorySession;
  controller: AbortController;
  cancelReason: SolveRequestCancelReason | null;
};

export interface SolveSessionDeps {
  accessToken: string;
  user: { id?: string } | null | undefined;
  refreshSession: any;
  clearSession: any;
  allFreeMode: boolean;
  isAdmin: boolean;
  applyUsageResult: (usage: unknown) => void;
  setSubscriptionNotice: (notice: string) => void;
  maxImagesThisTurn: number;
  /** 顶部选择器当前选中的学科。 */
  subject: string;
  /**
   * 两个默认值故意分开，不能合并：
   *  - defaultSolveSubject 是做题会话锁定学科（activeSubject）的初值；
   *  - defaultSubject 是历史记录和重做时缺学科的兜底。
   */
  defaultSolveSubject: string;
  defaultSubject: string;
  handleSubjectChange: (subject: string) => void;
  handleTabChange: (tab: string) => void;
  /** 当前路由 tab；活动学习时长只在 solve 页面累计。 */
  tab: string;
  /**
   * 老师窗格是否真的在屏幕上。首页上打开队友、群聊或房间时路由仍是 solve，老师窗格只是被隐藏：
   * 这时不累计学习时长，也不轮询查错任务。不传按可见处理。
   */
  teacherVisible?: boolean;
  /** 题干草稿由 StudyDataProvider 按账号持久化，这里只读写，不改存储格式。 */
  problemText: string;
  setProblemText: (value: string) => void;
  setChatInput: (value: string) => void;
  chatInput?: string;
  setClassificationEditorEntryId: (id: string | null) => void;
  setStopConfirmAction: (action: { onConfirm: () => void } | null) => void;
  historyOwnerId: string;
  historySessions: any[];
  restoreHistoryMessages: (session: any, ownerId: string, fallbackImageIds?: string[]) => Promise<any[]>;
  persistedImageStateFromSession: (session: any, fallbackImageIds?: string[]) => { persistedMessageImageIds: any };
  canPersistHistory: () => boolean;
  persistHistorySnapshot: (payload: {
    session: SolveHistorySession;
    messages: any[];
    subjectKey: string;
    ownerId?: string;
    isCurrent?: () => boolean;
    /** 只等「会话已可恢复地写下」；云同步排队、刷新本地数据等收尾改到请求发出后在后台做。 */
    deferMaintenance?: boolean;
  }) => Promise<void | boolean>;
  makeSessionId: () => string;
  questionQueue: QuestionQueue;
  /** F19: review data for each teacher turn (today's due count, or the review item on screen). Read when the turn is sent. */
  reviewTurnContext?: () => { dueReviewCount?: number; reviewItem?: ReviewItem };
}

export default function useSolveSession(deps: SolveSessionDeps) {
  // 做题对话进行中锁定的科目：对话开始后顶部切换科目不会影响这次对话用的提示词。
  const [activeSubject, setActiveSubject] = useState(deps.defaultSolveSubject);
  const [problemImages, setProblemImages] = useState<any[]>([]); // [{ dataUrl, base64, mediaType }]
  const [imgError, setImgError] = useState("");
  const [conversation, setConversation] = useState<any[]>([]);
  // "标记本题完成"标记：跟着当前会话走，开新会话/重做/切题时都要归零，
  // 不然上一题标过"完成"会串到下一题上。
  const [sessionCompleted, setSessionCompleted] = useState(false);
  const [completionPending, setCompletionPending] = useState(false);
  const [completionError, setCompletionError] = useState("");
  const completionWriteRef = useRef(false);
  const annotationWriteRef = useRef(false);
  const pageMessageWriteRef = useRef(false);
  const [chatImages, setChatImages] = useState<any[]>([]);
  const [chatImageBusy, setChatImageBusy] = useState(false);
  const [chatImgError, setChatImgError] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [solveThinkingPhase, setSolveThinkingPhase] = useState("preparing");
  // 思考进度（docs/THINKING_PROGRESS_PLAN.md）：当前这段思考从何时开始；
  // 每条回答想了几秒只留在内存里，不写进消息，所以不会保存到本地或云端。
  const [thinkingStartedAt, setThinkingStartedAt] = useState<number | null>(null);
  // The teacher's own line while it works (P6). Shown only while waiting; never stored in the reply, history or the cloud.
  const [liveStatusText, setLiveStatusText] = useState("");
  const [thinkingSecondsById, setThinkingSecondsById] = useState<Record<string, number>>({});
  // 上一轮失败后留着重发所需的一切，用户点「重新生成」不用重新打字。
  const [retryContext, setRetryContext] = useState<any>(null);
  const [apiErrorRefunded, setApiErrorRefunded] = useState(false);
  const [apiError, setApiError] = useState("");
  const [redoRecall, setRedoRecall] = useState("");
  const [activeEntryId, setActiveEntryId] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState("");
  const [savingEntry, setSavingEntry] = useState(false);
  const [lastSavedEntryId, setLastSavedEntryId] = useState<string | null>(null);
  const [activeSolveSource, setActiveSolveSource] = useState("manual");
  const questionWorkspaceRef = useRef(new QuestionWorkspace<{
    session: SolveHistorySession; conversation: any[]; images: any[]; subject: string;
    input: string; attachments: any[]; entryId: string | null; savedMsg: string;
    lastSavedEntryId: string | null; error: string; refunded: boolean; retry: any;
  }>());
  questionWorkspaceRef.current.bind(deps.historyOwnerId, deps.questionQueue.pendingQuestions);
  const questionSwitchPendingRef = useRef(false);
  const resetQuestionQueue = () => {
    void finishDiscoveryRecoveries(deps.historyOwnerId).catch(() => {});
    questionWorkspaceRef.current.bind(deps.historyOwnerId, null);
    deps.questionQueue.reset();
  };
  // Direct streams abort their provider channel; Queue tasks keep their existing
  // background lifetime. Neither path treats stopping as permission to regenerate.
  const solveRequestControllerRef = useRef<AbortController | null>(null);
  const solveRequestIdentityRef = useRef<SolveRequestIdentity | null>(null);
  const solveRequestSequenceRef = useRef(0);
  const activeRecoveryRef = useRef<{ ownerId: string; generationKey: string; sessionId: string; studentMessageId: string; replyMessageId: string; stopOutcome?: ReplyStopOutcome; completed?: true } | null>(null);
  const resumeRetryLookupRef = useRef<object | null>(null);
  const recoveryRef = useRef<() => Promise<void>>(async () => {});
  const recoveringRef = useRef(false);
  const mountedRef = useRef(true);
  const sessionGenerationRef = useRef(0);
  const redoEntryRef = useRef<{ entry: unknown; ownerId: string } | null>(null);
  const sessionRef = useRef<SolveHistorySession | null>(null);
  const pendingPracticeRef = useRef<{ stem: string; forbid: string[]; ownerId: string } | null>(null);
  const sessionOwnerRef = useRef(deps.historyOwnerId);
  const queueOwnerRef = useRef(deps.historyOwnerId);
  // Capture before effects: the owner-reset effect updates the ref, while this
  // render still contains the previous account's React queue state.
  const queueOwnerChanged = queueOwnerRef.current !== deps.historyOwnerId;
  const ownerRef = useRef(deps.historyOwnerId);
  ownerRef.current = deps.historyOwnerId;
  const prepareProblemImages = useImageDraftPreparation(deps.historyOwnerId, problemImages, String(sessionGenerationRef.current));
  const prepareChatImages = useImageDraftPreparation(deps.historyOwnerId, chatImages, String(sessionGenerationRef.current));
  const departure = useRef(new ReplyDeparture()).current;
  useEffect(() => checkpointReplyOnHide(departure), [departure]);
  const pendingSnapshotRef = useRef<(() => any[]) | null>(null);
  const releaseSolveDepartureRef = useRef<(() => void) | null>(null);

  const cancelSolveRequest = (reason: SolveRequestCancelReason) => {
    // Abort cannot protect an async local restore which has no AbortSignal;
    // the generation covers both network requests and those restores.
    sessionGenerationRef.current += 1;
    redoEntryRef.current = null;
    pendingPracticeRef.current = null;
    releaseSolveDepartureRef.current?.();
    releaseSolveDepartureRef.current = null;
    if (reason !== "unmount") pendingSnapshotRef.current = null;
    const identity = solveRequestIdentityRef.current;
    if (identity) identity.cancelReason = reason;
    identity?.controller.abort();
    solveRequestIdentityRef.current = null;
    solveRequestControllerRef.current = null;
    setAiBusy(false);
  };

  const requestBelongsToCurrentSession = (identity: SolveRequestIdentity) => (
    solveRequestIdentityRef.current === identity
    && ownerRef.current === identity.ownerId
    && sessionGenerationRef.current === identity.generation
    && sessionRef.current === identity.session
    && sessionRef.current?.id === identity.sessionId
  );

  const requestIsCurrent = (identity: SolveRequestIdentity) => (
    requestBelongsToCurrentSession(identity)
    && !identity.controller.signal.aborted
  );

  useEffect(() => { setCompletionError(""); }, [sessionRef.current?.id, deps.historyOwnerId]);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; cancelSolveRequest("unmount"); }; }, []);
  useEffect(() => {
    const recover = () => { queueMicrotask(() => { void recoveryRef.current(); }); };
    const visible = () => { if (document.visibilityState === "visible") recover(); };
    recover(); window.addEventListener("online", recover); window.addEventListener("pageshow", recover); document.addEventListener("visibilitychange", visible);
    return () => { window.removeEventListener("online", recover); window.removeEventListener("pageshow", recover); document.removeEventListener("visibilitychange", visible); };
  }, [deps.historyOwnerId]);
  useEffect(() => {
    if (sessionOwnerRef.current === deps.historyOwnerId) return;
    sessionOwnerRef.current = deps.historyOwnerId;
    queueOwnerRef.current = deps.historyOwnerId;
    deps.questionQueue.reset();
    cancelSolveRequest("switch");
    sessionRef.current = null;
    setConversation([]);
    setProblemImages([]);
    setChatImages([]);
    setActiveEntryId(null);
    setActiveSolveSource("manual");
    setSessionCompleted(false);
    setRetryContext(null);
  }, [deps.historyOwnerId]);

  // 换科目：拆题清单作废（以前由批量找错题 controller 的同一个 effect 顺手清，controller 去掉后归会话自己）。
  const questionSubjectRef = useRef(deps.subject);
  useEffect(() => {
    if (questionSubjectRef.current === deps.subject) return;
    questionSubjectRef.current = deps.subject;
    deps.questionQueue.reset();
  }, [deps.subject]);

  /** 写一次做题历史。守卫顺序跟迁移前一致：没有历史功能、或还没有会话，就什么都不写。 */
  const persistSnapshot = async (
    messages: any[],
    subjectKey: string,
    expectedSession: SolveHistorySession | null = sessionRef.current,
    expectedOwnerId = deps.historyOwnerId,
    isCurrent?: () => boolean,
    options: { deferMaintenance?: boolean } = {},
  ) => {
    if (!deps.canPersistHistory()) return;
    const session = expectedSession;
    if (!session) return;
    const expectedOwner = expectedOwnerId;
    const expectedGeneration = sessionGenerationRef.current;
    const isStillCurrent = isCurrent || (() => (
      sessionRef.current === session
      && ownerRef.current === expectedOwner
      && sessionGenerationRef.current === expectedGeneration
    ));
    if (!isStillCurrent()) return;
    return deps.persistHistorySnapshot({
      session,
      messages,
      subjectKey,
      ownerId: expectedOwner,
      isCurrent: isStillCurrent,
      ...(options.deferMaintenance ? { deferMaintenance: true } : {}),
    });
  };

  const conversationRef = useRef(conversation);
  conversationRef.current = conversation;
  const activeSubjectRef = useRef(activeSubject);
  activeSubjectRef.current = activeSubject;

  /**
   * 活动时长只更新当前会话，而且只接受单调增加的值。
   * 计时器的 cleanup 可能发生在账号切换或换题之后，所以 owner/session 两层
   * 身份检查都不能省；否则旧标签页的收尾会把时长写进新账号或新会话。
   */
  const commitActiveDuration = (payload: ActiveDurationCommit) => {
    const session = sessionRef.current;
    if (
      !session
      || session.id !== payload.sessionId
      || ownerRef.current !== payload.ownerId
    ) return;
    const nextDuration = normalizeActiveDuration(payload.activeDurationMs);
    const previousDuration = normalizeActiveDuration(session.activeDurationMs) || 0;
    let changed = false;
    if (nextDuration !== null && nextDuration > previousDuration) {
      session.activeDurationMs = nextDuration;
      changed = true;
    }
    if (payload.markStopped && !session.completed) {
      session.lastStoppedAt = new Date().toISOString();
      const turns = turnsFromMessages(conversationRef.current, "solve");
      session.lastStoppedMessageId = openTurnOf(turns)?.assistant?.id || null;
      changed = true;
    }
    if (changed && payload.persist !== false) {
      void persistSnapshot(pendingSnapshotRef.current?.() || conversationRef.current, activeSubjectRef.current);
    }
  };

  const activeDuration = useActiveStudyDuration({
    ownerId: deps.historyOwnerId,
    sessionId: sessionRef.current?.id || "",
    initialDurationMs: sessionRef.current?.activeDurationMs,
    enabled: deps.tab === "solve" && deps.teacherVisible !== false && Boolean(sessionRef.current),
    completed: sessionCompleted,
    onCommit: commitActiveDuration,
  });

  const pauseActiveStudyDuration = (markStopped = false, persist = true) =>
    activeDuration.pause(markStopped, persist);

  const resetSolve = async () => {
    const leaving = departure.beforeLeave();
    if (leaving && !await leaving) return false;
    cancelSolveRequest("reset");
    pauseActiveStudyDuration(true, !completionWriteRef.current);
    deps.setProblemText("");
    setProblemImages([]);
    setImgError("");
    setConversation([]);
    deps.setChatInput("");
    setChatImages([]);
    setChatImageBusy(false);
    setChatImgError("");
    setRetryContext(null);
    setApiErrorRefunded(false);
    setActiveSolveSource("manual");
    setRedoRecall("");
    setActiveEntryId(null);
    setApiError("");
    setSavedMsg("");
    deps.setClassificationEditorEntryId(null);
    setLastSavedEntryId(null);
    setSolveThinkingPhase("preparing");
    setThinkingStartedAt(null);
    setLiveStatusText("");
    resetQuestionQueue();
    sessionRef.current = null;
    setSessionCompleted(false);
    return true;
  };

  const startPractice = async ({ stem, forbid }: { stem: string; forbid: string[] }): Promise<boolean> => {
    const ownerId = deps.historyOwnerId;
    if (!await resetSolve() || ownerRef.current !== ownerId) return false;
    const problem = String(stem || "").trim();
    const labels = normalizeDiagramForbidList(forbid);
    pendingPracticeRef.current = labels === null ? null : { stem: problem, forbid: labels, ownerId };
    deps.setProblemText(problem);
    return true;
  };

  // 错题本 = retrieval practice，不是"回到上次聊天"：默认永远先进回忆/重做
  // 准备态（RedoPreparation），不管这道题名下有没有可续的会话。
  // 完整旧对话只作为次级操作存在（见 viewFullRedoConversation），不能替
  // 学生先做主动回忆这一步下决定，否则复习直接失效。
  const startRedoFromScratch = async (entry: any) => {
    const leaving = departure.beforeLeave();
    if (leaving && !await leaving) return;
    cancelSolveRequest("switch");
    const transitionGeneration = sessionGenerationRef.current;
    const transitionOwnerId = deps.historyOwnerId;
    setRedoRecall("");
    redoEntryRef.current = { entry, ownerId: transitionOwnerId };
    setChatImages([]);
    setChatImgError("");
    setChatImageBusy(false);
    pauseActiveStudyDuration(true, !completionWriteRef.current);
    const entrySubject = entry.subject || deps.defaultSubject;
    deps.handleTabChange("solve");
    deps.setProblemText(storedProblemText(entry.problem));
    setProblemImages([]);
    setImgError("");
    setConversation([]);
    resetQuestionQueue();
    setRetryContext(null);
    setApiErrorRefunded(false);
    setActiveEntryId(entry.id);
    setActiveSubject(entrySubject);
    deps.handleSubjectChange(entrySubject);
    setApiError("");
    setSavedMsg("");
    deps.setClassificationEditorEntryId(null);
    setLastSavedEntryId(null);
    sessionRef.current = null;
    setSessionCompleted(false);
    const labels = normalizeDiagramForbidList(entry.diagramForbid);
    pendingPracticeRef.current = labels === null ? null : {
      stem: storedProblemText(entry.problem).trim(), forbid: labels, ownerId: transitionOwnerId,
    };
    const imageIds = redoImageIds(entry, deps.historySessions, transitionOwnerId);
    if (imageIds.length > 0) {
      try {
        const restored = await restoreRedoImages(imageIds, id => getWrongBookImage(transitionOwnerId, id));
        if (sessionGenerationRef.current !== transitionGeneration || ownerRef.current !== transitionOwnerId) return;
        setProblemImages(restored.images);
        if (restored.missingCount > 0) setImgError(solveSessionCopy.imageOnOtherDevice);
      } catch {
        if (sessionGenerationRef.current !== transitionGeneration || ownerRef.current !== transitionOwnerId) return;
        setImgError(solveSessionCopy.imageOnOtherDevice);
      }
    }
  };

  // 找这道错题名下最近一次没标"完成"、也不是压缩过的云端摘要（summaryOnly
  // 那种只剩两条消息，没法真的接着聊）的历史会话——不用在 entry 上维护一个
  // 一直指向"最新一次"的字段，重做几次之后天然就是最新的那条排在最前面。
  const mostRecentResumableSession = (entryId: string) =>
    deps.historySessions
      .filter((session: any) => session.wrongBookEntryId === entryId && !session.completed && !session.summaryOnly && (session.messages?.length || 0) > 0)
      .sort((a: any, b: any) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")))[0] || null;

  const resumeRedoSession = async (entry: any, session: any) => {
    const leaving = departure.beforeLeave();
    if (leaving && !await leaving) return;
    cancelSolveRequest("switch");
    const transitionGeneration = sessionGenerationRef.current;
    const transitionOwnerId = deps.historyOwnerId;
    pauseActiveStudyDuration(true, !completionWriteRef.current);
    const entrySubject = entry.subject || session.subject || deps.defaultSubject;
    deps.handleTabChange("solve");
    deps.setProblemText(storedProblemText(entry.problem));
    setImgError("");
    resetQuestionQueue();
    setRetryContext(null);
    setApiErrorRefunded(false);
    setActiveEntryId(entry.id);
    setActiveSubject(entrySubject);
    deps.handleSubjectChange(entrySubject);
    setApiError("");
    setSavedMsg("");
    deps.setClassificationEditorEntryId(null);
    setLastSavedEntryId(null);

    const fallbackImageIds = entryImageIds(entry);
    const restoredMessages = await deps.restoreHistoryMessages(session, deps.historyOwnerId, fallbackImageIds);
    if (sessionGenerationRef.current !== transitionGeneration || ownerRef.current !== transitionOwnerId) return;
    const { persistedMessageImageIds } = deps.persistedImageStateFromSession(session, fallbackImageIds);
    const diagramForbid = normalizeDiagramForbidList(session.diagramForbid);
    sessionRef.current = {
      id: session.id,
      createdAt: session.createdAt,
      problem: session.problem,
      title: session.title,
      hadImage: session.hadImage,
      wrongBookEntryId: entry.id,
      source: diagramForbid === null ? "manual" : "generated_practice",
      ...(diagramForbid === null ? {} : { diagramForbid }),
      activeDurationMs: normalizeActiveDuration(session.activeDurationMs) || undefined,
      lastStoppedAt: session.lastStoppedAt,
      lastStoppedMessageId: session.lastStoppedMessageId || null,
      persistedMessageImageIds,
      completed: false,
    };
    setSessionCompleted(false);
    setConversation(restoredMessages);
    setProblemImages(restoredMessages[0]?.imageObjects || []);
    setActiveSolveSource(diagramForbid === null ? "manual" : "generated_practice");
  };

  const openForRedo = async (entry: any) => {
    await startRedoFromScratch(entry);
  };

  /** RedoPreparation 次级操作："查看上次完整对话"——只有点了才展示，不能替学生抢答。 */
  const hasResumableRedoSession = (entryId: string): boolean => Boolean(mostRecentResumableSession(entryId));

  const viewFullRedoConversation = async (entry: any) => {
    const resumable = mostRecentResumableSession(entry.id);
    if (!resumable) return;
    await resumeRedoSession(entry, resumable);
  };

  const handleImageSelect = async (files: File[]) => {
    setImgError("");
    resetQuestionQueue();
    const remainingSlots = deps.maxImagesThisTurn - problemImages.length;
    if (remainingSlots <= 0) {
      setImgError(solveSessionCopy.imageLimit(deps.maxImagesThisTurn));
      return;
    }
    const selectedGeneration = sessionGenerationRef.current, selectedOwner = ownerRef.current;
    const current = () => selectedGeneration === sessionGenerationRef.current && selectedOwner === ownerRef.current;
    const { errors, dropped, isCurrent } = await prepareProblemImages(files, setProblemImages, deps.maxImagesThisTurn, current);
    if (!isCurrent()) return;
    if (dropped) {
      setImgError(solveSessionCopy.imageLimitDropped(deps.maxImagesThisTurn));
    } else if (errors.length) {
      setImgError(errors[0]);
    }
  };

  const handleChatImageSelect = async (files: File[]) => {
    setChatImgError("");
    const remainingSlots = deps.maxImagesThisTurn - chatImages.length;
    if (remainingSlots <= 0) {
      setChatImgError(solveSessionCopy.imageLimit(deps.maxImagesThisTurn));
      return;
    }
    const imageGeneration = sessionGenerationRef.current;
    const imageOwner = deps.historyOwnerId;
    const current = () => imageGeneration === sessionGenerationRef.current && imageOwner === ownerRef.current;
    setChatImageBusy(true);
    try {
      const { errors, dropped } = await prepareChatImages(files, setChatImages, deps.maxImagesThisTurn, current);
      if (!current()) return;
      if (dropped) {
        setChatImgError(solveSessionCopy.imageLimitDropped(deps.maxImagesThisTurn));
      } else if (errors.length) {
        setChatImgError(errors[0]);
      }
    } finally {
      if (current()) setChatImageBusy(false);
    }
  };

  const runTurn = async (
    userText: unknown,
    isFirst: boolean,
    turnImages: any[] = [],
    firstTurnOverrides: any = {},
  ): Promise<void> => {
    if (hasUnreadyDraftImages(turnImages) || (isFirst && hasUnreadyDraftImages(firstTurnOverrides.problemImages || problemImages))) { setImgError(studyImageUploadCopy.wait); return; }
    if (completionWriteRef.current || annotationWriteRef.current || departure.saving) return;
    const timing = firstTurnOverrides.timing || beginStudyTiming();
    const normalizedUserText = String(userText || "").trim();
    const turnWebSearch = isFirst && typeof firstTurnOverrides.webSearch === "boolean"
      ? firstTurnOverrides.webSearch : currentSearchChoice();
    const turnSocraticTutor = isFirst && typeof firstTurnOverrides.socraticTutor === "boolean"
      ? firstTurnOverrides.socraticTutor : currentSocraticTutorChoice();
    if (!isFirst && !normalizedUserText && !turnImages.length) return;
    const quote: unknown = firstTurnOverrides.quote;
    let quotedDisplayText = "";
    let requestText = normalizedUserText;
    if (quote) {
      if (isFirst || aiBusy || solveRequestControllerRef.current
        || !normalizedUserText || ownerRef.current !== deps.historyOwnerId
        || sessionOwnerRef.current !== deps.historyOwnerId
        || !quotedReplySourceMatches(quote, sessionRef.current?.id || "", conversation)) return;
      quotedDisplayText = formatQuotedReply(quote, normalizedUserText, getLocale());
      requestText = quotedReplyRequest(quotedDisplayText, quote);
    }
    resumeRetryLookupRef.current = null;
    // 对话开始那一刻锁定科目：后续每一轮都用同一套提示词，不受顶部切换影响。
    const turnSubject = isFirst ? deps.subject : activeSubject;
    const turnModel = "default";
    let base: any[];
    let requestOptions: any = {};
    if (isFirst) {
      const hasProblemTextOverride = Object.prototype.hasOwnProperty.call(firstTurnOverrides, "problemText");
      const caption = String(
        hasProblemTextOverride ? firstTurnOverrides.problemText : deps.problemText
      ).trim();
      const firstProblemImages = Array.isArray(firstTurnOverrides.problemImages)
        ? firstTurnOverrides.problemImages
        : problemImages;
      const apiProblemImages = Array.isArray(firstTurnOverrides.apiProblemImages)
        ? firstTurnOverrides.apiProblemImages
        : firstProblemImages;
      const pendingPractice = pendingPracticeRef.current;
      const practice = !firstTurnOverrides.source && pendingPractice?.ownerId === deps.historyOwnerId
        && caption === pendingPractice.stem ? pendingPractice : null;
      pendingPracticeRef.current = null;
      const source = firstTurnOverrides.source === "batch_check" ? "batch_check" : practice ? "generated_practice" : "manual";
      // 重做时学生先自述记得什么、卡在哪；把它并进第一轮，AI 才知道从哪儿接上。
      const redoRecall = String(firstTurnOverrides.redoRecall || "").trim();
      const redo = Boolean(activeEntryId);
      const recallImages = redo ? turnImages.slice(0, deps.maxImagesThisTurn) : [];
      const recallNote = redoRecallText(recallImages.length ? "" : redoRecall);
      const historical = redo && redoEntryRef.current?.ownerId === deps.historyOwnerId
        ? redoHistoryNote(redoEntryRef.current.entry, deps.historySessions, deps.historyOwnerId) : "";
      // 只有「其他」学科的新会话第一轮让老师写出科目（再由客户端写回会话学科）；重做不问。
      const askSubject = turnSubject === "general" && !redo;
      const firstTurnNote = (focus = "") => solveFirstTurnNote({ focus, redo, askSubject }) + historical;
      if (
        source === "manual"
        && !redo
        && !firstTurnOverrides.skipSplit
        && firstProblemImages.length === 0
      ) {
        const questions = splitQuestions(caption);
        if (questions.length >= 2) {
          deps.questionQueue.start(createTextQuestionQueue(questions), { images: [], text: caption, ...(turnWebSearch ? { webSearch: true } : {}) });
          setApiError("");
          return;
        }
      }
      if (!firstTurnOverrides.preserveQuestionQueue) {
        resetQuestionQueue();
      }
      setActiveSubject(turnSubject);
      setActiveSolveSource(source);
      const now = new Date().toISOString();
      sessionRef.current = {
        id: firstTurnOverrides.recoverySessionId || deps.makeSessionId(),
        createdAt: now,
        // 选题说明（第 N 题以原图为准）只发给模型，不作为题目文字保存。
        problem: storedProblemText(caption) || (firstProblemImages.length ? historyCopy.imageQuestion : historyCopy.untitled),
        title: fallbackHistoryTitle(storedProblemText(caption) || (firstProblemImages.length ? historyCopy.imageQuestion : historyCopy.untitled)),
        hadImage: Boolean(firstProblemImages.length),
        wrongBookEntryId: activeEntryId || null,
        source,
        ...(practice ? { diagramForbid: [...practice.forbid] } : {}),
      };
      setSessionCompleted(false);
      // A photo with no words goes through question discovery (a list to pick from). A photo the learner wrote something with goes
      // to the teacher as an ordinary first turn: the teacher reads the words and decides (check the homework, teach one question,
      // or ask first). The words are never matched against keywords here (F20 A9).
      const allowQuestionExtraction =
        source === "manual"
        && !redo
        && !firstTurnOverrides.skipSplit
        && apiProblemImages.length > 0
        && !caption;
      let apiContent: any;
      let displayText: string;
      if (apiProblemImages.length) {
        const multiNote = imageCountNote(apiProblemImages.length);
        const batchFocusNote = firstTurnOverrides.selectedQuestion
          ? SELECTED_QUESTION_FOCUS
          : source === "batch_check"
          ? BATCH_ISSUE_FOCUS
          : "";
        apiContent = [
          ...apiProblemImages.map((image: any) => ({
            type: "image",
            source: { type: "base64", media_type: image.mediaType, data: image.base64 },
          })),
          {
            type: "text",
            text: allowQuestionExtraction
              ? `${imageCaptionNote(caption)}${appNote(PROBLEM_TRANSCRIPT_INSTRUCTION)}`
              : imageQuestionText(multiNote, caption, recallNote, firstTurnNote(batchFocusNote)),
          },
        ];
        displayText = caption || QUESTION_IMAGE_PLACEHOLDER;
        if (redoRecall && !recallImages.length) displayText = solveSessionCopy.recallDisplay(displayText, redoRecall);
      } else {
        apiContent = textQuestion(caption, recallNote, firstTurnNote());
        displayText = solveSessionCopy.questionDisplay(caption, recallImages.length ? "" : redoRecall);
      }
      const messageId = firstTurnOverrides.recoveryStudentMessageId || makeMessageId();
      base = [
        {
          id: messageId,
          // 新消息不可变；用同一个本地 id 作为内容版本，后续证据能确认它
          // 仍然指向当时发送的那条学生消息，而不是位置相同的新内容。
          revision: messageId,
          role: "user",
          apiContent,
          displayText,
          imageDataUrls: firstProblemImages.map((image: any) => image.dataUrl),
          thinking: currentThinkingChoice(),
          socraticTutor: turnSocraticTutor,
          ...(turnWebSearch ? { webSearch: true } : {}),
        },
      ];
      if (recallImages.length) {
        const recallId = makeMessageId();
        const recallText = redoRecall || solvePageCopy.recallImageOnly;
        base.push({ id: recallId, revision: recallId, role: "user", displayText: recallText,
          apiContent: [
            ...recallImages.map((image: any) => ({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } })),
            { type: "text", text: recallText + appNote("These images show the student's CURRENT handwritten redo work, not the original question or a previous answer. Read and discuss this attempt; do not assume it is correct.") },
          ], imageDataUrls: recallImages.map((image: any) => image.dataUrl), thinking: currentThinkingChoice(), socraticTutor: turnSocraticTutor, ...(turnWebSearch ? { webSearch: true } : {}) });
      }
      requestOptions = {
        allowQuestionExtraction,
        timingImages: [...apiProblemImages, ...recallImages],
        questionQueueSource: { images: [...firstProblemImages], text: caption, ...(turnWebSearch ? { webSearch: true } : {}), socraticTutor: turnSocraticTutor },
      };
    } else {
      // A first image-only history may still be awaiting question discovery.
      // Adding text must not bypass that selection boundary.
      if (retryContext?.requestOptions?.allowQuestionExtraction) {
        requestOptions = {
          ...retryContext.requestOptions,
          questionQueueSource: {
            images: [...(retryContext.requestOptions.questionQueueSource?.images || []), ...turnImages],
            text: [retryContext.requestOptions.questionQueueSource?.text, normalizedUserText].filter(Boolean).join("\n"),
            webSearch: retryContext.requestOptions.questionQueueSource?.webSearch === true,
            socraticTutor: socraticTutorForTurn(
              retryContext.base ?? conversation,
              retryContext.requestOptions.questionQueueSource?.socraticTutor,
            ),
          },
        };
      }
      const apiContent = turnImages.length
        ? [
            ...turnImages.map((image: any) => ({
              type: "image",
              source: { type: "base64", media_type: image.mediaType, data: image.base64 },
            })),
            {
              type: "text",
              text:
                requestText ||
                addedImagesRequest(turnImages.length),
            },
          ]
        : requestText;
      const messageId = makeMessageId();
      // A tapped teacher option (F19 R3): the pick is written onto the teacher message first, so it is saved with this turn.
      // A tapped flagged question of the teacher's homework list (F20 H5b) is marked as gone through in the same save.
      const choiceMarked = firstTurnOverrides.choice ? withTeacherChoiceChosen(conversation, firstTurnOverrides.choice as TeacherChoicePick) : conversation;
      const priorConversation = firstTurnOverrides.homeworkIssue ? withHomeworkIssueSeen(choiceMarked, firstTurnOverrides.homeworkIssue as HomeworkIssuePick) : choiceMarked;
      base = [
        ...priorConversation,
        {
          id: messageId,
          revision: messageId,
          role: "user",
          apiContent,
          displayText: quotedDisplayText || normalizedUserText || addedImagesPlaceholder(turnImages.length),
          imageDataUrls: turnImages.map((image: any) => image.dataUrl),
          thinking: currentThinkingChoice(),
          socraticTutor: turnSocraticTutor,
          ...(turnWebSearch ? { webSearch: true } : {}),
        },
      ];
    }
    if (!isFirst) requestOptions.timingImages = turnImages;
    requestOptions.timing = timing;
    // The learner pressed "OK" on a teacher offer: this turn carries its token (kept in requestOptions so a retry still has it).
    if (!isFirst && firstTurnOverrides.toolConsent?.token) requestOptions.toolConsent = { token: String(firstTurnOverrides.toolConsent.token) };
    // "I'll explain it" asks the teacher to check this message (F18 U6 on the home box, U9 during a review redo).
    // A photo first goes through question discovery, which never asks for it. Follow-ups only ask when the caller sets the flag.
    if (firstTurnOverrides.explainRequested === true && !requestOptions.allowQuestionExtraction) requestOptions.explainRequested = true;
    setConversation(base);
    // A consent turn is sent by a button, not from the box: whatever the learner has typed or attached stays.
    if (!firstTurnOverrides.keepDraft) {
      deps.setChatInput("");
      setChatImages([]);
      setChatImgError("");
    }
    const requestSession = sessionRef.current;
    const requestOwnerId = deps.historyOwnerId;
    const requestGeneration = sessionGenerationRef.current;
    const requestIsCurrent = () => (
      sessionRef.current === requestSession
      && ownerRef.current === requestOwnerId
      && sessionGenerationRef.current === requestGeneration
    );
    if (!requestOptions.allowQuestionExtraction) {
      await persistSnapshot(base, turnSubject, requestSession, requestOwnerId, requestIsCurrent, { deferMaintenance: true });
    }
    if (!requestIsCurrent()) return;
    await requestAssistantReply(base, turnSubject, turnModel, requestOptions);
  };

  /**
   * 用户已经确认过的题目才可以进入真正的 solve 请求。
   * 结构识别阶段不会生成 firstPrompt；这里是唯一启动逐题教学的入口。
   */
  const rememberCurrentQuestion = () => {
    const workspace = questionWorkspaceRef.current;
    const session = sessionRef.current;
    if (!workspace.activeId || !session) return;
    pauseActiveStudyDuration(true, false);
    const messages = pendingSnapshotRef.current?.() || conversationRef.current;
    // A direct text stream creates an empty assistant placeholder before the
    // first delta. It is a UI-only pending node, so an unanswered snapshot must
    // derive its resume base from the preceding user message instead of losing
    // the explicit "continue generating" affordance.
    const resumeMessages = messages.at(-1)?.role === "assistant"
      && !String(messages.at(-1)?.displayText || messages.at(-1)?.apiContent || "").trim()
      ? messages.slice(0, -1)
      : messages;
    const retry = retryContext || unansweredResume(resumeMessages, activeSubject, problemImages, session.problem, false);
    workspace.save(workspace.activeId, {
      session: { ...session }, conversation: messages, images: problemImages, subject: activeSubject,
      input: deps.chatInput || "", attachments: chatImages, entryId: activeEntryId,
      savedMsg, lastSavedEntryId, error: apiError || (retry ? solveSessionCopy.replyUnfinished : ""),
      refunded: apiErrorRefunded, retry,
    });
  };

  // Flush the departing question before invalidating its snapshot's write guard.
  // Otherwise a fast Back click can leave History with only the original image.
  const suspendQuestionForSwitch = async () => {
    if (questionSwitchPendingRef.current || completionWriteRef.current) return false;
    const leaving = departure.beforeLeave();
    if (leaving && !await leaving) return false;
    questionSwitchPendingRef.current = true;
    rememberCurrentQuestion();
    cancelSolveRequest("switch");
    const session = sessionRef.current;
    const generation = sessionGenerationRef.current;
    const owner = deps.historyOwnerId;
    const current = () => ownerRef.current === owner
      && sessionGenerationRef.current === generation && sessionRef.current === session;
    try {
      if (session && questionWorkspaceRef.current.activeId && deps.canPersistHistory()) {
        setAiBusy(true);
        await persistSnapshot(conversationRef.current, activeSubjectRef.current, session, owner, current);
      }
      return current();
    } finally {
      questionSwitchPendingRef.current = false;
      if (current()) setAiBusy(false);
    }
  };

  const startPendingQuestion = async (question: any, sourceImagesOverride?: any[], scopeOverride?: any[], timing: import("../../shared/studyTiming.ts").StudyTiming | undefined = beginStudyTiming(), webSearchOverride?: boolean, continuation?: { sessionId: string; studentMessageId: string }, socraticTutorOverride?: boolean) => {
    if (!question) return;
    const workspace = questionWorkspaceRef.current;
    workspace.bind(deps.historyOwnerId, scopeOverride || deps.questionQueue.pendingQuestions);
    if (!await suspendQuestionForSwitch()) return;
    const saved = workspace.get(question.id);
    workspace.activeId = question.id;
    if (saved) {
      sessionRef.current = { ...saved.session };
      setSessionCompleted(Boolean(saved.session.completed));
      setActiveSubject(saved.subject);
      setActiveSolveSource(saved.session.source || "manual");
      setConversation(saved.conversation);
      setProblemImages(saved.images);
      deps.setProblemText(saved.session.problem);
      deps.setChatInput(saved.input);
      setChatImages(saved.attachments);
      setChatImageBusy(false);
      setChatImgError("");
      setActiveEntryId(saved.entryId);
      setSavedMsg(saved.savedMsg);
      setLastSavedEntryId(saved.lastSavedEntryId);
      setApiError(saved.error);
      setApiErrorRefunded(saved.refunded);
      setRetryContext(saved.retry);
      return;
    }
    pendingPracticeRef.current = null;
    const sourceImages = Array.isArray(sourceImagesOverride)
      ? sourceImagesOverride
      : deps.questionQueue.source.images.length ? deps.questionQueue.source.images : problemImages;
    const displayImages = sourceImagesForQuestion(question, sourceImages);
    // A model-generated catalog/transcript is not verified source material.
    // Guided solve always receives the selected source images, even for algebra.
    const apiImages = displayImages;
    const selectedText = displayImages.length
      ? solveSessionCopy.selectedQuestionFromImage(String(question.label))
      : solveSessionCopy.selectedQuestionText(String(question.label), String(question.stem || ""));
    deps.questionQueue.markDone(question.id);
    setRedoRecall("");
    setActiveEntryId(null);
    setSavedMsg("");
    setLastSavedEntryId(null);
    deps.setClassificationEditorEntryId(null);
    deps.setProblemText(storedProblemText(selectedText));
    setProblemImages(displayImages);
    await runTurn(selectedText, true, [], {
      problemText: selectedText,
      problemImages: displayImages,
      apiProblemImages: apiImages,
      source: "manual",
      skipSplit: true,
      preserveQuestionQueue: true,
      selectedQuestion: true,
      webSearch: webSearchOverride ?? deps.questionQueue.source.webSearch ?? false,
      socraticTutor: socraticTutorOverride ?? currentSocraticTutorChoice(),
      recoverySessionId: continuation?.sessionId,
      recoveryStudentMessageId: continuation?.studentMessageId,
      timing,
    });
  };

  const handlePendingQuestionSelect = async (question: any) => {
    if (!question || aiBusy || !deps.questionQueue.selectedQuestionIds.includes(question.id)) return;
    await startPendingQuestion(question);
  };

  const handlePendingQuestionsStart = async (
    selectedIds = deps.questionQueue.selectedQuestionIds,
  ) => {
    if (aiBusy || questionSwitchPendingRef.current) return;
    const questions = deps.questionQueue.pendingQuestions || [];
    const selectedSet = new Set(
      Array.isArray(selectedIds) ? selectedIds.filter((id): id is string => typeof id === "string") : [],
    );
    const selectedQuestions = questions.filter((question) => selectedSet.has(question.id));
    if (!selectedQuestions.length) return;
    const normalizedIds = selectedQuestions.map((question) => question.id);
    deps.questionQueue.setSelectedQuestionIds(normalizedIds);
    const nextQuestion = selectedQuestions[0];
    if (nextQuestion) await startPendingQuestion(nextQuestion);
  };

  const handleTreatPendingAsSingle = async () => {
    if (aiBusy) return;
    resetQuestionQueue();
    await runTurn(null, true, [], { skipSplit: true });
  };

  /**
   * Taps a flagged question in the teacher's homework list (F20 H5b). The question goes on in THIS conversation as the learner's next
   * message: its words come from the saved list (never from what the page passes), its photos from the learner message the check read.
   * The question is marked as gone through together with that message, so a reload keeps the mark. A question that needs its photo while
   * this device no longer has it sends nothing and says so.
   */
  const handleHomeworkIssueSelect = async (pick: HomeworkIssuePick) => {
    if (!pick?.messageId || !pick.issueId || aiBusy || solveRequestControllerRef.current || annotationWriteRef.current) return;
    const turn = homeworkIssueTurn(conversationRef.current, pick, solveSessionCopy.batchIssueCaption);
    if (!turn.ok) {
      if (turn.reason === "need_original") setApiError(solveSessionCopy.needOriginalImage);
      return;
    }
    setApiError("");
    await runTurn(turn.text, false, turn.images, { homeworkIssue: pick, keepDraft: true });
  };

  /** "These were all right": reported like the old find-mistakes feedback, and remembered on the reply that holds the list. */
  const handleHomeworkFeedback = (messageId: string) => {
    const list = homeworkCheckOf(conversationRef.current.find((message: any) => message.id === messageId));
    if (list?.status !== "done" || list.feedbackGiven) return;
    const recorded = recordBatchCheckFeedback({
      subject: activeSubjectRef.current,
      imageCount: list.result.imageCount,
      issueCount: list.result.issues.length,
    });
    if (!recorded) {
      setApiError(solveSessionCopy.feedbackNotRecorded);
      return;
    }
    const next = withHomeworkFeedback(conversationRef.current, messageId);
    saveHomeworkChange(next);
  };

  /** Puts a changed conversation on screen and saves it (the check finished, or the learner gave feedback). A turn on its way keeps its own snapshot. */
  const saveHomeworkChange = (next: any[]) => {
    if (next.every((message, index) => message === conversationRef.current[index]) && next.length === conversationRef.current.length) return;
    conversationRef.current = next;
    setConversation(next);
    const messages = pendingSnapshotRef.current ? withCurrentHomeworkChecks(pendingSnapshotRef.current(), next) : next;
    void persistSnapshot(messages, activeSubjectRef.current).catch(() => {});
  };

  // A pending check (the job was not ready when the answer finished) is followed until it ends, then the reply is updated and saved.
  const homeworkJobs = useHomeworkCheckJobs({
    conversation,
    enabled: deps.tab === "solve" && deps.teacherVisible !== false && Boolean(deps.accessToken) && Boolean(deps.historyOwnerId),
    ownerId: deps.historyOwnerId,
    sessionId: sessionRef.current?.id || "",
    accessToken: deps.accessToken,
    refreshSession: deps.refreshSession,
    clearSession: deps.clearSession,
    applyUsageResult: deps.applyUsageResult,
    onSettled: (messageId, jobId, outcome) => saveHomeworkChange(settleHomeworkCheck(conversationRef.current, messageId, jobId, outcome)),
  });

  // 真正发请求的那一步单独拿出来：失败之后点「重新生成」可以拿同样的上下文
  // 再跑一次，用户不用重新打字，也不会在对话里多出一条重复的提问。
  const requestAssistantReply = async (
    base: any[],
    turnSubject: string,
    turnModel: string,
    requestOptions: any = {},
  ): Promise<void> => {
    if (annotationWriteRef.current) return;
    resumeRetryLookupRef.current = null;
    base = withCurrentHomeworkChecks(withCurrentNodeAnnotations(base, conversationRef.current), conversationRef.current);
    const timing = requestOptions.timing || beginStudyTiming();
    const controller = new AbortController();
    const requestSession = sessionRef.current;
    if (!requestSession) return;
    const requestOwnerId = deps.historyOwnerId;
    // Explicit non-persistent legacy callers retain their original transport;
    // the full app has History for every plan and always uses durable recovery.
    const persistentRequest = deps.canPersistHistory();
    const identity: SolveRequestIdentity = {
      id: solveRequestSequenceRef.current + 1,
      ownerId: requestOwnerId,
      sessionId: requestSession.id,
      generation: sessionGenerationRef.current,
      session: requestSession,
      controller,
      cancelReason: null,
    };
    const generationKey = `${requestSession.id}:${base.at(-1)?.id}`;
    solveRequestSequenceRef.current = identity.id;
    solveRequestIdentityRef.current = identity;
    solveRequestControllerRef.current = controller;
    setAiBusy(true);
    setApiError("");
    setApiErrorRefunded(false);
    let assistantId = "";
    const replyMessageId = requestOptions.replyMessageId || makeMessageId();
    activeRecoveryRef.current = persistentRequest ? { ownerId: requestOwnerId, generationKey, sessionId: requestSession.id, studentMessageId: String(base.at(-1)?.id || ""), replyMessageId } : null;
    requestOptions = { ...requestOptions, replyMessageId };
    const retainedMessage = conversationRef.current.find((message: any) => message.id === replyMessageId);
    const retainedReply: TeachingReplySnapshot = {
      apiContent: retainedMessage?.displayText || "",
      displayText: retainedMessage?.displayText || "",
      ...(retainedMessage?.diagrams ? { diagrams: retainedMessage.diagrams } : {}),
    };
    let replySnapshot = retainedReply;
    // 会话的第一条学生消息带了科目指令（它每一轮都会随历史重发）：每一轮都要隐藏并解析回复里的「科目：…」行，
    // 学生任何时候都不该看到它。写回会话学科是另一件事：只在会话学科仍是 general 时发生（见下面 reply.subject）。
    const detectSubject = sessionAsksSubject(base);
    let searchMetadata: SearchMetadata = {};
    // What memory searches looked up; kept on the finished reply too (shown above it on this visit).
    const memoryRecall: string[] = [];
    // The teacher's tappable options from this turn's `choices` event: stored on the finished reply (F19 R3).
    let turnChoices: TeacherChoices | null = null;
    // The last homework check event of this turn that is worth keeping (never `running`); the final result may say it again (F20 H5b).
    let turnHomework: StoredHomeworkCheck | null = null;
    let completed: any[] | null = null;
    let recoveryJobId: string | undefined;
    let departing = false;
    let saving: Promise<unknown> | null = null;
    const partialReply = (id: string) => {
      const partial = incompleteReply(base, id, "");
      // A stopped or failed turn keeps what the teacher had already put on the reply: the homework check and the offered
      // choices, the same way a finished reply stores them.
      if (id) Object.assign(partial[partial.length - 1], replySnapshot, searchMetadata, homeworkForTurn(turnHomework, undefined), choicesForReply(turnChoices));
      // A pending check that finished while this turn was on its way must not be undone by the older base either.
      return withCurrentHomeworkChecks(partial, conversationRef.current);
    };
    const snapshot = () => completed || partialReply(assistantId || replyMessageId);
    // Structured extraction is a Queue result, not a partially visible reply.
    // It must never acquire a conversation departure checkpoint.
    if (!requestOptions.allowQuestionExtraction) pendingSnapshotRef.current = snapshot;
    const clearDeparture = requestOptions.allowQuestionExtraction ? () => {} : departure.register(async () => {
      departing = true;
      controller.abort();
      const next = snapshot();
      conversationRef.current = next;
      setConversation(next);
      setApiError(completed ? solveSessionCopy.keptSaving : solveSessionCopy.stoppedKept);
      setRetryContext(completed ? null : { base, turnSubject, turnModel, requestOptions });
      setAiBusy(true);
      try {
        await (saving || save(next));
        releaseDeparture();
        if (completed && requestBelongsToCurrentSession(identity)) setApiError("");
        return requestBelongsToCurrentSession(identity);
      } catch {
        if (requestBelongsToCurrentSession(identity)) {
          setApiError(solveSessionCopy.saveFailedNoSwitch);
          setRetryContext({ save: async () => { await save(next); releaseDeparture(); }, isCurrent: () => requestBelongsToCurrentSession(identity) });
        }
        return false;
      } finally { if (requestBelongsToCurrentSession(identity)) setAiBusy(false); }
    }, async () => { if (!requestBelongsToCurrentSession(identity)) return false; await (saving || save(snapshot())); return requestBelongsToCurrentSession(identity); });
    releaseSolveDepartureRef.current = clearDeparture;
    const releaseDeparture = () => {
      clearDeparture();
      if (releaseSolveDepartureRef.current === clearDeparture) releaseSolveDepartureRef.current = null;
      if (pendingSnapshotRef.current === snapshot) pendingSnapshotRef.current = null;
    };
    const save = (messages: any[]) => {
      const pending = timeLocalMessageSave(replyMessageId, () => requireReplySave(() => persistSnapshot(
        withCurrentHomeworkChecks(withCurrentNodeAnnotations(messages, conversationRef.current), conversationRef.current), turnSubject, requestSession, requestOwnerId, () => requestBelongsToCurrentSession(identity),
      ))).then(async saved => { if (persistentRequest && completed && messages === completed) await finishReplyRecovery(requestOwnerId, generationKey, recoveryJobId); return saved; });
      saving = pending;
      void pending.finally(() => { if (saving === pending) saving = null; }).catch(() => {});
      return pending;
    };
    try {
      // canonical 的 base（完整对话，来自 History 恢复或本次持续追问）永远
      // 完整保留在 conversation/History 里；这里发给 provider 的只是按 token
      // 预算截取的最近一段，历史窗口不会因为一条会话被恢复、继续追问几十轮
      // 就无限增长（P3：canonical history 与 model context 分离）。
      // Long conversations send the first question, a summary of the older turns and the recent turns (task B).
      // Review messages the page put into the conversation (F19 R2) are page bookkeeping: cards and summary lines are left out,
      // a wrong question goes as the problem the learner is answering (reviewChatModel.ts).
      const modelBase = reviewRequestBase(base);
      const apiMessages = await historyRequestMessages({
        messages: requestMessagesWithAnnotations(modelBase) as any, ids: modelBase.map((message: any) => String(message.id || "")),
        ownerId: requestOwnerId || "", sessionId: String(requestSession.id || ""), mode: "solve",
        auth: { accessToken: deps.accessToken, getSession: deps.refreshSession, signal: controller.signal },
        onUsage: deps.applyUsageResult,
      });
      if (!requestIsCurrent(identity)) return;
      // This message only: an image sent earlier in the conversation does not make every later wait say "reading".
      const hasImages = latestUserMessageHasImages(apiMessages as any[]);
      assistantId = requestOptions.allowQuestionExtraction ? "" : replyMessageId;
      clearTeacherTurn(assistantId);
      let streamStarted = false;
      const thinkingClock = createThinkingClock();
      setThinkingStartedAt(null);
      setLiveStatusText("");
      if (assistantId) {
        setConversation([
          ...base,
          {
            id: assistantId,
            role: "assistant",
            ...retainedReply, ...searchMetadata,
            ...(retainedReply.displayText || retainedReply.diagrams?.length ? { generationStatus: "incomplete" } : {}),
            imageDataUrls: [],
          },
        ]);
      }
      setSolveThinkingPhase(requestOptions.allowQuestionExtraction ? "discovering" : hasImages ? "reading" : "reasoning");
      await requireQuestionSave(() => save(snapshot()));
      if (!requestIsCurrent(identity)) return;
      const reviewContext = requestOptions.allowQuestionExtraction ? {} : deps.reviewTurnContext?.() || {};
      const result = await askClaude(
        apiMessages as any,
        turnSubject,
        "solve",
        deps.accessToken,
        deps.allFreeMode ? "default" : turnModel,
        {
          getSession: deps.refreshSession,
          onAuthRetry: () => setApiError(AUTH_SESSION_MESSAGE),
          onAuthFailure: deps.clearSession,
          signal: controller.signal,
          timing,
          timingMessageId: requestOptions.allowQuestionExtraction ? undefined : replyMessageId,
          generationKey,
          retryFailed: requestOptions.retryFailed === true,
          onRecoveryJob: (jobId: string) => { recoveryJobId = jobId; },
          recovery: persistentRequest ? { ownerId: requestOwnerId, sessionId: requestSession.id, studentMessageId: String(base.at(-1)?.id || ""), replyMessageId,
            kind: requestOptions.allowQuestionExtraction ? "discovery" : "reply",
            snapshot: { session: requestSession, base, subject: turnSubject, model: turnModel,
              requestOptions: { replyMessageId, allowQuestionExtraction: requestOptions.allowQuestionExtraction,
                ...(requestOptions.explainRequested === true ? { explainRequested: true } : {}),
                questionQueueSource: requestOptions.questionQueueSource, timingImages: requestOptions.timingImages } } } : undefined,
          timingImages: requestOptions.timingImages,
          phase: requestOptions.allowQuestionExtraction ? "question_extraction" : undefined,
          thinking: thinkingForTurn(base),
          webSearch: !requestOptions.allowQuestionExtraction && searchForTurn(base),
          socraticTutor: !requestOptions.allowQuestionExtraction && socraticTutorForTurn(base),
          teacherProfile: requestOptions.allowQuestionExtraction ? undefined : readTeacherProfile(requestOwnerId) || undefined,
          // F19: today's due count, or the review item on screen while a review runs in this conversation.
          dueReviewCount: reviewContext.dueReviewCount,
          reviewItem: reviewContext.reviewItem,
          onSearch: (update: SearchUpdate) => {
            if (!requestIsCurrent(identity) || requestOptions.allowQuestionExtraction) return;
            searchMetadata = mergeSearchUpdate(searchMetadata, update);
            if (!streamStarted) setSolveThinkingPhase(update.status === "searching" ? "searching" : "reasoning");
            setConversation((messages: any[]) => messages.map(message => message.id === assistantId ? withSearchMetadata(message, searchMetadata, update.status === "searching") : message));
          },
          toolConsent: requestOptions.allowQuestionExtraction ? undefined : requestOptions.toolConsent,
          explainRequested: !requestOptions.allowQuestionExtraction && requestOptions.explainRequested === true,
          // The teacher's explanation check: its notes go on the learner message this reply answers, in the screen and in what is saved.
          onExplainCheck: (check: ExplainCheckEvent) => {
            if (!requestIsCurrent(identity) || requestOptions.allowQuestionExtraction) return;
            const studentId = lastLearnerMessageId(base);
            if (!studentId) return;
            base = withExplainCheckOnMessage(base, studentId, check);
            setConversation((messages: any[]) => withExplainCheckOnMessage(messages, studentId, check));
          },
          // The teacher's homework check (F20 H5b): "running" is only a status line under the reply; a pending job, the whole list or a
          // failure is put on the reply and also remembered here, in case the final result does not say it again.
          onHomeworkCheck: (event: HomeworkCheckEvent) => {
            if (!requestIsCurrent(identity) || requestOptions.allowQuestionExtraction || !assistantId) return;
            const kept = storedHomeworkCheckFrom(event);
            if (kept) turnHomework = homeworkForTurn(turnHomework, kept).homeworkCheck ?? null;
            setConversation((messages: any[]) => withHomeworkCheckOnMessage(messages, assistantId, event));
          },
          // The teacher using a tool, offering a costly action or pointing to a next step: a status line, then buttons under the reply.
          onTeacherEvent: (event: TeacherStreamEvent) => {
            if (!requestIsCurrent(identity) || requestOptions.allowQuestionExtraction) return;
            if (event.event === "choices" && assistantId) turnChoices = event.data;
            handleTeacherStreamEvent(event, { messageId: assistantId, setPhase: streamStarted ? undefined : setSolveThinkingPhase });
          },
          // Memory searches: "recalling…" while one runs, then what was looked up above the reply.
          onRecall: (update: { status: "recalling" | "done"; query?: string }) => {
            if (!requestIsCurrent(identity) || requestOptions.allowQuestionExtraction) return;
            if (!streamStarted) setSolveThinkingPhase(update.status === "recalling" ? "recalling" : "reasoning");
            if (update.query) memoryRecall.push(update.query);
            if (update.query) setConversation((messages: any[]) => messages.map(message => message.id === assistantId
              ? { ...message, memoryRecall: [...(message.memoryRecall || []), update.query] } : message));
          },
          diagramForbid: requestSession.diagramForbid,
          replyContext: requestOptions.allowQuestionExtraction ? undefined : {
            ...(detectSubject ? { detectSubject: true as const } : {}),
            student: studentDiagramText(base),
            forbid: requestSession.diagramForbid,
            expectedTargetMessageId: [...base].reverse().find((message: any) => message.role === "user")?.id,
            evaluation: true,
            retained: retainedReply,
          },
          onStatus: assistantId
            ? (text: string) => {
                if (requestIsCurrent(identity) && !streamStarted) setLiveStatusText(text);
              }
            : undefined,
          onThinking: assistantId
            ? () => {
                if (!requestIsCurrent(identity)) return;
                const startedAt = thinkingClock.start();
                // 回答已经开始显示后（记忆工具续写）再想，只累加时长，不再切回等待行。
                if (startedAt !== null && !streamStarted) setThinkingStartedAt(startedAt);
              }
            : undefined,
          onReply: assistantId
            ? (projected: TeachingReplySnapshot, delivery?: "initial" | "delta" | "stop") => {
                // Abort publishes its safe stop snapshot synchronously, before
                // the departure checkpoint is saved. Session ownership still applies.
                if (!requestBelongsToCurrentSession(identity)
                  || (delivery !== "stop" && !requestIsCurrent(identity))) return;
                replySnapshot = projected;
                if (delivery === "delta") {
                  const thoughtSeconds = thinkingClock.end();
                  if (thoughtSeconds !== null) {
                    setThinkingStartedAt(null);
                    setThinkingSecondsById((current) => ({ ...current, [assistantId]: thoughtSeconds }));
                  }
                  if (!streamStarted) {
                    streamStarted = true;
                    setLiveStatusText("");
                    setSolveThinkingPhase("composing");
                  }
                }
                setConversation((current: any[]) => current.map((message: any) => message.id === assistantId
                  ? { ...message, ...projected, diagrams: projected.diagrams,
                      ...(delivery === "delta" ? { generationStatus: undefined } : {}) }
                  : message));
              }
            : undefined,
          onProgress: (progress: any) => {
            if (requestIsCurrent(identity) && !streamStarted) {
              setSolveThinkingPhase(requestOptions.allowQuestionExtraction && progress !== "waiting_for_previous"
                ? "discovering" : phaseForStudyProgress(progress, { hasImages }));
            }
          },
        }
      ) as any;
      if (!requestIsCurrent(identity)) return;
      setSolveThinkingPhase(requestOptions.allowQuestionExtraction ? "discovering" : "composing");
      if (result.usage) deps.applyUsageResult(result.usage);
      if (!requestOptions.allowQuestionExtraction) {
        recordAnswerMemory(assistantId || replyMessageId, result.memory);
      }
      if (requestOptions.allowQuestionExtraction) {
        const extractedQuestions = parseQuestionExtraction(
          result.text,
          requestOptions.questionQueueSource?.images?.length || 1
        );
        if (!requestIsCurrent(identity)) return;
        if (!extractedQuestions.found || extractedQuestions.parseFailed || !extractedQuestions.questions.length) {
          throw new Error(solveSessionCopy.discoveryIncomplete);
        }
        timing?.mark("extraction_complete");
        deps.questionQueue.start(extractedQuestions.questions, {
          images: requestOptions.questionQueueSource?.images || [],
          text: requestOptions.questionQueueSource?.text || "",
          ...(requestOptions.questionQueueSource?.webSearch ? { webSearch: true } : {}),
        });
        if (requestOptions.recoveryQueue) {
          deps.questionQueue.setSelectedQuestionIds(requestOptions.recoveryQueue.selectedIds || []);
          for (const id of requestOptions.recoveryQueue.doneIds || []) deps.questionQueue.markDone(id);
        }
        deps.setProblemText(requestOptions.questionQueueSource?.text || "");
        setProblemImages(requestOptions.questionQueueSource?.images || []);
        setConversation([]);
        setApiError("");
        setRetryContext(null);
        pauseActiveStudyDuration(false, !completionWriteRef.current);
        sessionRef.current = null;
        setSessionCompleted(false);
        if (extractedQuestions.questions.length === 1) {
          const [question] = extractedQuestions.questions;
          deps.questionQueue.setSelectedQuestionIds([question.id]);
          const continuation = { sessionId: `session-follow-${requestSession.id}`, studentMessageId: `msg-follow-${requestSession.id}` };
          await startPendingQuestion(question, requestOptions.questionQueueSource?.images || [], extractedQuestions.questions, timing?.fork(), requestOptions.questionQueueSource?.webSearch === true, continuation, socraticTutorForTurn(base, requestOptions.questionQueueSource?.socraticTutor));
          // Keep discovery until its successor has a durable identity. A hard
          // reload between the two admissions recreates the SAME successor IDs.
          if (persistentRequest && await getReplyRecovery(requestOwnerId, `${continuation.sessionId}:${continuation.studentMessageId}`)) await finishReplyRecovery(requestOwnerId, generationKey, recoveryJobId);
        }
        return;
      }
      const reply = result.reply;
      const { transcript, hasFigure, replyKind, evaluation } = reply;
      if (!requestIsCurrent(identity)) return;
      // 模型偶尔只输出标题行或节点标记、没有正文：不能把一条空回复当成这一轮的回答存下来。
      if (!reply.hasVisibleAnswer) throw new Error(paperSolveCopy.emptyReply);
      // 标题要求只随每道题的第一条消息发出；后续轮次模型偶尔也会写标题行，不能拿它改掉历史标题。
      if (reply.title && base.filter((message: any) => message.role === "user").length === 1) {
        requestSession.title = reply.title;
      }
      // 「其他」会话的第一轮：老师写出了具体学科，会话学科改成它（之后的轮次、存错题、卡片、历史分组都用它）。
      // general 或没写科目行就保持不变；只有带了科目指令（detectSubject）的会话才会有 reply.subject。
      // 第一轮被停止或失败、科目没写回时，后续第一次成功的回复里有合法科目、且会话仍是 general，同样写回；
      // 但前面已经有一条完整回复（老师那次答了「其他」或没写）就不再改：科目由第一条成功的回复定。
      const answeredBefore = base.some((message: any) => message.role === "assistant" && message.generationStatus !== "incomplete" && String(message.displayText || "").trim());
      if (detectSubject && turnSubject === "general" && !answeredBefore && isConcreteSubject(reply.subject)) {
        turnSubject = reply.subject;
        activeSubjectRef.current = reply.subject;
        setActiveSubject(reply.subject);
      }
      // Guided solve keeps original images on every turn. Automatic transcription
      // must never replace the evidence (including legacy replies with these tags).
      // Keep the existing batch-check handoff behavior outside this change.
      let settledBase = base;
      if (requestSession.source === "batch_check" && transcript && !hasFigure) {
        settledBase = base.map((message: any, index: number) => (
          index === 0 && Array.isArray(message.apiContent)
            ? {
                ...message,
                apiContent: transcribedQuestion(transcript),
                transcript,
              }
            : message
        ));
      }
      // A pending check may have finished while this turn was on its way: neither the older messages nor this turn's own reply
      // (it carries the check as it was when the stream ended, often still pending) may undo that.
      const nextConversation = withCurrentHomeworkChecks([
        ...settledBase,
        {
          id: assistantId || replyMessageId,
          role: "assistant",
          ...answerSearchMetadata(result),
          ...(memoryRecall.length ? { memoryRecall: [...memoryRecall] } : {}),
          apiContent: reply.apiContent,
          displayText: reply.displayText,
          ...(reply.diagrams ? { diagrams: reply.diagrams } : {}),
          imageDataUrls: [],
          replyKind,
          ...(evaluation ? { evaluation } : {}),
          ...choicesForReply(turnChoices),
          ...homeworkForTurn(turnHomework, result.homeworkCheck),
        },
      ], conversationRef.current);
      if (!requestIsCurrent(identity)) return;
      completed = nextConversation;
      if (activeRecoveryRef.current?.generationKey === generationKey) activeRecoveryRef.current.completed = true;
      conversationRef.current = nextConversation;
      setConversation(nextConversation);
      setApiError("");
      setRetryContext(null);
      setSolveThinkingPhase("finalizing");
      // 回复已经拿到了：等待状态到此结束。下面只是把这一轮落盘，
      // 再继续显示状态词就是在描述一件没发生的事。
      setAiBusy(false);
      await save(nextConversation);
      releaseDeparture();
    } catch (e: any) {
      if (departing) return;
      if (!requestBelongsToCurrentSession(identity)) return;
      if (completed) {
        setApiError(solveSessionCopy.keptHistoryFailed);
        setRetryContext({ save: async () => { await save(completed!); releaseDeparture(); }, isCurrent: () => requestBelongsToCurrentSession(identity) });
        return;
      }
      if (controller.signal.aborted) {
        const stillCurrent = requestBelongsToCurrentSession(identity);
        if (!stillCurrent || identity.cancelReason !== "user") return;
        const partial = partialReply(assistantId);
        conversationRef.current = partial;
        setConversation(partial);
        setApiError(persistentRequest ? replyStopMessage(activeRecoveryRef.current?.stopOutcome) : solveSessionCopy.stoppedKept);
        setRetryContext(persistentRequest ? null : { base, turnSubject, turnModel, requestOptions });
        if (assistantId) { try { await save(partial); releaseDeparture(); } catch { /* Partial remains visible, not confirmed saved. */ } }
        return;
      }
      if (!requestIsCurrent(identity)) return;
      const partial = partialReply(assistantId);
      conversationRef.current = partial;
      if (assistantId) setConversation(partial);
      setApiError(aiErrorMessage(e));
      setApiErrorRefunded(e?.usageRefunded === true);
      // 重试有意义才留重试上下文；额度用完、模型没权限这类留了也只是让用户
      // 白点一次。
      setRetryContext(isRetryableAiError(e) ? { base, turnSubject, turnModel, requestOptions } : null);
      // 预支额度用完但订单还在核对中，不能提示成"额度不足，请充值"——用户已经
      // 付过钱了，不需要（也不应该）再引导去升级方案。
      if (e?.reason === "quota_exhausted" || e?.reason === "advance_pending_exhausted") {
        deps.setSubscriptionNotice(
          e.reason === "advance_pending_exhausted"
            ? solveSessionCopy.advanceUsedUp
            : solveSessionCopy.periodUsedUp
        );
      }
      if (assistantId) { try { await save(partial); releaseDeparture(); } catch { /* Preserve partial; no model retry for a save error. */ } }
    } finally {
      /*
        只有"这一轮还是当前那一轮"时才清理状态。
        回复到达后我们已经提前 setAiBusy(false) 让用户可以接着发下一轮，
        而历史落盘还在跑；如果这里无条件再清一次，旧请求的收尾就会把
        **新请求**的 busy 清掉，按钮和等待提示会提前消失。
      */
      if (solveRequestControllerRef.current === controller) {
        solveRequestControllerRef.current = null;
        setAiBusy(false);
      }
    }
  };

  // Stop preserves partial history. Queue may continue in the background;
  // direct streaming requests cancellation, with usage handled by the server.
  const stopSolveGeneration = () => {
    const run = () => {
      const recovery = activeRecoveryRef.current;
      if (recovery?.completed) return; // A completed reply can still need a local save.
      const selectedSession = sessionRef.current;
      const generation = sessionGenerationRef.current;
      const currentStop = () => mountedRef.current && ownerRef.current === recovery?.ownerId && activeRecoveryRef.current === recovery
        && sessionRef.current === selectedSession && sessionGenerationRef.current === generation;
      if (recovery) {
        recovery.stopOutcome = "pending";
        setRetryContext((current: any) => current?.save && current.isCurrent?.() ? current : null);
        void stopStudyReply(recovery.ownerId, recovery.generationKey, deps.accessToken, { cancelMode: "solve", recovery: { ...recovery, kind: "reply", snapshot: {} }, isCurrent: () => ownerRef.current === recovery.ownerId }).then(receipt => {
          recovery.stopOutcome = receipt?.providerStartedAt ? "started" : "queued";
          if (currentStop()) setApiError(replyStopMessage(recovery.stopOutcome));
        }).catch(() => { if (currentStop()) setApiError(replyStopMessage(recovery.stopOutcome)); });
      }
      const identity = solveRequestIdentityRef.current;
      if (identity) {
        identity.cancelReason = "user";
        identity.controller.abort();
        return;
      }
      solveRequestControllerRef.current?.abort();
    };
    if (!deps.allFreeMode && !deps.isAdmin) {
      deps.setStopConfirmAction({ onConfirm: run });
      return;
    }
    run();
  };

  const retryAssistantReply = async () => {
    if (!retryContext || aiBusy || annotationWriteRef.current || departure.saving) return;
    if (retryContext.save) {
      setAiBusy(true);
      try {
        await retryContext.save();
        if (retryContext.isCurrent()) { setRetryContext(null); setApiError(""); }
      } catch {
        if (retryContext.isCurrent()) setApiError(solveSessionCopy.historyStillUnsaved);
      } finally { if (retryContext.isCurrent()) setAiBusy(false); }
      return;
    }
    await requestAssistantReply(
      retryContext.base,
      retryContext.turnSubject,
      retryContext.turnModel,
      { ...retryContext.requestOptions, timing: beginStudyTiming(), retryFailed: true }
    );
  };

  // Ending is an explicit lifecycle action, independent from mastery or SM-2.
  // Persist before showing the receipt; a failed write leaves the current view retryable.
  const toggleSessionCompleted = async (): Promise<boolean> => {
    const session = sessionRef.current;
    if (!session || aiBusy || solveRequestControllerRef.current || completionWriteRef.current || annotationWriteRef.current) return false;
    const ownerId = deps.historyOwnerId;
    const isCurrentCompletion = () => sessionRef.current === session && ownerRef.current === ownerId;
    const next = !session.completed;
    completionWriteRef.current = true;
    setCompletionPending(true);
    setCompletionError("");
    try {
      // 将最后一小段活动时长并入同一次 completed 写入，避免一个旧的后台
      // 时长快照在完成写入之后反过来覆盖 completed=true。
      pauseActiveStudyDuration(false, false);
      if (deps.canPersistHistory()) {
        const result = await deps.persistHistorySnapshot({
          session: { ...session, completed: next },
          messages: conversation,
          subjectKey: activeSubject,
          ownerId,
          isCurrent: isCurrentCompletion,
        });
        if (result === false) throw new Error("completion_not_saved");
      }
      if (!isCurrentCompletion()) return false;
      session.completed = next;
      setSessionCompleted(next);
      return true;
    } catch {
      if (isCurrentCompletion()) {
        setCompletionError(solveSessionCopy.completionFailed);
      }
      return false;
    } finally {
      completionWriteRef.current = false;
      setCompletionPending(false);
    }
  };

  /** 历史记录里点"继续对话"：把那条做题会话恢复成当前这一条。 */
  const resumeHistorySession = async (session: any, restoredMessages: any[], persistedMessageImageIds: any) => {
    const leaving = departure.beforeLeave();
    if (leaving && !await leaving) return;
    /*
      切到另一条会话前必须中止在途请求。
      否则旧请求返回后会走成功路径把 `setConversation(nextConversation)` 写进
      **刚恢复的那条会话**：界面上是新会话，内容却是上一题的回复，而且还会被
      当成新会话的内容持久化。聊天页（useChatThread.resume）一直有这一步，
      做题页漏了。finally 里的身份判断挡不住这个 —— 它只保护收尾状态，
      成功路径的写入没有任何身份校验。
    */
    cancelSolveRequest("switch");
    pauseActiveStudyDuration(true, !completionWriteRef.current);

    deps.setProblemText(session.problem || "");
    setImgError("");
    resetQuestionQueue();
    setRetryContext(null);
    setApiErrorRefunded(false);
    setApiError("");
    setSavedMsg("");
    deps.setClassificationEditorEntryId(null);
    setLastSavedEntryId(null);
    setActiveEntryId(session.wrongBookEntryId || null);
    const diagramForbid = normalizeDiagramForbidList(session.diagramForbid);
    sessionRef.current = {
      id: session.id,
      createdAt: session.createdAt,
      problem: session.problem,
      title: session.title,
      hadImage: session.hadImage,
      wrongBookEntryId: session.wrongBookEntryId || null,
      source: diagramForbid === null ? "manual" : "generated_practice",
      ...(diagramForbid === null ? {} : { diagramForbid }),
      activeDurationMs: normalizeActiveDuration(session.activeDurationMs) || undefined,
      lastStoppedAt: session.lastStoppedAt,
      lastStoppedMessageId: session.lastStoppedMessageId || null,
      persistedMessageImageIds,
      completed: false,
    };
    setSessionCompleted(false);
    setConversation(restoredMessages);
    setProblemImages(restoredMessages[0]?.imageObjects || []);
    const restoredSubject = session.subject || deps.defaultSubject;
    const restoredImages = restoredMessages[0]?.imageObjects || [];
    setActiveSubject(restoredSubject);
    setActiveSolveSource(diagramForbid === null ? "manual" : "generated_practice");
    setChatImages([]);
    setChatImageBusy(false);
    setChatImgError("");
    deps.setChatInput("");
    const missingOriginal = session.hadImage && !restoredImages.length
      && !restoredMessages.some((message) => message.role === "assistant");
    const pending = missingOriginal ? null : unansweredResume(restoredMessages, restoredSubject, restoredImages, session.problem || "", true);
    const checkStopped = pending && deps.canPersistHistory();
    setRetryContext(checkStopped ? null : pending);
    if (pending) setApiError(solveSessionCopy.pendingHistory);
    if (missingOriginal) setApiError(solveSessionCopy.missingOriginal);
    if (pending && checkStopped) {
      const lookup = {}; resumeRetryLookupRef.current = lookup;
      const selectedSession = sessionRef.current;
      const owner = ownerRef.current, generation = sessionGenerationRef.current;
      let stopped;
      try {
        stopped = await findStoppedReplyRecovery(owner, "solve", session.id,
          String(pending.base.at(-1)?.id || ""), String(pending.requestOptions.replyMessageId || ""));
      } catch { /* Unknown storage is not evidence that this turn was stopped. */ }
      if (!mountedRef.current || ownerRef.current !== owner || sessionRef.current !== selectedSession
        || sessionGenerationRef.current !== generation || resumeRetryLookupRef.current !== lookup) return;
      setRetryContext(stopped ? null : pending);
      if (stopped) setApiError(replyRecoveryCopy.stopped);
    }
    queueMicrotask(() => { void recoveryRef.current(); });
  };

  recoveryRef.current = async () => {
    if (!deps.canPersistHistory()) return;
    const recoveryOwner = ownerRef.current;
    const selectedSession = sessionRef.current;
    const generation = sessionGenerationRef.current;
    const belongs = () => mountedRef.current && ownerRef.current === recoveryOwner && sessionRef.current === selectedSession && sessionGenerationRef.current === generation && !solveRequestControllerRef.current;
    if (!mountedRef.current || !recoveryOwner || solveRequestControllerRef.current || recoveringRef.current) return;
    recoveringRef.current = true;
    try {
      await retryStudyReplyCancellations(recoveryOwner, deps.accessToken, { isCurrent: () => ownerRef.current === recoveryOwner });
      if (!belongs()) return;
      const records = await listReplyRecoveries(recoveryOwner, "solve");
      if (!belongs()) return;
      const record = records.find(record => (record.state === "pending" || record.state === "complete")
        && (!sessionRef.current || record.sessionId === sessionRef.current.id));
      if (!record) return;
      if (record.kind === "discovery" && deps.questionQueue.pendingQuestions?.length) return;
      const history = await readAllHistorySessionsRaw(recoveryOwner);
      if (!belongs()) return;
      if (!history.some(session => session.id === record.sessionId)) { await forgetSessionReplyRecoveries(recoveryOwner, record.sessionId); return; }
      const stored = history.find(session => session.id === record.sessionId)!;
      if (!recoveryMatchesHistory(record, stored)) { await stopReplyRecovery(recoveryOwner, record.generationKey); return; }
      if (!sessionRef.current) {
        sessionRef.current = record.snapshot.session;
        record.snapshot.base = withCurrentNodeAnnotations(record.snapshot.base, stored.messages || []);
        setActiveSubject(record.snapshot.subject); setConversation(record.snapshot.base); conversationRef.current = record.snapshot.base;
        deps.setProblemText(String(record.snapshot.session.problem || "")); setProblemImages(record.snapshot.base[0]?.imageObjects || []);
      }
      if (sessionRef.current?.id !== record.sessionId) return;
      await requestAssistantReply(record.snapshot.base, record.snapshot.subject, record.snapshot.model,
        { ...record.snapshot.requestOptions, replyMessageId: record.replyMessageId, recoveryQueue: record.snapshot.queue });
    } catch (failure) { if (ownerRef.current === recoveryOwner) setApiError(aiErrorMessage(failure)); }
    finally { recoveringRef.current = false; if (mountedRef.current && (ownerRef.current !== recoveryOwner || (sessionRef.current && (sessionRef.current !== selectedSession || sessionGenerationRef.current !== generation)))) queueMicrotask(() => { void recoveryRef.current(); }); }
  };
  useEffect(() => {
    if (queueOwnerChanged) return;
    if (deps.questionQueue.pendingQuestions?.length) void saveDiscoveryQueue(deps.historyOwnerId,
      { selectedIds: deps.questionQueue.selectedQuestionIds, doneIds: deps.questionQueue.doneIds }).catch(() => {});
    else queueMicrotask(() => { void recoveryRef.current(); });
  }, [deps.historyOwnerId, queueOwnerChanged, deps.questionQueue.pendingQuestions, deps.questionQueue.selectedQuestionIds, deps.questionQueue.doneIds]);

  /** Persist student corrections separately; rollback only the same owner/session on failure. */
  const setNodeAnnotation = async (messageId: string, edit: NodeAnnotationEdit | null): Promise<boolean> => {
    const session = sessionRef.current;
    if (!session || aiBusy || solveRequestControllerRef.current || completionWriteRef.current || annotationWriteRef.current) return false;
    const current = conversationRef.current;
    const next = withNodeAnnotation(current, messageId, edit);
    if (next === current) return false;
    const owner = ownerRef.current;
    const generation = sessionGenerationRef.current;
    const belongs = () => sessionRef.current === session && ownerRef.current === owner && sessionGenerationRef.current === generation;
    annotationWriteRef.current = true;
    conversationRef.current = next;
    setConversation(next);
    try {
      const saved = await persistSnapshot(next, activeSubjectRef.current, session, owner, belongs);
      if (saved === false || !belongs()) throw new Error("node_annotation_save_failed");
      return true;
    } catch {
      if (belongs() && conversationRef.current === next) {
        conversationRef.current = current;
        setConversation(current);
      }
      return false;
    } finally { annotationWriteRef.current = false; }
  };

  /** 当前会话的 id：错题本保存时用它把这道错题和这条历史挂上。 */
  const getActiveSessionId = (): string => sessionRef.current?.id || "";

  const getActiveDiagramForbid = (problem?: string): string[] | undefined => {
    if (sessionOwnerRef.current !== ownerRef.current) return undefined;
    const session = sessionRef.current;
    if (problem !== undefined && problem.trim() !== session?.problem.trim()) return undefined;
    return normalizeDiagramForbidList(session?.diagramForbid) ?? undefined;
  };

  /** 错题保存成功后，把这条会话挂到那道错题上，并把图片归属一并写进历史。 */
  const linkActiveSessionToEntry = async (entryId: string, imageIds: string[], subjectKey: string) => {
    const session = sessionRef.current;
    if (!session) return;
    session.wrongBookEntryId = entryId;
    if (imageIds.length > 0) {
      session.persistedMessageImageIds = {
        ...(session.persistedMessageImageIds || {}),
        0: imageIds,
      };
    }
    await persistSnapshot(conversation, subjectKey);
  };

  /**
   * 记录本次复习结果时，这条会话也要一起结束。
   * 只更新错题本而留下 completed=false，下次重做会被误提示成"接着上次"。
   */
  const completeActiveSession = async (): Promise<boolean> => {
    const session = sessionRef.current;
    if (!session) return false;
    if (session.completed) return true;
    if (aiBusy || solveRequestControllerRef.current || completionWriteRef.current || annotationWriteRef.current) return false;
    const ownerId = deps.historyOwnerId;
    const isCurrentCompletion = () => sessionRef.current === session && ownerRef.current === ownerId;
    completionWriteRef.current = true;
    setCompletionPending(true);
    setCompletionError("");
    try {
      pauseActiveStudyDuration(false, false);
      if (deps.canPersistHistory()) {
        const result = await deps.persistHistorySnapshot({
          session: { ...session, completed: true },
          messages: conversationRef.current,
          subjectKey: activeSubjectRef.current,
          ownerId,
          isCurrent: isCurrentCompletion,
        });
        if (result === false) throw new Error("completion_not_saved");
      }
      if (!isCurrentCompletion()) return false;
      session.completed = true;
      setSessionCompleted(true);
      return true;
    } catch {
      if (isCurrentCompletion()) {
        setCompletionError(solveSessionCopy.completionFailed);
      }
      return false;
    } finally {
      completionWriteRef.current = false;
      setCompletionPending(false);
    }
  };

  /** History 页面改名时，当前会话如果就是它，标题跟着改。 */
  const renameActiveSession = (id: string, nextTitle: string) => {
    if (sessionRef.current?.id === id) sessionRef.current.title = nextTitle;
  };

  /** 从拆题清单退回题目列表：撤回这一轮对话，回到刚上传那会儿的状态。 */
  const backToQuestionList = async () => {
    if (!await suspendQuestionForSwitch()) return;
    setConversation([]);
    setApiError("");
    setRetryContext(null);
    setApiErrorRefunded(false);
    deps.questionQueue.setSelectedQuestionIds([]);
    questionWorkspaceRef.current.activeId = null;
    deps.setProblemText(deps.questionQueue.source.text);
    setProblemImages(deps.questionQueue.source.images);
    sessionRef.current = null;
    pendingPracticeRef.current = null;
    setSessionCompleted(false);
  };

  const reviewDraft = useMemo<SolveReviewDraft | undefined>(() => activeEntryId ? {
    ownerId: deps.historyOwnerId, entryId: activeEntryId, subject: activeSubject, problem: deps.problemText,
    recall: redoRecall, input: deps.chatInput || "", images: problemImages.filter(image => !isUnpreparedImage(image)), attachments: chatImages.filter(image => !isUnpreparedImage(image)),
    conversation, session: sessionRef.current ? { ...sessionRef.current } : null,
    completed: sessionCompleted, wasBusy: aiBusy,
  } : undefined, [deps.historyOwnerId, activeEntryId, activeSubject, deps.problemText, redoRecall, deps.chatInput, problemImages, chatImages, conversation, sessionCompleted, aiBusy]);
  const restoreReviewDraft = (draft: SolveReviewDraft, entry: unknown) => {
    if (draft.ownerId !== ownerRef.current || !draft.entryId || !Array.isArray(draft.conversation)
      || !Array.isArray(draft.images) || !Array.isArray(draft.attachments)) return false;
    cancelSolveRequest("switch");
    redoEntryRef.current = { entry, ownerId: draft.ownerId };
    const diagramForbid = normalizeDiagramForbidList(draft.session?.diagramForbid);
    sessionRef.current = draft.session ? { ...draft.session, diagramForbid: diagramForbid ?? undefined } : null;
    if (!draft.session) {
      const entryData = entry as { problem?: unknown; diagramForbid?: unknown } | null;
      const labels = normalizeDiagramForbidList(entryData?.diagramForbid);
      pendingPracticeRef.current = labels === null ? null : {
        stem: storedProblemText(String(entryData?.problem || "")).trim(), forbid: labels, ownerId: draft.ownerId,
      };
    }
    setActiveSolveSource(diagramForbid === null ? "manual" : "generated_practice");
    setActiveEntryId(draft.entryId); setActiveSubject(draft.subject);
    deps.setProblemText(draft.problem); deps.setChatInput(draft.input);
    setRedoRecall(draft.recall); setProblemImages(draft.images); setChatImages(draft.attachments);
    setConversation(draft.conversation); setSessionCompleted(draft.completed);
    setRetryContext(null); setApiError(draft.wasBusy ? reviewCopy.interrupted : "");
    setChatImageBusy(false); setCompletionPending(false); setImgError("");
    return true;
  };
  // runTurn 先 await 保存快照，之后才登记请求；双击「重新画」的第二下会落在这段空档里，
  // aiBusy 和请求控制器都还没变，所以用同步锁挡住，直到这一轮结束。
  const redrawPendingRef = useRef(false);
  const redrawDiagram = () => {
    if (redrawPendingRef.current || solveRequestControllerRef.current || aiBusy) return;
    redrawPendingRef.current = true;
    void runTurn(diagramCopy.redrawRequest, false).finally(() => { redrawPendingRef.current = false; });
  };

  // "OK, go ahead" under a teacher offer: a visible student message that carries the offer token (same lock as redraw).
  const acceptTeacherOffer = (token: string) => {
    if (!token || redrawPendingRef.current || solveRequestControllerRef.current || aiBusy) return;
    redrawPendingRef.current = true;
    void runTurn(teacherToolsCopy.consentMessage, false, [], { toolConsent: { token }, keepDraft: true }).finally(() => { redrawPendingRef.current = false; });
  };

  /**
   * F19 R2: the page puts review messages (an item, a pause line, the summary, the learner's "Review now") into the conversation and
   * saves it, without calling the model. With `createSession` it opens a conversation when there is none (or the one on screen is
   * finished). False while a reply is being written or saved, so a page message never lands in the middle of a turn.
   */
  const applyPageMessages = async (
    update: (messages: any[]) => any[],
    options: { createSession?: { title: string; fresh?: boolean } } = {},
  ): Promise<boolean> => {
    if (aiBusy || solveRequestControllerRef.current || completionWriteRef.current || annotationWriteRef.current || pageMessageWriteRef.current || departure.saving) return false;
    pageMessageWriteRef.current = true;
    try {
      const ownerId = deps.historyOwnerId;
      // F19 R3: a review started from outside the teacher page (shelf, home, /review) opens its own conversation, unless the one on
      // screen is already a review conversation (a stopped round carries on there).
      const fresh = options.createSession?.fresh === true && conversationRef.current.length > 0 && !isReviewConversation(conversationRef.current);
      if (!sessionRef.current || sessionCompleted || fresh) {
        if (!options.createSession) return false;
        if (sessionRef.current && (!await resetSolve() || ownerRef.current !== ownerId)) return false;
        const title = String(options.createSession.title || "").trim() || historyCopy.untitled;
        resetQuestionQueue();
        setActiveEntryId(null);
        setActiveSolveSource("manual");
        setActiveSubject(deps.subject);
        activeSubjectRef.current = deps.subject;
        setRetryContext(null);
        setApiError("");
        sessionRef.current = {
          id: deps.makeSessionId(),
          createdAt: new Date().toISOString(),
          problem: title,
          title: fallbackHistoryTitle(title),
          hadImage: false,
          wrongBookEntryId: null,
          source: "manual",
        };
        setSessionCompleted(false);
        conversationRef.current = [];
      }
      const session = sessionRef.current;
      const generation = sessionGenerationRef.current;
      const belongs = () => mountedRef.current && ownerRef.current === ownerId
        && sessionRef.current === session && sessionGenerationRef.current === generation;
      if (!belongs()) return false;
      const next = update(conversationRef.current);
      if (!belongs()) return false;
      conversationRef.current = next;
      setConversation(next);
      const saved = await persistSnapshot(next, activeSubjectRef.current, session, ownerId, belongs);
      return saved === true && belongs();
    } catch {
      // Keep the messages visible; the caller retries their stable IDs without repeating a score.
      return false;
    } finally { pageMessageWriteRef.current = false; }
  };

  /** The learner tapped a teacher option: its words go as the next message, and the pick is stored on the teacher message (F19 R3). */
  const acceptTeacherChoice = (label: string, pick?: TeacherChoicePick) => {
    if (!label || redrawPendingRef.current || solveRequestControllerRef.current || aiBusy) return;
    redrawPendingRef.current = true;
    void runTurn(label, false, [], { keepDraft: true, ...(pick ? { choice: pick } : {}) }).finally(() => { redrawPendingRef.current = false; });
  };

  return {
    reviewDraft, restoreReviewDraft,
    activeSubject,
    problemImages,
    setProblemImages,
    imgError,
    setImgError,
    conversation,
    sessionCompleted,
    completionPending,
    completionError,
    chatImages,
    setChatImages,
    chatImageBusy,
    chatImgError,
    aiBusy,
    solveThinkingPhase,
    thinkingStartedAt,
    liveStatusText,
    thinkingSecondsById,
    retryContext,
    apiError,
    apiErrorRefunded,
    activeEntryId,
    savedMsg,
    setSavedMsg,
    savingEntry,
    setSavingEntry,
    lastSavedEntryId,
    setLastSavedEntryId,
    activeSolveSource,
    activeDurationMs: activeDuration.activeDurationMs,
    runTurn,
    requestAssistantReply,
    retryAssistantReply,
    redrawDiagram,
    acceptTeacherOffer,
    acceptTeacherChoice,
    applyPageMessages,
    setNodeAnnotation,
    stopSolveGeneration,
    resetSolve,
    startPractice,
    handleImageSelect,
    handleChatImageSelect,
    handlePendingQuestionSelect,
    handlePendingQuestionsStart,
    handleTreatPendingAsSingle,
    handleHomeworkIssueSelect,
    handleHomeworkFeedback,
    /** Replies whose pending check cannot be followed for now, and the way to ask again (this visit only). */
    homeworkStalledIds: homeworkJobs.stalledMessageIds,
    retryHomeworkCheck: homeworkJobs.retry,
    toggleSessionCompleted,
    redoHistory: relatedRedoHistory(redoEntryRef.current?.entry, deps.historySessions, deps.historyOwnerId, sessionRef.current?.id),
    redoHistoryOwnerId: deps.historyOwnerId,
    redoRecall, setRedoRecall,
    openForRedo,
    hasResumableRedoSession,
    viewFullRedoConversation,
    resumeHistorySession,
    getActiveSessionId,
    getActiveDiagramForbid,
    linkActiveSessionToEntry,
    completeActiveSession,
    renameActiveSession,
    backToQuestionList,
  };
}
