import useStudyViewModel from "../useStudyViewModel.ts";
import useReviewRuntime from "../../../review/useReviewRuntime.ts";
import type { ReviewChatControls } from "../../../reviewChat/useReviewChat.ts";
import useExplainNavigation from "../../../explain/useExplainNavigation.ts";

import useWrongBookActions from "../../../wrongBook/useWrongBookActions.ts";

import useAppNavigation from "../useAppNavigation.ts";
import { UNCLASSIFIED_TOPIC, UNFILLED_REASON, SUBJECTS } from "../../../study/subjects.ts";

import type { StudyDataRuntime } from "../../../study/runtimeTypes.ts";

import UsageBlockedNotice, { type UsageBlockedNoticeProps } from "../../../account/UsageBlockedNotice.tsx";

import VoiceInputButton from "../../../VoiceInputButton.tsx";

import { useEntitlement } from "../../../account/EntitlementProvider.tsx";

import { useTimeTheme } from "../../../theme.ts";

import { LocalStudyStorageError } from "../../../localStudyStorage.ts";

import useSolveSession from "../../../solve/useSolveSession.ts";

import useQuestionQueue from "../../../solve/useQuestionQueue.ts";
import MathText from "../../../ui/MathText.tsx";

import type { RouteRuntime } from "../../RouteContent.tsx";
import type { TeacherThreadSource } from "../../../teacherThread/useTeacherThread.ts";

export type SolveRouteContext = {
  replyQuoteOwnerId?: string;
  /** F19 R2: review in the teacher conversation. */
  reviewChat?: ReviewChatControls;
  /** 老师对话往上翻能看到的以前的段（只读）。 */
  teacherThread?: TeacherThreadSource;
  /** 打开 App 时静默接上的那一段的 id（HomePage 据此不把手机用户顶进老师窗格）。 */
  silentResumeSessionId?: string;
  reviewDueCount?: number;
  onStartReview?: () => void;
  theme: ReturnType<typeof useTimeTheme>;
  solveSubject: ReturnType<typeof useStudyViewModel>["solveSubject"];
  solve: ReturnType<typeof useSolveSession>;
  activeSessionMenu: (id: string) => React.ReactNode;
  localStorageError: StudyDataRuntime["localStorageError"];
  allFreeMode: ReturnType<typeof useEntitlement>["allFreeMode"];
  usageCheckError: ReturnType<typeof useEntitlement>["usageCheckError"];
  lastStoppedSession: ReturnType<typeof useStudyViewModel>["lastStoppedSession"];
  continuingHistoryId: string;
  handleLastStoppedAction: ReturnType<typeof useStudyViewModel>["handleLastStoppedAction"];
  usageBlocked: ReturnType<typeof useEntitlement>["usageBlocked"];
  entitlement: ReturnType<typeof useEntitlement>["entitlement"];
  handleTabChange: ReturnType<typeof useAppNavigation>["handleTabChange"];
  canUploadImages: ReturnType<typeof useEntitlement>["canUploadImages"];
  maxImagesThisTurn: number;
  problemText: StudyDataRuntime["problemText"];
  setProblemText: StudyDataRuntime["setProblemText"];
  chatInput: StudyDataRuntime["chatInput"];
  setChatInput: StudyDataRuntime["setChatInput"];
  hasFeature: ReturnType<typeof useEntitlement>["hasFeature"];
  setLocalStorageError: StudyDataRuntime["setLocalStorageError"];
  entries: StudyDataRuntime["entries"];
  CurrentUsageBlockedNotice: React.ComponentType<UsageBlockedNoticeProps>;
  solveGreeting: string;
  questionQueue: ReturnType<typeof useQuestionQueue>;
  resetSolveFromRoute: ReturnType<typeof useReviewRuntime>["resetSolveFromRoute"];
  openExplainFromSession: ReturnType<typeof useExplainNavigation>["openExplainFromSession"];
  finishRedoReview: (id: string, quality: number) => Promise<{ ok: boolean; reviewSaved: boolean; busy?: boolean }>;
  addManualWrongBookEntry: ReturnType<typeof useWrongBookActions>["addManualWrongBookEntry"];
};

