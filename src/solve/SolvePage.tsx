import SideChat from "../sideChat/SideChat.tsx";
import { requestSideQuestion, sideQuestionAvailable } from "../sideChat/sideQuestion.ts";
import { sideChatCopy } from "../copy/sideChat.ts";
import { useHomePaneBack } from "../home/homePaneBack.tsx";
import { useHeaderSlot } from "../app/headerSlot.tsx";
import type { EditNodeAnnotation } from "../study/nodeAnnotation.ts";
import { useReplyQuote } from "../replyQuote/useReplyQuote.ts";
import { ReplyQuoteProvider, ReplyQuotePreview } from "../replyQuote/ReplyQuote.tsx";
import RedoHistoryPanel from "./RedoHistoryPanel.tsx";
import { canExecuteReview } from "../review/reviewAccess.ts";
import TeacherDueReviewPrompt from "../teacher/TeacherDueReviewPrompt.tsx";
import { deskLayout, showTeacherDueReview } from "../teacher/teacherDueReview.ts";
import { RedoVerdict } from "./RedoVerdict.tsx";
import { QuestionConversationActions } from "./QuestionConversationActions.tsx";
import { QuestionQueueProgress } from "./QuestionProgress.tsx";
import { PendingQuestionsPanel } from "./PendingQuestionsPanel.tsx";
import { HomeComposer } from "./HomeComposer.tsx";
import PaperSolveSidebar from "./PaperSolveSidebar.tsx";
import PencilFrame from "../ui/PencilFrame.tsx";
import PencilWave from "../ui/PencilWave.tsx";
import Squiggle from "../ui/Squiggle.tsx";
import { paperSolveCopy as copy } from "../copy/paperSolve.ts";
import { cloneElement, isValidElement, useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { Check, ChevronLeft, Loader2, LockKeyhole, MessageSquarePlus, Plus, RotateCcw, X } from "lucide-react";
import { useNewTopic } from "../app/homeCreate.tsx";
import { shellCopy } from "../copy/shell.ts";
import { ChatComposer, ChatMessages, ImagePreviewStrip } from "./conversationParts.tsx";
import ReviewChatBar from "../reviewChat/ReviewChatBar.tsx";
import ReviewChatItemActions from "../reviewChat/ReviewChatItemActions.tsx";
import type { ReviewChatControls } from "../reviewChat/useReviewChat.ts";
import { isReviewConversation, isStopRequest } from "../reviewChat/reviewChatModel.ts";
import type { TeacherChoiceAction } from "../../shared/teacherTools.ts";
import type { TeacherChoicePick } from "../teacherTools/storedChoices.ts";
import StoredTeacherChoices from "./StoredTeacherChoices.tsx";
import HomeworkCheckBlock from "./HomeworkCheckBlock.tsx";
import { homeworkCheckOf, type HomeworkIssuePick } from "../teacherTools/homeworkOnMessage.ts";
import type { TranscriptMessage } from "../ui/workingLineModel.ts";
import type { ConversationMessage, PreviewImage, RetryContext, VoiceInputButtonComponent } from "./conversationParts.tsx";
import type { QueuedQuestion } from "./questionQueue.ts";
import ConversationScroll from "../ui/ConversationScroll.tsx";
import { countStudentMessages } from "../ui/conversationScroll.ts";
import RedoPreparation from "./RedoPreparation.tsx";
import LastStoppedCard from "./LastStoppedCard.tsx";
import type { LastStoppedCandidate } from "./lastStopped.ts";
import { aiStuckPointFromConversation } from "../study/stuckPoint.ts";
import SessionEndPanel from "./SessionEndPanel.tsx";
import type { MathTextComponent } from "../ui/WorkingLineTranscript.tsx";
import { notebooksCopy } from "../copy/notebooks.ts";
import { solvePageCopy as t } from "../copy/solvePage.ts";
import TeacherByline from "../teacher/TeacherByline.tsx";
import TeacherThreadHistory, { ThreadTimeRow } from "../teacherThread/TeacherThreadHistory.tsx";
import TeacherDueEvent from "../teacherThread/TeacherDueEvent.tsx";
import { teacherThreadCopy } from "../copy/teacherThread.ts";
import { teacherThreadSegments } from "../teacherThread/threadSegments.ts";
import type { TeacherThreadSource } from "../teacherThread/useTeacherThread.ts";
import { intlLocale } from "../i18n/locale.ts";
import { displayTerm } from "../i18n/terms.ts";
import { RootFlag, useRootFlag } from "../app/rootFlags.ts";


/**
 * MathText 由页面传入（便于测试替换）。解析器缺失时退回纯文本，
 * 而不是让整页崩掉 —— 正文永远比公式排版重要。
 */
function RichText({ text, MathText }: { text: string; MathText?: MathTextComponent }) {
  if (typeof MathText === "function") return <MathText text={text} />;
  return <span>{text}</span>;
}

function problemSummary(problemText: string, images: PreviewImage[]): string {
  const text = String(problemText || "").trim();
  if (text) return text;
  return images.length ? t.imageProblem : t.untitledProblem;
}

// 错题条目在做题页只读 chapter / reviewCount 两个字段（重做标签），其余按索引签名放开。
interface SolveEntry {
  id: string;
  chapter?: string;
  reviewCount?: number;
  [key: string]: unknown;
}

// RedoPreparation 收的题目图片要求 dataUrl 一定存在（本地解码后的压缩图），
// 本页更宽的 PreviewImage 在这里收一次，不改变运行时传进去的对象。
type RedoProblemImages = Array<{ dataUrl: string; base64?: string; mediaType?: string }>;

interface SolvePageProps {
  replyQuoteOwnerId?: string;
  theme?: string;
  SUBJECTS: Record<string, { label: string }>;
  solveSubject: string;
  activeEntryId?: string | null;
  localStorageError?: string;
  usageCheckError?: string;
  conversation: ConversationMessage[];
  /** 主页老师对话里往上翻能看到的以前的段（只读）；重做错题、讲题页不传。 */
  teacherThread?: TeacherThreadSource;
  sessionId?: string;
  sessionCompleted?: boolean;
  completionPending?: boolean;
  completionError?: string;
  activeDurationMs?: number;
  onToggleSessionCompleted: () => void | Promise<void>;
  onOpenExplain?: () => void;
  usageBlocked?: boolean;
  entitlement: { reason?: unknown };
  handleTabChange: (tab: string) => void;
  canUploadImages?: boolean;
  problemImages: PreviewImage[];
  maxImagesThisTurn: number;
  handleImageSelect: (files: File[]) => void | Promise<void>;
  setProblemImages: (
    next: PreviewImage[] | ((previous: PreviewImage[]) => PreviewImage[]),
  ) => void;
  imgError?: string;
  problemText: string;
  setProblemText: (next: string) => void;
  aiBusy?: boolean;
  solveThinkingPhase?: string;
  thinkingStartedAt?: number | null;
  liveStatusText?: string;
  thinkingSecondsById?: Record<string, number>;
  runTurn: (
    input: string | null,
    isProblem: boolean,
    images?: PreviewImage[],
    options?: Record<string, unknown>,
  ) => void | Promise<void>;
  onStopGenerating: () => void;
  chatImages: PreviewImage[];
  chatImageBusy?: boolean;
  chatImgError?: string;
  handleChatImageSelect: (files: File[]) => void | Promise<void>;
  setChatImages: (
    next: PreviewImage[] | ((previous: PreviewImage[]) => PreviewImage[]),
  ) => void;
  chatInput: string;
  setChatInput: (next: string) => void;
  apiError?: string;
  apiErrorRefunded?: boolean;
  retryContext?: RetryContext | null;
  retryAssistantReply?: () => void | Promise<void>;
  onRedrawDiagram?:()=>void;
  /** 学生点了老师提议下的「好，开始」。 */
  onTeacherConsent?: (token: string) => void;
  /** A tapped teacher option: its words go as the next message; `pick` stores the choice on the teacher message (F19 R3). */
  onChooseChoice?: (label: string, pick?: TeacherChoicePick) => void;
  /** F19 R2: review in this conversation (start, rate, stop). Absent on pages without it. */
  reviewChat?: ReviewChatControls;
  onEditNodeAnnotation?: EditNodeAnnotation;
  onFinishRedoReview: (
    entryId: string,
    quality: number,
  ) => Promise<{ reviewSaved?: boolean; ok?: boolean }>;
  redoHistory?: Record<string, unknown>[];
  redoHistoryOwnerId?: string;
  redoRecallDraft?: string;
  setRedoRecallDraft?: (value: string) => void;
  reviewDueCount?: number;
  /** Starts today's due review in this conversation (F19). */
  onStartReview?: () => void;
  lastStoppedSession?: LastStoppedCandidate | null;
  lastStoppedBusy?: boolean;
  onLastStoppedAction: (candidate: LastStoppedCandidate) => void;
  resetSolve: () => void | Promise<boolean | void>;
  savedMsg?: string;
  hasFeature: (feature: string) => boolean;
  savingEntry?: boolean;
  setLocalStorageError: (error: string) => void;
  setLastSavedEntryId: (entryId: string | null) => void;
  setSavingEntry: (busy: boolean) => void;
  addEntry: (...args: unknown[]) => Promise<unknown>;
  UNCLASSIFIED_TOPIC: string;
  UNFILLED_REASON: string;
  setSavedMsg: (message: string) => void;
  lastSavedEntryId?: string | null;
  entries: SolveEntry[];
  LocalStudyStorageError: new (message: string, code?: string) => Error;
  UsageBlockedNotice: React.ComponentType<{
    reason?: unknown;
    upgradeHint?: string;
    onOpenSubscription?: () => void;
  }>;
  MathText: MathTextComponent;
  VoiceInputButton: VoiceInputButtonComponent;
  greeting: string;
  activeSolveSource?: string;
  /** F20 H5b: a flagged question tapped in the teacher's homework list under a reply; it goes on in this conversation. */
  onSelectHomeworkIssue?: (pick: HomeworkIssuePick) => void | Promise<void>;
  /** F20 H5b: "these were all right" on a homework list. */
  onHomeworkFeedback?: (messageId: string) => void;
  /** Replies whose pending homework check cannot be followed for now (this visit only), and the way to ask again. */
  homeworkStalledIds?: readonly string[];
  onHomeworkRetry?: () => void;
  pendingQuestions?: QueuedQuestion[] | null;
  onSelectPendingQuestion: (question: QueuedQuestion) => void | Promise<void>;
  selectedQuestionIds?: string[];
  onPendingQuestionSelection?: (ids: string[]) => void;
  onStartSelectedQuestions?: (ids?: string[]) => void | Promise<void>;
  onTreatPendingAsSingle?: () => void | Promise<void>;
  questionDoneIds: string[];
  onBackToQuestionList: () => void;
  hasResumableRedoSession?: (entryId: string) => boolean;
  onViewFullRedoConversation: (entry: unknown) => void | Promise<void>;
  sessionActions?: ReactNode;
}

export default function SolvePage({
  replyQuoteOwnerId = "",
  theme = "day",
  SUBJECTS,
  solveSubject,
  activeEntryId,
  localStorageError,
  usageCheckError,
  conversation,
  teacherThread,
  sessionId: activeSessionId = "",
  sessionCompleted,
  completionPending = false,
  completionError = "",
  activeDurationMs = 0,
  onToggleSessionCompleted,
  onOpenExplain,
  usageBlocked,
  entitlement,
  handleTabChange,
  canUploadImages,
  problemImages,
  maxImagesThisTurn,
  handleImageSelect,
  setProblemImages,
  imgError,
  problemText,
  setProblemText,
  aiBusy,
  solveThinkingPhase = "reasoning",
  thinkingStartedAt = null,
  liveStatusText = "",
  thinkingSecondsById,
  runTurn,
  onStopGenerating,
  chatImages,
  chatImageBusy,
  chatImgError,
  handleChatImageSelect,
  setChatImages,
  chatInput,
  setChatInput,
  apiError,
  apiErrorRefunded,
  retryContext,
  retryAssistantReply,
  onRedrawDiagram,
  onTeacherConsent,
  onChooseChoice,
  reviewChat,
  onEditNodeAnnotation,
  onFinishRedoReview,
  redoHistory = [], redoHistoryOwnerId = "",
  redoRecallDraft, setRedoRecallDraft,
  reviewDueCount = 0,
  onStartReview,
  lastStoppedSession = null,
  lastStoppedBusy = false,
  onLastStoppedAction,
  resetSolve,
  savedMsg,
  hasFeature,
  savingEntry,
  setLocalStorageError,
  setLastSavedEntryId,
  setSavingEntry,
  addEntry,
  UNCLASSIFIED_TOPIC,
  UNFILLED_REASON,
  setSavedMsg,
  lastSavedEntryId,
  entries,
  LocalStudyStorageError,
  UsageBlockedNotice,
  MathText,
  VoiceInputButton,
  greeting,
  activeSolveSource,
  onSelectHomeworkIssue,
  onHomeworkFeedback,
  homeworkStalledIds,
  onHomeworkRetry,
  pendingQuestions,
  onSelectPendingQuestion,
  selectedQuestionIds = [],
  onPendingQuestionSelection,
  onStartSelectedQuestions,
  onTreatPendingAsSingle,
  questionDoneIds,
  onBackToQuestionList,
  hasResumableRedoSession,
  onViewFullRedoConversation,
  sessionActions = null,
}: SolvePageProps) {
  const isRedo = Boolean(activeEntryId);
  const reviewEnabled = canExecuteReview(hasFeature);
  const showDueReview = Boolean(onStartReview) && showTeacherDueReview({
    count: reviewDueCount,
    canReview: reviewEnabled,
    redo: isRedo,
    reviewing: Boolean(reviewChat?.view.active),
    restoring: false,
  });
  const desk = deskLayout({ hasLastStopped: Boolean(lastStoppedSession), dueCount: reviewDueCount, teacherPromptShown: showDueReview });
  const activeEntry = isRedo ? entries.find((entry) => entry.id === activeEntryId) : null;
  // 错题本 = retrieval practice：默认只有回忆/重做，完整旧对话是次级操作，
  // 只有这道题名下确实有可续的会话时才展示这个入口。
  const canViewFullRedoConversation = isRedo && Boolean(hasResumableRedoSession?.(activeEntryId as string));
  const [showRedoVerdict, setShowRedoVerdict] = useState(false);
  // One teacher conversation (F20 H2): whatever the learner sends from the home box starts a guided teacher turn
  // (online mode "solve"). The teacher decides by itself whether to teach, chat or check; there is no mode switch.
  const sendFromHome = () => {
    if (isRedo) return runTurn(null, true, chatImages, { redoRecall: redoRecall.trim() });
    return runTurn(null, true);
  };
  // 重做前先让学生自己回忆：直接把原题重新发一遍，AI 并不知道上次发生过什么，
  // 只会从头再讲一遍，而“卡在哪”恰恰是这道题唯一还值得问的部分。
  const [localRedoRecall, setLocalRedoRecall] = useState("");
  const redoRecall = redoRecallDraft ?? localRedoRecall;
  const setRedoRecall = setRedoRecallDraft ?? setLocalRedoRecall;
  const [editingRedoProblem, setEditingRedoProblem] = useState(false);
  const [quoteFocusRequest, setQuoteFocusRequest] = useState(0);
  const reply = useReplyQuote({ ownerId: replyQuoteOwnerId, sessionId: activeSessionId, messages: conversation,
    busy: Boolean(aiBusy), onPrepare: () => setQuoteFocusRequest(value => value + 1) });
  // F19 R2: "stop" typed during a review pauses it on the page (no teacher turn); a "Review now" option starts it here.
  const reviewing = Boolean(reviewChat?.view.active);
  const chooseChoiceCallback = useCallback((label: string, action?: TeacherChoiceAction, pick?: TeacherChoicePick) => {
    if (!onChooseChoice) return;
    if (action === "start_review" && reviewChat) {
      void reviewChat.start({ learnerLine: label, ...(pick ? { choice: pick } : {}) }).then(started => { if (!started) onChooseChoice(label, pick); });
      return;
    }
    onChooseChoice(label, pick);
  }, [onChooseChoice, reviewChat]);
  const chooseChoice = onChooseChoice ? chooseChoiceCallback : undefined;
  // Under each message: the review item's buttons (F19 R2) and, on a teacher reply, its stored options (F19 R3).
  const lastAssistantId = [...conversation].reverse().find(message => message?.role === "assistant")?.id;
  const reviewAccessory = useCallback((message: TranscriptMessage) => <>
    {reviewChat && <ReviewChatItemActions message={message} controls={reviewChat} aiBusy={Boolean(aiBusy)} MathText={MathText} />}
    <HomeworkCheckBlock message={message} onSelectIssue={onSelectHomeworkIssue} onFeedback={onHomeworkFeedback}
      stalled={Boolean(message.id && homeworkStalledIds?.includes(message.id))} onRetry={onHomeworkRetry} />
    <StoredTeacherChoices message={message} live={message.id === lastAssistantId && !aiBusy} onChoose={chooseChoice} />
  </>, [reviewChat, aiBusy, MathText, onSelectHomeworkIssue, onHomeworkFeedback, homeworkStalledIds, onHomeworkRetry, lastAssistantId, chooseChoice]);
  const sendFollowUp = () => {
    if (reviewing && reviewChat && !reply.quote && !chatImages.length && isStopRequest(chatInput)) {
      const line = chatInput;
      return reviewChat.stop({ learnerLine: line }).then(stopped => { if (stopped) setChatInput(""); });
    }
    if (!reply.quote) return runTurn(chatInput, false, chatImages);
    const prepared = reply.prepareSend(chatInput);
    if (!prepared) return;
    const pending = runTurn(chatInput, false, chatImages, { quote: prepared.reference });
    reply.didSend();
    return pending;
  };
  const [redoReviewBusy, setRedoReviewBusy] = useState(false);
  const [redoReviewRecorded, setRedoReviewRecorded] = useState(false);
  const [redoReviewError, setRedoReviewError] = useState("");
  const [redoReviewQuality, setRedoReviewQuality] = useState<number | null>(null);
  useEffect(() => {
    setLocalRedoRecall("");
    setEditingRedoProblem(false);
    setRedoReviewBusy(false);
    setRedoReviewRecorded(false);
    setRedoReviewError("");
    setRedoReviewQuality(null);
  }, [activeEntryId]);

  const awaitingCorrectAnswerClarification =
    conversation.at(-1)?.role === "assistant"
    && conversation.at(-1)?.replyKind === "correct_answer_clarification";
  const followUpPlaceholder = awaitingCorrectAnswerClarification
    ? t.clarifyPlaceholder
    : copy.nextStep;
  // The teacher's homework check changes the height under its reply (status line, list, a question marked): scroll follows it.
  const homeworkContentKey = conversation.map((message, index) => {
    const check = homeworkCheckOf(message as Record<string, unknown>);
    return check ? `${index}:${check.status}${check.status === "done" ? check.seen?.length ?? 0 : ""}` : "";
  }).filter(Boolean).join(",");
  const studentMessageCount = countStudentMessages(conversation);
  const conversationContentKey = [
    isRedo ? "redo" : "solve",
    conversation.length,
    aiBusy ? "busy" : "idle",
    solveThinkingPhase,
    thinkingStartedAt ? "thinking" : "",
    apiError ? "error" : "",
    savedMsg ? "saved" : "",
    pendingQuestions?.length || 0,
    selectedQuestionIds?.join(",") || "",
    questionDoneIds?.length || 0,
    homeworkContentKey,
    showRedoVerdict ? "verdict" : "",
  ].join("|");

  useEffect(() => {
    setShowRedoVerdict(false);
  }, [activeEntryId]);

  const saveCurrentProblem = async (): Promise<void> => {
    setLocalStorageError("");
    setLastSavedEntryId(null);
    setSavingEntry(true);
    try {
      // 卡点候选来自这次已经完成的 solve 对话；它是可选元数据，不能
      // 让原题保存依赖第二次 AI 请求或另一条异步写入链路。
      const stuckPoint = aiStuckPointFromConversation(conversation);
      const entryId = await addEntry(
        problemText.trim() || t.photoProblem,
        UNCLASSIFIED_TOPIC,
        UNFILLED_REASON,
        solveSubject,
        problemImages,
        true,
        {},
        { source: activeSolveSource, ...(stuckPoint ? { stuckPoint } : {}) }
      );
      if (!entryId) return;
      setLastSavedEntryId(entryId as string);
      setSavedMsg(
        problemImages.length
          ? notebooksCopy.saveActions.savedWithImages
          : notebooksCopy.saveActions.savedForReview
      );
    } catch (error) {
      setLocalStorageError(
        error instanceof LocalStudyStorageError ? error.message : notebooksCopy.saveActions.saveFailed
      );
    } finally {
      setSavingEntry(false);
    }
  };

  const chooseRedoResult = async (quality: number): Promise<void> => {
    if (redoReviewBusy || !activeEntryId) return;
    setRedoReviewBusy(true);
    setRedoReviewError("");
    setRedoReviewQuality(quality);
    try {
      const result = await onFinishRedoReview(activeEntryId, quality);
      if (!result?.reviewSaved) {
        setRedoReviewError(t.reviewNotSaved);
        return;
      }
      setRedoReviewRecorded(true);
      if (!result.ok) setRedoReviewError(t.reviewSavedFinishFailed);
    } catch {
      setRedoReviewError(t.reviewNotSaved);
    } finally {
      setRedoReviewBusy(false);
    }
  };

  const sessionCompletionTitle = isRedo
    ? notebooksCopy.solve.selfCompleteHint
    : t.completeHint;
  const sessionCompletionLabel = sessionCompleted
    ? t.completed
    : isRedo
      ? t.completeDirect
      : t.complete;

  const title = t.title(displayTerm(SUBJECTS[solveSubject].label), isRedo);
  // "general" is only the fallback bucket ("Other"): naming it in the header says nothing, so only a real subject is shown.
  const showSubjectTitle = isRedo || solveSubject !== "general";
  const sessionActive = conversation.length > 0 && !sessionCompleted;
  const redoTag = t.redoTag(displayTerm(activeEntry?.chapter || ""), Math.max(1, Number(activeEntry?.reviewCount || 0) + 1));

  const saveSuccess = savedMsg ? (
    <div className="msc-save-success">
      <p className="msc-saved-msg">{savedMsg}</p>
    </div>
  ) : null;

  // Home teacher pane (a signal only: the phone has no back arrow; ☰ → Home and the phone's back key return to the list).
  // On a phone the app's top bar shows the teacher's name in the middle and the "…" menu on the right: this page portals them into the
  // shell's slot; CSS (phoneSlim.css 6.) shows the slot and hides this page's own title row at <=1023px, and the other way round on wide screens.
  const homePane = useHomePaneBack();
  const headerSlot = useHeaderSlot();
  const slotted = Boolean(homePane && headerSlot);
  // S7: the home teacher conversation is one bubble thread (older segments above, then today's). Redo, the explain page and
  // teammates / groups / rooms never get here with a home pane, so they keep the working line.
  const bubbleView = Boolean(homePane) && !isRedo;
  const hasOlderSegments = bubbleView && Boolean(teacherThread?.ownerId)
    && teacherThreadSegments(teacherThread?.sessions ?? [], activeSessionId).length > 0;
  const [threadStartedAt] = useState(() => new Date().toISOString());
  const threadLane = (children: ReactNode) => (bubbleView ? <div className="teacher-bubble-lane">{children}</div> : children);
  // The only thing the solve page puts into the "…" menu today: ActiveSessionMenu takes it through `pageActions`.
  // "New topic" used to be the app's "+"; there that button is now the create menu on wide screens, so the teacher's "…" menu carries it
  // (same action as the phone's "+": the shell's onNewProblem).
  const newTopic = useNewTopic();
  const renderSideChatMenuAction = (close: () => void): ReactNode => (
    <>
      {sideQuestionAvailable() ? (
        <button
          type="button"
          role="menuitem"
          className="msc-action-menu-item"
          data-session-menu-action="side-chat"
          onClick={() => {
            close();
            requestSideQuestion("");
          }}
        >
          <MessageSquarePlus size={14} aria-hidden="true" /> {sideChatCopy.open}
        </button>
      ) : null}
      {bubbleView && newTopic ? (
        <button
          type="button"
          role="menuitem"
          className="msc-action-menu-item"
          data-session-menu-action="new-topic"
          onClick={() => {
            close();
            newTopic();
          }}
        >
          <Plus size={14} aria-hidden="true" /> {shellCopy.newProblem}
        </button>
      ) : null}
    </>
  );
  const renderActiveSessionMenuActions = (close: () => void): ReactNode => (
    <>
      {isRedo ? (
        <button
          type="button"
          className="msc-btn msc-btn-ghost"
          data-session-menu-action="redo-verdict"
          aria-expanded={showRedoVerdict}
          aria-controls="redo-verdict"
          title={t.recordReviewHint}
          onClick={() => {
            close();
            setShowRedoVerdict(true);
          }}
        >
          <RotateCcw size={14} aria-hidden="true" /> {t.recordReview}
        </button>
      ) : !savedMsg && hasFeature("wrongBook") ? (
        <button
          type="button"
          className="msc-btn msc-btn-archive"
          data-session-menu-action="save-wrong-book"
          disabled={savingEntry}
          onClick={() => {
            close();
            void saveCurrentProblem();
          }}
        >
          {savingEntry ? <Loader2 size={14} className="msc-spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
          {savingEntry ? notebooksCopy.saveActions.saving : notebooksCopy.saveActions.saveToNotebook}
        </button>
      ) : !savedMsg ? (
        <button
          type="button"
          className="msc-btn msc-btn-ghost"
          data-session-menu-action="wrong-book-upgrade"
          onClick={() => {
            close();
            handleTabChange("subscription");
          }}
        >
          <LockKeyhole size={14} aria-hidden="true" /> {t.saveLocked}
        </button>
      ) : null}
      <button
        type="button"
        className={`msc-btn ${sessionCompleted ? "msc-btn-primary" : "msc-btn-ghost"}`}
        data-session-menu-action="toggle-complete"
        disabled={aiBusy || completionPending}
        aria-pressed={sessionCompleted}
        title={sessionCompletionTitle}
        onClick={() => {
          close();
          void onToggleSessionCompleted();
        }}
      >
        {sessionCompleted ? <Check size={14} aria-hidden="true" /> : null} {sessionCompletionLabel}
      </button>
    </>
  );

  // P3 的历史管理菜单仍由调用方提供；这里只在 Active Session 上追加本题操作，
  // 避免再造第二个右上角按钮。与此同时，旧的历史菜单“加入错题本”入口让位给
  // 当前页面自己的保存链路，保证题目图片、卡点和 source 关联不会丢失。
  const headerSessionActions = sessionActive && isValidElement(sessionActions)
    ? cloneElement(
        sessionActions as React.ReactElement<Record<string, unknown>>,
        {
          onAddToWrongBook: undefined,
          renderExtraActions: renderActiveSessionMenuActions,
          pageActions: renderSideChatMenuAction,
        },
      )
    : sessionActions;

  const reviewBar = (part: "all" | "progress" | "error", inline = false) => reviewChat && (reviewing || reviewChat.view.error) ? (
    <ReviewChatBar inline={inline} part={part} position={reviewChat.view.position} total={reviewChat.view.total} busy={Boolean(aiBusy || reviewChat.view.busy)} error={reviewChat.view.error} onRetry={() => { void reviewChat.retry(); }} onStop={reviewing ? () => { void reviewChat.stop(); } : undefined} />
  ) : null;

  // 取代 `.msc-app:has(.msc-solve-page.is-active)`：有进行中的做题会话时，根元素带 data-solve-active。
  useRootFlag("solve-active", sessionActive);

  return (
    <ReplyQuoteProvider value={reply.context}>
    <section className={`paper-solve-page msc-session-page msc-solve-page${isRedo ? " is-redo" : " is-new"}${sessionActive ? " is-active" : ""}`}>
      <header className="msc-session-header">
        <div className="msc-session-header-start">
          {/* The home teacher has no "exit": phones leave through ☰ / back, wide screens through the list beside it. */}
          {sessionActive && !bubbleView && (
            <button
              type="button"
              className={`msc-session-back${isRedo ? "" : " is-exit"}`}
              onClick={resetSolve}
              aria-label={isRedo ? t.nextProblem : t.exitSession}
              title={isRedo ? t.nextProblem : t.exitSession}
            >
              <ChevronLeft size={19} aria-hidden="true" />
              <span>{isRedo ? t.nextProblem : t.exit}</span>
            </button>
          )}
          <TeacherByline />
          {showSubjectTitle && <div className="msc-session-title"><p className="msc-label">{title}</p></div>}
        </div>
        {reviewBar("all", true)}
        {headerSessionActions}
      </header>
      {slotted && createPortal(
        <div className="msc-header-pane-slot-content" data-testid="header-teacher-slot">
          <div className="msc-header-pane-slot-center">
            <TeacherByline />
            {reviewBar("progress")}
          </div>
          {headerSessionActions && <div className="msc-header-pane-slot-actions">{headerSessionActions}</div>}
        </div>,
        headerSlot as HTMLElement,
      )}
      {homePane && reviewChat?.view.error ? reviewBar("error") : null}

      {isRedo && redoHistory.length > 0 && <div className="msc-redo-context-actions">
        <RedoHistoryPanel sessions={redoHistory} ownerId={redoHistoryOwnerId} />
      </div>}
      {isRedo && conversation.length > 0 && <div className="msc-redo-review-finish">
        <button type="button" className="msc-btn msc-btn-primary" disabled={Boolean(aiBusy || redoReviewBusy || completionPending)} onClick={() => setShowRedoVerdict(value => !value)} aria-expanded={showRedoVerdict} aria-controls="redo-verdict">{t.recordReview}</button>
        <RedoVerdict visible={showRedoVerdict} onChoose={chooseRedoResult} busy={redoReviewBusy} recorded={redoReviewRecorded} error={redoReviewError} lastQuality={redoReviewQuality} />
      </div>}
      {localStorageError && <p className="msc-error-msg msc-session-global-error">
        <span>{localStorageError}</span>
        <button type="button" className="msc-session-global-error-close" aria-label={t.dismissError} title={t.dismissError} onClick={() => setLocalStorageError("")}><X size={16} aria-hidden="true" /></button>
      </p>}
      {usageCheckError && <p className="msc-error-msg msc-session-global-error">{usageCheckError}</p>}
      {!sessionCompleted && completionError && <p className="msc-error-msg msc-session-global-error" role="status" aria-live="polite">{completionError}</p>}
      {completionPending && <p className="msc-session-global-error" role="status">{t.savingState}</p>}

      {conversation.length > 0 && sessionCompleted && !aiBusy ? (
        <SessionEndPanel
          messages={conversation}
          renderText={(text) => <RichText text={text} MathText={MathText} />}
          subject={displayTerm(SUBJECTS[solveSubject]?.label) || t.solveFallback}
          activeDurationMs={activeDurationMs}
          problemContent={<><RichText text={problemSummary(problemText, problemImages)} MathText={MathText} /><ImagePreviewStrip images={problemImages} label={t.problemImages} /></>}
          busy={completionPending}
          error={completionError}
          onExplain={onOpenExplain}
          saved={isRedo || Boolean(savedMsg)}
          saveAllowed={hasFeature("wrongBook")}
          saving={savingEntry}
          onContinue={onToggleSessionCompleted}
          onSave={saveCurrentProblem}
          onNext={!isRedo && activeSolveSource === "manual" && Number(pendingQuestions?.length) >= 2 ? onBackToQuestionList : resetSolve}
          nextLabel={!isRedo && activeSolveSource === "manual" && Number(pendingQuestions?.length) >= 2 ? t.backToQueue : undefined}
        >
          {redoReviewRecorded && <p className="msc-saved-msg" role="status">{t.reviewRecorded}</p>}
          {saveSuccess}
        </SessionEndPanel>
      ) : conversation.length === 0 && usageBlocked ? (
        <div className="msc-session-scroll">
          <UsageBlockedNotice
            reason={entitlement.reason}
            upgradeHint={t.upgradeHint}
            onOpenSubscription={() => handleTabChange("subscription")}
          />
        </div>
      ) : conversation.length === 0 && hasOlderSegments && !pendingQuestions ? (
        // S7: older segments exist and today's is empty — no greeting card, no desk, no big home box: the thread, a quiet
        // "due" line at the end and the same bubble composer. The first sentence starts a new segment exactly like the home box did.
        <div className="msc-conversation-column is-teacher-bubbles">
          <RootFlag name="teacher-bubbles" />
          <ConversationScroll contentKey={`thread:${showDueReview ? reviewDueCount : 0}`}>
            {threadLane(<>
              <TeacherThreadHistory source={teacherThread} currentSessionId={activeSessionId} theme={theme} MathText={MathText} pinBottom bubbles />
              {showDueReview && <TeacherDueEvent count={reviewDueCount} onStart={onStartReview!} />}
            </>)}
          </ConversationScroll>
          <ChatComposer
            showSocraticTutor
            canUploadImages={canUploadImages}
            chatImages={problemImages}
            maxImagesThisTurn={maxImagesThisTurn}
            aiBusy={aiBusy}
            chatImgError={imgError}
            onSelectImages={handleImageSelect}
            onRemoveImage={(index) => setProblemImages((previous) => previous.filter((_, itemIndex) => itemIndex !== index))}
            onOpenSubscription={() => handleTabChange("subscription")}
            chatInput={problemText}
            setChatInput={setProblemText}
            onSend={sendFromHome}
            onStop={onStopGenerating}
            VoiceInputButton={VoiceInputButton}
            placeholder={teacherThreadCopy.newTopicPlaceholder}
          />
        </div>
      ) : conversation.length === 0 ? (
        <div className="msc-conversation-column msc-welcome-state">
          <div className={`msc-conversation-scroll msc-welcome-scroll${pendingQuestions ? " has-results" : " is-empty"}`}>
            {!isRedo && <TeacherThreadHistory source={teacherThread} currentSessionId={activeSessionId} theme={theme} MathText={MathText} pinBottom />}
            {!pendingQuestions && (
              <div className="msc-welcome-copy">
                {isRedo ? (
                  <RedoPreparation
                    key={`${redoHistoryOwnerId}:${activeEntryId}`}
                    problemText={problemText}
                    problemImages={problemImages as RedoProblemImages}
                    redoTag={redoTag}
                    redoRecall={redoRecall}
                    recallImages={chatImages}
                    recallImageError={chatImgError}
                    VoiceInputButton={VoiceInputButton}
                    onSelectRecallImages={handleChatImageSelect}
                    onRemoveRecallImage={index => setChatImages(previous => previous.filter((_, i) => i !== index))}
                    busy={aiBusy}
                    canUploadImages={canUploadImages}
                    maxImages={maxImagesThisTurn}
                    imageError={imgError}
                    editingProblem={editingRedoProblem}
                    MathText={MathText}
                    onChangeProblem={(value) => {
                      setProblemText(value);
                    }}
                    onChangeRecall={setRedoRecall}
                    onSelectImages={handleImageSelect}
                    onRemoveImage={(index) => {
                      setProblemImages((previous) => previous.filter((_, itemIndex) => itemIndex !== index));
                    }}
                    onOpenSubscription={() => handleTabChange("subscription")}
                    onToggleEdit={() => setEditingRedoProblem((value) => !value)}
                    onStart={() => runTurn(null, true, chatImages, { redoRecall: redoRecall.trim() })}
                    explainDisabled={Boolean(aiBusy || chatImageBusy || redoReviewBusy)}
                    onBack={async () => {
                      if (await resetSolve() === false) return;
                      handleTabChange("notebooks");
                    }}
                    onSwitch={resetSolve}
                    onViewFullConversation={
                      canViewFullRedoConversation
                        ? () => onViewFullRedoConversation(activeEntry)
                        : undefined
                    }
                  />
                ) : (
                  <>
                    <section className="paper-home-sheet paper-sheet paper-torn">
                      <PencilFrame inset={10} />
                      <p className="paper-meta">{new Intl.DateTimeFormat(intlLocale(), { month: "long", day: "numeric", weekday: "short" }).format(new Date())}</p>
                      <h2>{greeting}</h2>
                      {showDueReview && <TeacherDueReviewPrompt count={reviewDueCount} onStart={onStartReview!} />}
          {!isRedo && (
            <HomeComposer
              canUploadImages={canUploadImages}
              images={problemImages}
              maxImages={maxImagesThisTurn}
              busy={aiBusy}
              imageError={imgError}
              onSelectImages={handleImageSelect}
              onRemoveImage={(index) => {
                setProblemImages((previous) => previous.filter((_, itemIndex) => itemIndex !== index));
              }}
              onOpenSubscription={() => handleTabChange("subscription")}
              value={problemText}
              onChange={(value) => {
                setProblemText(value);
              }}
              onSend={sendFromHome}
              onStop={onStopGenerating}
              VoiceInputButton={VoiceInputButton}
            />
          )}
                    </section>
                    {desk.desk && <>
                      <PencilWave width={520} />
                      <h2 className="paper-desk-title">{copy.desk}<Squiggle width={140} /></h2>
                      <div className="paper-desk-notes">
                        <LastStoppedCard candidate={lastStoppedSession} busy={lastStoppedBusy} onAction={onLastStoppedAction} />
                        {desk.reviewNote && <section className="paper-sheet paper-review-note"><PencilFrame /><h3>{copy.today}</h3><p className={reviewDueCount > 0 ? "paper-due-count" : "paper-meta"}>{reviewDueCount > 0 ? copy.due(reviewDueCount) : copy.noneDue}</p><button type="button" className="paper-text-button" onClick={() => { if (reviewDueCount > 0 && onStartReview) onStartReview(); else handleTabChange("notebooks"); }}>{reviewDueCount > 0 ? copy.review : copy.reviewList}</button></section>}
                      </div>
                    </>}
                  </>
                )}
              </div>
            )}
            <PendingQuestionsPanel
              questions={pendingQuestions}
              doneIds={questionDoneIds}
              selectedQuestionIds={selectedQuestionIds}
              onSelectionChange={onPendingQuestionSelection}
              onStartSelected={onStartSelectedQuestions}
              onTreatAsSingle={onTreatPendingAsSingle}
              MathText={MathText}
              busy={aiBusy}
            />
            {pendingQuestions && !isRedo && (
            <HomeComposer
              canUploadImages={canUploadImages}
              images={problemImages}
              maxImages={maxImagesThisTurn}
              busy={aiBusy}
              imageError={imgError}
              onSelectImages={handleImageSelect}
              onRemoveImage={(index) => {
                setProblemImages((previous) => previous.filter((_, itemIndex) => itemIndex !== index));
              }}
              onOpenSubscription={() => handleTabChange("subscription")}
              value={problemText}
              onChange={(value) => {
                setProblemText(value);
              }}
              onSend={sendFromHome}
              onStop={onStopGenerating}
              VoiceInputButton={VoiceInputButton}
            />
          )}
          </div>
        </div>
      ) : isRedo ? (
        <div className="msc-redo-layout">
          <div className="msc-conversation-column">
            <ConversationScroll contentKey={conversationContentKey} sendKey={studentMessageCount} sendScope={activeSessionId}>
              <ChatMessages
                theme={theme}
                sessionId={activeSessionId}
                conversation={conversation}
                aiBusy={aiBusy}
                solveThinkingPhase={solveThinkingPhase}
                thinkingStartedAt={thinkingStartedAt}
                liveStatusText={liveStatusText}
                thinkingSecondsById={thinkingSecondsById}
                apiError={apiError}
                apiErrorRefunded={apiErrorRefunded}
                retryContext={retryContext}
                onRetry={retryAssistantReply}
                onRedrawDiagram={onRedrawDiagram}
                onTeacherConsent={onTeacherConsent}
                onChooseChoice={chooseChoice}
                assistantMessageAccessory={reviewAccessory}
                onStartReview={onStartReview}
                reviewEnabled={reviewEnabled}
                onEditNodeAnnotation={onEditNodeAnnotation}
                MathText={MathText}
              />

            </ConversationScroll>
            {usageBlocked && !aiBusy ? <UsageBlockedNotice
              reason={entitlement.reason}
              upgradeHint={t.upgradeHint}
              onOpenSubscription={() => handleTabChange("subscription")}
            /> : <ChatComposer
              showSocraticTutor
              canUploadImages={canUploadImages}
              chatImages={chatImages}
              maxImagesThisTurn={maxImagesThisTurn}
              chatImageBusy={chatImageBusy}
              aiBusy={aiBusy}
              chatImgError={chatImgError}
              onSelectImages={handleChatImageSelect}
              onRemoveImage={(index) => setChatImages((previous) => previous.filter((_, itemIndex) => itemIndex !== index))}
              onOpenSubscription={() => handleTabChange("subscription")}
              chatInput={chatInput}
              setChatInput={setChatInput}
              onSend={sendFollowUp}
              sendBlocked={Boolean(reply.quote && !chatInput.trim())}
              quotePreview={<ReplyQuotePreview quote={reply.quote} onRemove={() => { reply.remove(); setQuoteFocusRequest(value => value + 1); }} status={reply.status} />}
              focusRequest={quoteFocusRequest}
              onStop={onStopGenerating}
              VoiceInputButton={VoiceInputButton}
              placeholder={followUpPlaceholder}
              inputLabel={awaitingCorrectAnswerClarification ? t.clarifyInput : t.roundInput}
              focusInput={awaitingCorrectAnswerClarification}
            />}
          </div>
        </div>
      ) : (
        <div className={`msc-conversation-column${bubbleView ? " is-teacher-bubbles" : ""}`}>
          {bubbleView && <RootFlag name="teacher-bubbles" />}
          <ConversationScroll contentKey={conversationContentKey} sendKey={studentMessageCount} sendScope={activeSessionId}>
            {threadLane(<>
            <TeacherThreadHistory source={teacherThread} currentSessionId={activeSessionId} theme={theme} MathText={MathText} bubbles={bubbleView} />
            {hasOlderSegments && <ThreadTimeRow value={(conversation[0] as { at?: string } | undefined)?.at ?? threadStartedAt} />}
            <QuestionQueueProgress
              questions={pendingQuestions}
              doneIds={questionDoneIds}
              selectedQuestionIds={selectedQuestionIds}
              onSelect={onSelectPendingQuestion}
              onBack={onBackToQuestionList}
            />
            <ChatMessages
              bubbles={bubbleView}
              theme={theme}
              sessionId={activeSessionId}
              conversation={conversation}
              aiBusy={aiBusy}
              solveThinkingPhase={solveThinkingPhase}
              thinkingStartedAt={thinkingStartedAt}
                liveStatusText={liveStatusText}
              thinkingSecondsById={thinkingSecondsById}
              apiError={apiError}
              apiErrorRefunded={apiErrorRefunded}
              retryContext={retryContext}
              onRetry={retryAssistantReply}
                onRedrawDiagram={onRedrawDiagram}
              onTeacherConsent={onTeacherConsent}
              onChooseChoice={chooseChoice}
                assistantMessageAccessory={reviewAccessory}
              onStartReview={onStartReview}
              reviewEnabled={reviewEnabled}
              onEditNodeAnnotation={onEditNodeAnnotation}
              MathText={MathText}
            />
            {saveSuccess}
            <QuestionConversationActions
              questions={pendingQuestions}
              doneIds={questionDoneIds}
              selectedQuestionIds={selectedQuestionIds}
              aiBusy={aiBusy}
              apiError={apiError}
              onNext={onSelectPendingQuestion}
              onBack={onBackToQuestionList}
            />
            </>)}
          </ConversationScroll>
          {usageBlocked && !aiBusy ? <UsageBlockedNotice
            reason={entitlement.reason}
            upgradeHint={t.upgradeHint}
            onOpenSubscription={() => handleTabChange("subscription")}
          /> : <ChatComposer
            showSocraticTutor
            canUploadImages={canUploadImages}
            chatImages={chatImages}
            maxImagesThisTurn={maxImagesThisTurn}
            chatImageBusy={chatImageBusy}
            aiBusy={aiBusy}
            chatImgError={chatImgError}
            onSelectImages={handleChatImageSelect}
            onRemoveImage={(index) => setChatImages((previous) => previous.filter((_, itemIndex) => itemIndex !== index))}
            onOpenSubscription={() => handleTabChange("subscription")}
            chatInput={chatInput}
            setChatInput={setChatInput}
            onSend={sendFollowUp}
            sendBlocked={Boolean(reply.quote && !chatInput.trim())}
            quotePreview={<ReplyQuotePreview quote={reply.quote} onRemove={() => { reply.remove(); setQuoteFocusRequest(value => value + 1); }} status={reply.status} />}
            focusRequest={quoteFocusRequest}
            onStop={onStopGenerating}
            VoiceInputButton={VoiceInputButton}
            placeholder={followUpPlaceholder}
            inputLabel={awaitingCorrectAnswerClarification ? t.clarifyInput : t.roundInput}
            focusInput={awaitingCorrectAnswerClarification}
          />}

        </div>
      )}
      {conversation.length > 0 && <SideChat sessionId={activeSessionId} conversation={conversation} MathText={MathText} aiBusy={aiBusy} entryInMenu={sessionActive && isValidElement(sessionActions)} />}
      {sessionActive && !isReviewConversation(conversation) && <PaperSolveSidebar problem={<><RichText text={problemSummary(problemText, problemImages)} MathText={MathText} /><ImagePreviewStrip images={problemImages} label={copy.question} /></>} />}
    </section>
    </ReplyQuoteProvider>
  );
}

export { HomeComposer } from "./HomeComposer.tsx";