export function buildSolveRouteProps({
  replyQuoteOwnerId = "",
  teacherThread,
  silentResumeSessionId,
  reviewChat, reviewDueCount, onStartReview, theme, solveSubject, solve, activeSessionMenu, localStorageError, allFreeMode, usageCheckError, lastStoppedSession, continuingHistoryId, handleLastStoppedAction, usageBlocked, entitlement, handleTabChange, canUploadImages, maxImagesThisTurn, problemText, setProblemText, chatInput, setChatInput, hasFeature, setLocalStorageError, entries, CurrentUsageBlockedNotice, solveGreeting, questionQueue, resetSolveFromRoute, openExplainFromSession, finishRedoReview, addManualWrongBookEntry
}: SolveRouteContext): RouteRuntime["solve"] {
  return {
    replyQuoteOwnerId,
    teacherThread,
    silentResumeSessionId,
    redoHistory: solve.redoHistory,
    redoHistoryOwnerId: solve.redoHistoryOwnerId,
    redoRecallDraft: solve.redoRecall,
    setRedoRecallDraft: solve.setRedoRecall,
    reviewChat,
    reviewDueCount,
    onStartReview,
    theme,
    SUBJECTS,
    solveSubject,
    activeEntryId: solve.activeEntryId,
    sessionActions: activeSessionMenu(solve.getActiveSessionId()),
    localStorageError,
    usageCheckError: allFreeMode ? "" : usageCheckError,
    conversation: solve.conversation,
    sessionId: solve.getActiveSessionId(),
    sessionCompleted: solve.sessionCompleted,
    completionPending: solve.completionPending,
    completionError: solve.completionError,
    activeDurationMs: solve.activeDurationMs,
    lastStoppedSession,
    lastStoppedBusy: continuingHistoryId === lastStoppedSession?.session?.id,
    onLastStoppedAction: handleLastStoppedAction,
    usageBlocked,
    entitlement,
    handleTabChange,
    canUploadImages,
    problemImages: solve.problemImages,
    maxImagesThisTurn,
    setProblemImages: solve.setProblemImages,
    imgError: solve.imgError,
    problemText,
    setProblemText,
    aiBusy: solve.aiBusy,
    onRedrawDiagram: solve.redrawDiagram,
    onTeacherConsent: solve.acceptTeacherOffer,
    onChooseChoice: solve.acceptTeacherChoice,
    solveThinkingPhase: solve.solveThinkingPhase,
    thinkingStartedAt: solve.thinkingStartedAt,
    liveStatusText: solve.liveStatusText,
    thinkingSecondsById: solve.thinkingSecondsById,
    chatImages: solve.chatImages,
    chatImageBusy: solve.chatImageBusy,
    chatImgError: solve.chatImgError,
    setChatImages: solve.setChatImages,
    chatInput,
    setChatInput,
    apiError: solve.apiError,
    apiErrorRefunded: solve.apiErrorRefunded,
    retryContext: solve.retryContext,
    savedMsg: solve.savedMsg,
    hasFeature,
    savingEntry: solve.savingEntry,
    setLocalStorageError,
    setLastSavedEntryId: solve.setLastSavedEntryId,
    setSavingEntry: solve.setSavingEntry,
    UNCLASSIFIED_TOPIC,
    UNFILLED_REASON,
    setSavedMsg: solve.setSavedMsg,
    lastSavedEntryId: solve.lastSavedEntryId,
    entries,
    LocalStudyStorageError,
    UsageBlockedNotice: CurrentUsageBlockedNotice,
    MathText,
    VoiceInputButton,
    greeting: solveGreeting,
    activeSolveSource: solve.activeSolveSource,
    pendingQuestions: questionQueue.pendingQuestions,
    selectedQuestionIds: questionQueue.selectedQuestionIds,
    questionDoneIds: questionQueue.doneIds,
    homeworkStalledIds: solve.homeworkStalledIds,
    actions: {
      runTurn: solve.runTurn,
      stopGenerating: solve.stopSolveGeneration,
      retry: solve.retryAssistantReply,
      setNodeAnnotation: solve.setNodeAnnotation,
      reset: resetSolveFromRoute,
      selectProblemImages: solve.handleImageSelect,
      selectChatImages: solve.handleChatImageSelect,
      toggleSessionCompleted: solve.toggleSessionCompleted,
      openExplain: openExplainFromSession,
      finishRedoReview,
      addEntry: addManualWrongBookEntry,
      selectHomeworkIssue: solve.handleHomeworkIssueSelect,
      sendHomeworkFeedback: solve.handleHomeworkFeedback,
      retryHomeworkCheck: solve.retryHomeworkCheck,
      selectPendingQuestion: solve.handlePendingQuestionSelect,
      setPendingQuestionSelection: questionQueue.setSelectedQuestionIds,
      startSelectedQuestions: solve.handlePendingQuestionsStart,
      treatPendingAsSingle: solve.handleTreatPendingAsSingle,
      backToQuestionList: solve.backToQuestionList,
      hasResumableRedoSession: solve.hasResumableRedoSession,
      viewFullRedoConversation: solve.viewFullRedoConversation,
    },
  };
}
