import Presence from "./ui/Presence.tsx";
import { practiceForbidLabels } from "../shared/practiceForbid.ts";
import SubjectRow, { ALL_SUBJECTS_KEY } from "./app/SubjectRow.tsx";
import useSolveStartSubject from "./app/runtime/useSolveStartSubject.ts";
import { buildAccountRouteProps, buildBackupRouteProps, buildSubscriptionRouteProps, buildMemoryRouteProps, buildHistoryRouteProps, buildReportRouteProps, buildSolveRouteProps, buildChatRouteProps, buildExplainRouteProps, buildWrongBookRouteProps, buildCardsRouteProps, buildNotebookRouteProps, buildReviewRouteProps } from "./app/runtime/routeRuntime.ts";
import ActiveSessionMenu from "./app/runtime/ActiveSessionMenu.tsx";
import useStudyViewModel from "./app/runtime/useStudyViewModel.ts";
import useReviewRuntime from "./review/useReviewRuntime.ts";
import useReviewChat from "./reviewChat/useReviewChat.ts";
import useTeacherResume from "./teacherThread/useTeacherResume.ts";
import type { ReviewItem } from "../shared/reviewChat.ts";
import useExplainNavigation from "./explain/useExplainNavigation.ts";
import useHistoryActions from "./history/useHistoryActions.ts";
import useFlashcardActions from "./flashcards/useFlashcardActions.ts";
import useWrongBookReviewActions from "./wrongBook/useWrongBookReviewActions.ts";
import useWrongBookActions from "./wrongBook/useWrongBookActions.ts";
import useHistoryPersistence from "./history/useHistoryPersistence.ts";
import useStudyBackupActions from "./backup/useStudyBackupActions.ts";
import useAppNavigation from "./app/runtime/useAppNavigation.ts";
import { ALL_TERM, CATEGORIES, OTHER_TERM, UNCLASSIFIED_TOPIC, SUBJECTS, SUBJECT_LABELS, SUBJECT_ORDER, DEFAULT_SOLVE_SUBJECT, DEFAULT_SUBJECT, FLASHCARD_SUBJECTS, showsSubjectRow } from "./study/subjects.ts";

import type { StudyCard, StudyDataRuntime } from "./study/runtimeTypes.ts";

import { makeLocalId, restoreHistoryMessages, persistedImageStateFromSession } from "./history/historyImages.ts";
import UsageBlockedNotice, { type UsageBlockedNoticeProps } from "./account/UsageBlockedNotice.tsx";

import { lazy, Suspense, useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { bindThinkingOwner } from "./ai/thinkingPreference.ts";
import { bindSocraticTutorOwner } from "./ai/socraticTutorPreference.ts";
import { notebooksCopy } from "./copy/notebooks.ts";

import { ACCOUNT_LOCAL_STORAGE_KEYS, writeAccountStorageValue } from "./account/localAccountStorage.ts";
import { mergeGeneratedCards } from "./flashcards/generatedCardStorage.ts";

import useExplainRouteContext from "./explain/useExplainRouteContext.ts";

import { getSessionGreeting } from "./solve/greeting.ts";

import {
  clearActiveBatchCheckJob,
} from "./solve/activeBatchCheckJob.ts";

import AddToHomeScreenPrompt from "./pwa/AddToHomeScreenPrompt.tsx";

import { useAuth } from "./auth/AuthContext.tsx";
import { useEntitlement } from "./account/EntitlementProvider.tsx";
import { useStudyData } from "./study/StudyDataProvider.tsx";
import { useBackupRuntime } from "./backup/useBackupController.tsx";
import { useCloudSyncRuntime } from "./cloud/useCloudSyncController.tsx";
import { chartColors, useAppTheme } from "./theme.ts";
import type { PracticeQuestion } from "./wrongBook/practiceJobs.ts";
import { maxImagesPerTurnForPlan } from "../shared/billing.ts";

import { LOCAL_HISTORY_LIMIT, getWrongBookImage, saveWrongBookImage } from "./localStudyStorage.ts";
import { restoreWrongBookEntryImages } from "./cloudWrongBookImages.ts";

import { AUTH_SESSION_MESSAGE } from "./auth/sessionRequest.ts";

import { useNotebookNavigator, useRouteTab, useTabNavigator } from "./app/routeGuards.tsx";

import RouteContent from "./app/RouteContent.tsx";
import { HELP_CENTER_ENABLED } from "./help/helpFeature.ts";
import { HelpOnboardingSurface } from "./help/OnboardingProvider.tsx";
import useChatThread from "./chat/useChatThread.ts";
import { notebookStudyUiEnabled } from "./notebookStudy/feature.ts";
import { notebookRequestContext } from "./notebookStudy/notebookStudyRuntime.ts";
import { notebookHistoryLabel } from "./notebookStudy/notebookStudyView.ts";
import { notebookSettingsRequest } from "./notebookStudy/notebookStudyApi.ts";
import { notebookStudyCopy } from "./copy/notebookStudy.ts";
import { getLocale } from "./i18n/locale.ts";
import type { NotebookStudySelection } from "./notebookStudy/types.ts";
import type { HistorySession } from "./history.ts";
import type { StoredHistorySession } from "./history/runtimeTypes.ts";
import { notebookStudyAccess } from "./notebookStudy/notebookStudyAccess.ts";
import useNotebookPracticeSaver from "./notebookStudy/useNotebookPracticeSaver.ts";
import useChatImagePicker from "./chat/useChatImagePicker.ts";
import useExplainSession from "./explain/useExplainSession.ts";
import useSolveSession from "./solve/useSolveSession.ts";

import { type ReviewItemView } from "./review/reviewQueue.ts";

import useQuestionQueue from "./solve/useQuestionQueue.ts";

import useModalFocus from "./ui/useModalFocus.ts";
import useWrongBookUiState from "./wrongBook/useWrongBookUiState.ts";
import useCardsUiState from "./flashcards/useCardsUiState.ts";
import useCardSourceSelection from "./flashcards/useCardSourceSelection.ts";

import useNotebooks from "./notebooks/useNotebooks.ts";
import NotebookPicker, { NotebookSavedNotice } from "./notebooks/NotebookPicker.tsx";
import useNotebookPicker from "./notebooks/useNotebookPicker.ts";
// 日历日按设备本地时区计算，见 study/dates.ts 的说明。

import AppShell, { AdvanceQuotaBanner, EntitlementLoading, QuotaAlertBanner, RouteGateLoading } from "./app/AppShell.tsx";
import { displayTerm } from "./i18n/terms.ts";
import { shellCopy } from "./copy/shell.ts";

// 做题入口保持同步加载；低频页面和带图表依赖的报告页按需加载，避免首屏把整套
// 订阅、备份、管理和图表代码一起下载。
const PaymentAdminPage = lazy(() => import("./payment/PaymentAdminPage.tsx"));
const NewDeviceImportPrompt = lazy(() => import("./backup/NewDeviceImportPrompt.tsx"));

export default function App() {
  const { accessToken, user, signOut, refreshSession, clearSession } = useAuth();
  const entitlementRuntime = useEntitlement();
  const studyDataRuntime = useStudyData();
  const backupRuntime = useBackupRuntime();
  const cloudRuntime = useCloudSyncRuntime();
  const {
    entitlement,
    entitlementLoadError,
    entitlementSyncing,
    subscriptionNotice,
    setSubscriptionNotice,
    usageCheckError,
    setUsageCheckError,
    quotaAlert,
    setQuotaAlert,
    paymentOrders,
    paymentOrdersLoading,
    paymentOrdersError,
    isAdmin,
    isAdminReady,
    productMode,
    productModeSaving,
    productModeError,
    allFreeMode,
    canUploadImages,
    localWrongBookImagesEnabled,
    cloudBackupEntitled,
    wrongBookImageCloudEntitled,
    usageBlocked,
    hasFeature,
    applyUsageResult,
    requestUsage,
    refreshEntitlement,
    retryEntitlement,
    refreshPaymentOrders,
    handleProductModeChange,
    handlePaymentActivated,
    setOrdersActive,
  } = entitlementRuntime;
  const {
    ready,
    entries,
    setEntries,
    flashcards,
    setFlashcards,
    customChaptersBySubject,
    setCustomChaptersBySubject,
    problemText,
    setProblemText,
    chatInput,
    setChatInput,
    historyOwnerId,
    historySessions,
    setHistorySessions,
    historyReady,
    setHistoryReady,
    historyPruneTotal,
    setHistoryPruneTotal,
    historyPruneAcknowledged,
    setHistoryPruneAcknowledged,
    historyPruneNoticeKey,
    localStorageStats,
    localStorageError,
    setLocalStorageError,
    refreshLocalStudyData,
    scheduleHistoryDeletionTombstones,
    persistEntries,
    persistFlashcards,
    persistCustomChapters,
    persistNotebooks,
    persistLastNotebook,
    replaceStudyCollections,
    isCurrentOwner,
  } = studyDataRuntime as StudyDataRuntime;
  const { notebooks, lastNotebookId } = studyDataRuntime as StudyDataRuntime;
  const notebooksRef = useRef(notebooks);
  notebooksRef.current = notebooks;
  // 异步备份解析/确认期间 React 可能已经重新渲染；导入合并必须读取
  // 确认瞬间的最新集合，不能把旧 render 闭包里的数组写回去覆盖新编辑。
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const flashcardsRef = useRef(flashcards);
  flashcardsRef.current = flashcards;
  const customChaptersBySubjectRef = useRef(customChaptersBySubject);
  customChaptersBySubjectRef.current = customChaptersBySubject;
  const {
    status: cloudBackupStatus,
    statusLoading: cloudBackupStatusLoading,
    statusError: cloudBackupStatusError,
    optIn: cloudBackupOptIn,
    syncing: cloudBackupSyncing,
    expired: cloudBackupExpired,
    refreshCloudBackupStatus,
    cancelCloudBackupStatus,
    handleCloudBackupToggle,
    handleManualCloudSync,
  } = backupRuntime;
  const cloudSyncState = cloudRuntime.state;
  // 页面级历史/错题操作仍调用 account runtime；controller 本身由 provider 持有。
  const theme = useAppTheme();
  const chart = useMemo(() => chartColors(theme), [theme]);
  // 做题页和聊天页各取各的问候池：同一句话放在两个去处，总有一边不合适。
  const [greetingChoice] = useState(() => getSessionGreeting({ scope: user?.id || "anonymous" }));
  const solveGreeting = greetingChoice.text;
  const [chatGreetingChoice] = useState(
    () => getSessionGreeting({ scope: user?.id || "anonymous", scene: "chat" })
  );
  const chatGreeting = chatGreetingChoice.text;
  // React Router 拥有 URL。tab 是 routeConfig 里那张路由表的 key，由当前
  // location 单向推导出来：没有第二份页面状态，也没有反向的 tab → URL 同步。
  const tab = useRouteTab();
  const navigateToTab = useTabNavigator();
  const navigateToNotebook = useNotebookNavigator();
  // 深度思考开关按账号记住选择；切换账号时重新读取。
  useLayoutEffect(() => { bindThinkingOwner(user?.id); }, [user?.id]);
  useLayoutEffect(() => { bindSocraticTutorOwner(user?.id); }, [user?.id]);
  const explainRouteContext = useExplainRouteContext();
  const explainRouteKeyRef = useRef(explainRouteContext.key);
  explainRouteKeyRef.current = explainRouteContext.key;
  const historyOwnerRef = useRef(historyOwnerId);
  historyOwnerRef.current = historyOwnerId;
  const previousTabRef = useRef(tab);
  const pageRef = useRef<HTMLElement | null>(null);
  const mineScrollTopRef = useRef(0);
  // 书架、历史、报告等页面的科目筛选；每次打开都从默认学科开始，随时可以切换。
  // 老师对话（solve 标签）不再用它：新对话一律以 general 开始（F21 K3a）。
  const [subject, setSubject] = useState(DEFAULT_SUBJECT);
  const handleSubjectChange = (key: string) => {
    clearActiveBatchCheckJob(user?.id);
    setSubject(key);
    try {
      if (user?.id) writeAccountStorageValue(user.id, ACCOUNT_LOCAL_STORAGE_KEYS.subject, key);
    } catch {}
  };
  // 老师对话开始时用的学科：默认 general；从错题重做 / 继续历史时用那道题自己的学科（F21 K3a）。
  const { solveStartSubject, handleSolveSubjectChange, syncSolveEntry } = useSolveStartSubject(handleSubjectChange);
  // 错题本/学习卡片列表页专用的"全部科目"视图开关；跟上面的 subject 分开存，
  // 这样在这两个 tab 选"全部"不会影响做题/讲题检查实际使用的科目
  const [subjectViewAll, setSubjectViewAll] = useState(false);

  const [stopConfirmAction, setStopConfirmAction] = useState<{ onConfirm: () => void } | null>(null);
  // P3：conversation 顶部管理入口——正在重命名哪一条活跃会话（历史列表自己
  // 的重命名态是 HistorySessionList 内部的 renamingId，两者互不相干）。
  const [renamingSessionMenuId, setRenamingSessionMenuId] = useState("");
  const stopConfirmDialogRef = useModalFocus(Boolean(stopConfirmAction), () => setStopConfirmAction(null));
  const [continuingHistoryId, setContinuingHistoryId] = useState("");
  const [historyFocusSessionId, setHistoryFocusSessionId] = useState("");
  const [historySearchRequested,setHistorySearchRequested]=useState(false);
  const newProblemBusyRef=useRef(false);
  const [wrongBookFocusEntryId, setWrongBookFocusEntryId] = useState("");
  const redoReviewSavedKeysRef = useRef(new Set());
  const redoReviewInFlightRef = useRef("");
  const reviewQueueRedoRef = useRef<{ kind: string; id: string; ownerId: string } | null>(null);
  // F19 R3: a review asked for before the study data and history were loaded (opening /review, or a tap during loading).
  const pendingReviewStartRef = useRef<{ newConversation: boolean } | null>(null);
  const [reviewStartRequest, setReviewStartRequest] = useState(0);
  // F19 R2: review data for each teacher turn; filled once useReviewChat exists (it needs the solve session).
  const reviewTurnContextRef = useRef<() => { dueReviewCount?: number; reviewItem?: ReviewItem }>(() => ({}));

  // 每轮图片上限跟随套餐：免费用户最多 3 张，付费/永久权益最多 4 张。
  // 这只是前端交互限制，真正的模型权限和额度仍由服务端校验。
  const maxImagesThisTurn = allFreeMode
    ? maxImagesPerTurnForPlan("max")
    : entitlement
    ? entitlement.maxImagesPerTurn
      ?? maxImagesPerTurnForPlan(entitlement.effectivePlanKey || entitlement.planKey)
    : maxImagesPerTurnForPlan("free");
  const [classificationEditorEntryId, setClassificationEditorEntryId] = useState<string | null>(null);

  // History text and local images stay in this browser's IndexedDB. Cloud history sync
  // strips image bytes; wrong-book cloud images use their own Pro/Max entitlement.
  const [addingHistoryId, setAddingHistoryId] = useState<string | null>(null);
  const { backupBusy, backupNotice, backupError, acknowledgeHistoryPrune, handleHistoryPruneExport, handleExportStudyBackup, handleImportStudyBackup, handleRestorePreMigrationSnapshot } = useStudyBackupActions({
    historyPruneNoticeKey,
    setHistoryPruneAcknowledged,
    setHistoryPruneTotal,
    historyOwnerId,
    scheduleHistoryDeletionTombstones,
    refreshLocalStudyData,
    notebooks,
    entries,
    flashcards,
    customChaptersBySubject,
    isCurrentOwner,
    historyPruneAcknowledged,
    replaceStudyCollections,
    user,
    historyOwnerRef,
    notebooksRef,
    entriesRef,
    flashcardsRef,
    customChaptersBySubjectRef,
    cloudRuntime: { schedule: cloudRuntime.schedule },
  });

  // 题目类型只保留用户按科目添加的自定义类型，以及“其他/未分类”。
  // 旧版内置的初三分类仍保留在历史数据中，但不再用于新增和编辑。
  const chaptersFor = (subjectKey: string) => [
    ...(customChaptersBySubject[subjectKey] || []),
    OTHER_TERM,
    UNCLASSIFIED_TOPIC,
  ];
  const allChapters = chaptersFor(subject);

  // 错题本、学习卡片的页面级 state 归各自 feature 所有（Phase 5），但仍然由 App
  // 调用，所以生命周期跟迁移前一样：离开 /wrong-book 或 /cards 再回来，草稿和
  // 已确认的卡片来源都还在。
  const {
    showQuickAdd,
    setShowQuickAdd,
    quickProblem,
    setQuickProblem,
    quickChapter,
    setQuickChapter,
    quickCategory,
    setQuickCategory,
    contentEditorEntryId,
    setContentEditorEntryId,
  } = useWrongBookUiState({
    defaultChapter: UNCLASSIFIED_TOPIC,
    defaultCategory: CATEGORIES[0],
  });

  // 学习卡片 tab：物理/化学/生物这类需要死记硬背的知识点，跟错题本分开存
  const {
    showAddCard,
    setShowAddCard,
    cardSubject,
    setCardSubject,
    cardChapter,
    setCardChapter,
    cardFront,
    setCardFront,
    cardBack,
    setCardBack,
    revealedIds,
    clearCardDraft,
    hideRevealed,
    reveal: revealCard,
  } = useCardsUiState({ defaultSubject: FLASHCARD_SUBJECTS[0] });
  // 卡片来源横跨 /wrong-book 与 /cards：勾选在错题本，使用在学习卡片，
  // 所以这份 state 活在两个 route 之上。正式选择和临时勾选分开，取消不丢上次选择。
  const cardSources = useCardSourceSelection({ subject });
  const notebookPicker = useNotebookPicker({ notebooks, lastNotebookId, persistLastNotebook });

  const CurrentUsageBlockedNotice = (props: UsageBlockedNoticeProps) => (
    <UsageBlockedNotice
      {...props}
      freePlan={(entitlement?.effectivePlanKey || entitlement?.planKey) === "free"}
    />
  );
  const { routeAccess, handleTabChange, routeGateMessage, notebookAdmissionPending } = useAppNavigation({
    tab,
    entitlement,
    allFreeMode,
    isAdmin,
    isAdminReady,
    pageRef,
    previousTabRef,
    mineScrollTopRef,
    cardSources: { pickMode: cardSources.pickMode, exitPickMode: cardSources.exitPickMode },
    setSubscriptionNotice,
    navigateToTab,
  });

  // 用户确认清理（无论是直接清理，还是导出后确认）之后：记下标记，把之前
  // 攒下的超额历史一次性清掉，然后恢复成自动裁剪。
  // StudyDataProvider 在 account runtime 中负责迁移、读取和历史生命周期。
  useEffect(() => {
    // 切换科目时，手动记一道的章节下拉框跟着重置成该科目第一个章节
    setQuickChapter(chaptersFor(subject)[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject]);

  // EntitlementProvider 负责权益、用量、管理员和 product mode 的 account runtime。
  // StudyDataProvider 负责 draft 的 account-scoped 写入。
  // 错题本的持久化和云端排队由 StudyDataProvider 统一拥有；页面只保留原调用语义。
  const persist = persistEntries;
  // 聊天记录也进历史，但用自己的 historyType：它既不是做题也不是讲题，
  // 混进做题历史的话，"继续对话"会把一段闲聊恢复到做题页的引导流程里。
  const { persistChatHistory, persistHistorySnapshot, persistExplainHistory } = useHistoryPersistence({
    historyOwnerId,
    historyPruneAcknowledged,
    scheduleHistoryDeletionTombstones,
    entries,
    flashcards,
    refreshLocalStudyData,
    setLocalStorageError,
    hasFeature,
    historyOwnerRef,
    explainRouteKeyRef,
    cloudRuntime: { schedule: cloudRuntime.schedule },
  });

  const notebookAccess = notebookStudyAccess(entitlement);
  const notebookUiAvailable = notebookStudyUiEnabled && notebookAccess.enabled;
  const notebookAdmissionRef = useRef({ ownerId: historyOwnerId, canStudy: false, notebooks });
  notebookAdmissionRef.current = { ownerId: historyOwnerId, canStudy: notebookAccess.writable, notebooks };
  const chatThread = useChatThread({
    accessToken,
    historyOwnerId,
    refreshSession,
    clearSession,
    authSessionMessage: AUTH_SESSION_MESSAGE,
    applyUsageResult,
    onQuotaExhausted: () => setSubscriptionNotice(
      entitlement?.pendingAdvanceApplied
        ? shellCopy.advanceExhausted
        : shellCopy.periodExhausted
    ),
    persistChatHistory,
    canPersistHistory: () => hasFeature("history"),
    makeSessionId: () => makeLocalId("chat-"),
    notebookStudyEnabled: notebookUiAvailable,
    notebookAuth: notebookUiAvailable ? { ownerId: historyOwnerId, currentOwnerId: () => historyOwnerRef.current } : undefined,
    getNotebookContext: selection => notebookRequestContext(selection, {
      enabled: notebookUiAvailable, canStudy: notebookAccess.writable,
      notebooks, entries, cards: flashcards, locale: getLocale(),
    }),
    confirmStop: (run) => {
      if (!allFreeMode && !isAdmin) setStopConfirmAction({ onConfirm: run });
      else run();
    },
  });

  // 聊天页的图片选择器归 chat feature；张数上限仍由 entitlement 决定。
  const chatImagePicker = useChatImagePicker({
    scope: chatThread.imageDraftScope,
    maxImagesThisTurn,
    getImages: () => chatThread.images,
    setImages: chatThread.setImages,
  });

  // Phase 7 起会话身份归 useSolveSession：它按原来的守卫顺序决定要不要写，
  // 再把 session 传进来。这里只剩 History 那一侧的写入。
  // 做题 / 拆题队列的整份 runtime 归 solve feature。两者仍然在 App 这一层调用，所以 SolveRoute 卸载不会带走会话：
  // 发起请求后去别的页面再回来，对话、在途请求、重试上下文都还在。查找错题是老师的工具，结果挂在老师回复上
  // （F20 H5b），不再有单独的批量检查 controller。
  const questionQueue = useQuestionQueue();
  // Home keeps the teacher conversation mounted but hidden while a teammate, group or room is open; the route is still `solve`.
  const [teacherVisible, setTeacherVisible] = useState(true);
  const solve = useSolveSession({
    accessToken,
    user,
    refreshSession,
    clearSession,
    allFreeMode,
    isAdmin,
    applyUsageResult,
    setSubscriptionNotice,
    maxImagesThisTurn,
    subject: solveStartSubject,
    defaultSolveSubject: DEFAULT_SOLVE_SUBJECT,
    defaultSubject: DEFAULT_SUBJECT,
    handleSubjectChange: handleSolveSubjectChange,
    handleTabChange,
    tab,
    teacherVisible,
    problemText,
    setProblemText,
    chatInput,
    setChatInput,
    setClassificationEditorEntryId,
    setStopConfirmAction,
    historyOwnerId,
    historySessions,
    restoreHistoryMessages,
    persistedImageStateFromSession,
    canPersistHistory: () => hasFeature("history"),
    persistHistorySnapshot,
    makeSessionId: () => makeLocalId("session-"),
    questionQueue,
    reviewTurnContext: () => reviewTurnContextRef.current(),
  });
  // 错题入口（重做 / 继续）清空后，下一次新对话回到 general。
  syncSolveEntry(solve.activeEntryId);

  // 讲题检查这边以前只存"第一轮检查"，追问完全不进历史；现在追问也要能
  // "继续对话"，所以改成跟做题一样、每轮追问后都用同一个稳定的会话对象重新写
  // 一次完整记录（同一个 session.id，覆盖保存）。
  //
  // Phase 6 起会话身份归 useExplainSession：它按原来的守卫顺序决定要不要建会话，
  // 再把 session 和规范化后的 question 传进来。这里只剩 History 那一侧的写入。
  // 讲题检查的整份 runtime（题目 / 讲解 / 反馈 / 追问 / 图片 / 请求生命周期 /
  // 会话身份）归 explain feature。仍然在 App 这一层调用，所以 ExplainRoute 卸载
  // 不会带走会话：发起检查后去别的页面再回来，反馈和在途请求都还在。
  const explain = useExplainSession({
    historyOwnerId,
    accessToken,
    refreshSession,
    clearSession,
    authSessionMessage: AUTH_SESSION_MESSAGE,
    subject,
    applyUsageResult,
    onQuotaExhausted: (reason) => setSubscriptionNotice(
      reason === "advance_pending_exhausted"
        ? shellCopy.advanceExhausted
        : shellCopy.periodExhausted
    ),
    canPersistHistory: () => hasFeature("history"),
    persistExplainHistory,
    makeSessionId: () => makeLocalId("explain-"),
    confirmStop: (run) => {
      if (!allFreeMode && !isAdmin) setStopConfirmAction({ onConfirm: run });
      else run();
    },
    maxImagesThisTurn,
    isCurrentContext: (contextKey) => (
      historyOwnerRef.current === historyOwnerId
      && explainRouteKeyRef.current === contextKey
    ),
  });
  const explainRef = useRef(explain);
  explainRef.current = explain;
  const explainContextHydrationRef = useRef("");
  const explainContextHydrationPendingRef = useRef("");

  // 历史记录页面点"继续对话"：不管这条历史有没有挂在错题本上，都能直接接着
  // 聊下去；做题和讲题检查两种类型分别还原到各自页面的状态里。
  const { rememberCustomChapter, addCustomChapter, addEntry, addManualWrongBookEntry, addGeneratedPracticeQuestion, saveExplainMissedPoint, saveExplainToBook, saveClassification, saveEntryStuckPoint, confirmEntryStuckPoint, clearEntryStuckPoint, saveWrongBookContent, renameWrongBookEntry } = useWrongBookActions({
    customChaptersBySubject,
    persistCustomChapters,
    historyOwnerId,
    entries,
    refreshLocalStudyData,
    setLocalStorageError,
    persist,
    accessToken,
    user,
    refreshSession,
    clearSession,
    chaptersFor,
    subject,
    localWrongBookImagesEnabled,
    setClassificationEditorEntryId,
    setContentEditorEntryId,
    solve: { getActiveSessionId: solve.getActiveSessionId, linkActiveSessionToEntry: solve.linkActiveSessionToEntry, lastSavedEntryId: solve.lastSavedEntryId, setSavedMsg: solve.setSavedMsg },
    explain,
    notebookPicker: { request: notebookPicker.request, markSaved: notebookPicker.markSaved },
  });

  const saveNotebookPractice = useNotebookPracticeSaver({
    ownerId: historyOwnerId, ownerRef: historyOwnerRef, canStudy: notebookUiAvailable && notebookAccess.writable,
    notebooks, entries, conversation: chatThread.conversation, sessionId: chatThread.sessionId, selection: chatThread.notebookStudy,
    picker: notebookPicker, addEntry,
  });

  const { continueHistorySession, resumeTeacherSilently, replaceHistoryContinuation, clearHistoryOpenError, isHistoryLinked, historyImageIdsForSession, handleAddHistoryToWrongBook, handleDeleteHistory, handleRenameHistory, handleClearHistory } = useHistoryActions({
    entries,
    flashcards,
    historyOwnerId,
    historySessions,
    setHistorySessions,
    historyPruneAcknowledged,
    scheduleHistoryDeletionTombstones,
    refreshLocalStudyData,
    setLocalStorageError,
    continuingHistoryId,
    setContinuingHistoryId,
    addingHistoryId,
    setAddingHistoryId,
    handleTabChange,
    handleSubjectChange,
    addEntry,
    solve: { resumeHistorySession: solve.resumeHistorySession, renameActiveSession: solve.renameActiveSession },
    explain: { resume: explain.resume, renameActiveSession: explain.renameActiveSession },
    chatThread: { resume: chatThread.resume },
    // 缺了 restoreConversation，本机只有摘要的旧对话永远取不回正文（见 docs/TEACHER_CHAT_SPACE_PLAN.md S2）。
    cloudRuntime: { schedule: cloudRuntime.schedule, restoreConversation: cloudRuntime.restoreConversation },
  });

  const openNotebookConversation = async (selection: NotebookStudySelection, signal?: AbortSignal) => {
    const current = () => !signal?.aborted && notebookAdmissionRef.current.ownerId === historyOwnerId
      && notebookAdmissionRef.current.canStudy && notebookAdmissionRef.current.notebooks.some(book => book.id === selection.notebookId);
    if (!notebookUiAvailable || !notebookAccess.writable
      || !notebooks.some(book => book.id === selection.notebookId)) return false;
    // Ownership is checked before leaving the current conversation. No automatic
    // cloud upload or backup preference change is hidden behind this action.
    const settings = await notebookSettingsRequest({ action: "get", notebookId: selection.notebookId }, {
      accessToken, getSession: refreshSession, onAuthFailure: clearSession, signal,
      ownerId: historyOwnerId, currentOwnerId: () => historyOwnerRef.current,
    });
    if (!settings.writable || !current()) return false;
    let opened = false;
    await replaceHistoryContinuation(async () => {
      if (!current()) return;
      opened = await chatThread.startNotebook(selection, signal);
      if (opened && current()) handleTabChange("chat", { search: "" });
    });
    return opened;
  };

  const { openExplainContext, openExplainFromSession, openExplainFromWrongBook } = useExplainNavigation({
    entries,
    notebooks,
    flashcards,
    historySessions,
    historyOwnerId,
    problemText,
    tab,
    explainRouteContext,
    explainRef,
    subject,
    handleSubjectChange,
    handleTabChange,
    solve: { getActiveSessionId: solve.getActiveSessionId, activeSubject: solve.activeSubject, conversation: solve.conversation, problemImages: solve.problemImages },
    explainContextHydrationRef,
    explainContextHydrationPendingRef,
    explainRouteKeyRef,
    historyOwnerRef,
  });

  // quality: 5 = 轻松想起来，3 = 想了一会儿但对了，0 = 还是不会
  const { updateReview, deleteEntriesConfirmed, deleteEntry, resetAll } = useWrongBookReviewActions({
    entries,
    historyOwnerId,
    refreshLocalStudyData,
    setLocalStorageError,
    persist,
    accessToken,
    user,
    refreshSession,
    clearSession,
    setClassificationEditorEntryId,
    setContentEditorEntryId,
    solve: { setLastSavedEntryId: solve.setLastSavedEntryId },
  });

  // 选择“记录本次复习结果”后，SM-2 进度和本次历史会话要一起结束。
  // 如果只更新错题本而留下 completed=false，下次重做仍会被误提示为“接着上次”。
  const finishRedoReview = async (id: string, quality: number) => {
    const sessionId = solve.getActiveSessionId();
    if (!id || !sessionId) return { ok: false, reviewSaved: false };
    const key = `${historyOwnerId}:${sessionId}:${id}`;
    if (redoReviewInFlightRef.current === key) return { ok: false, reviewSaved: false, busy: true };
    redoReviewInFlightRef.current = key;
    try {
      // F19 R3 (D-1): a redo no longer belongs to a review round, so recording it never moves a queue on or opens the next mistake.
      let reviewSaved = redoReviewSavedKeysRef.current.has(key);
      if (!reviewSaved) {
        reviewSaved = updateReview(id, quality);
        if (!reviewSaved) return { ok: false, reviewSaved: false };
        redoReviewSavedKeysRef.current.add(key);
      }
      const sessionSaved = await solve.completeActiveSession();
      return { ok: sessionSaved, reviewSaved: true };
    } finally {
      if (redoReviewInFlightRef.current === key) redoReviewInFlightRef.current = "";
    }
  };

  // StudyDataProvider 统一负责学习卡片的 account-scoped 持久化和云端排队。

  const { addFlashcard, updateCardReview, deleteCardsConfirmed, deleteFlashcard, toggleReveal } = useFlashcardActions({
    flashcards,
    persistFlashcards,
    setLocalStorageError,
    cardFront,
    cardBack,
    cardSubject,
    cardChapter,
    clearCardDraft,
    hideRevealed,
    revealCard,
  });

  const saveGeneratedCardsToNotebook = async (cards: StudyCard[], preferredNotebookId?: string) => {
    const cardSubjectLabel = String(cards[0]?.subject || currentSubjectLabel || notebooksCopy.subjectNames.general);
    const subjectKey = Object.entries(SUBJECTS).find(([, info]) => info.label === cardSubjectLabel)?.[0] || DEFAULT_SUBJECT;
    const choice = await notebookPicker.request({
      subjectKey,
      subjectName: displayTerm(cardSubjectLabel),
      preferredNotebookId,
      includeReason: false,
    });
    if (!choice) return null;
    const placedCards = cards.map((card) => ({
      ...card,
      notebookId: choice.notebookId,
      sectionId: choice.sectionId,
    }));
    const saved = persistFlashcards((current) => mergeGeneratedCards(current, placedCards) as StudyCard[]);
    if (saved) notebookPicker.markSaved(choice);
    return saved;
  };

  // quality: 5 = 轻松想起来，3 = 想了一会儿但对了，0 = 还是不会（复用跟错题本一样的 SM-2 引擎）
  const notebookActions = useNotebooks({
    notebooks,
    entries,
    cards: flashcards,
    persistNotebooks,
    persistEntries,
    persistCards: persistFlashcards,
    deleteEntries: deleteEntriesConfirmed,
    deleteCards: deleteCardsConfirmed,
  });

  // 「根据错题出题」出来的新题不挂在任何一条错题记录上（activeEntryId 保持为空），
  // 所以走的是普通做题流程；做完学生可以自己决定要不要把它也加进错题本。
  const openGeneratedPractice = async (question: PracticeQuestion) => {
    reviewQueueRedoRef.current = null;
    await replaceHistoryContinuation(async () => {
      const opened = await solve.startPractice({
        stem: String(question?.stem || ""),
        forbid: practiceForbidLabels(question?.answer),
      });
      if (opened) handleTabChange("solve");
    });
  };

  const { canReviewWrongBook, canReviewCards, reviewModel, resetSolveFromRoute } = useReviewRuntime({
    entries,
    flashcards,
    notebooks,
    historySessions,
    historyOwnerId,
    hasFeature,
    updateCardReview,
    updateWrongReview: updateReview,
    reviewQueueRedoRef,
    solve: { resetSolve: solve.resetSolve },
  });

  // F19 R2: review inside the teacher conversation. Same queue order and save functions as the review page.
  const reviewChat = useReviewChat({
    ownerId: historyOwnerId, ready: ready && historyReady, entries, flashcards, historySessions,
    items: reviewModel.items, dueItems: reviewModel.executableDueItems,
    updateCardReview, updateWrongReview: updateReview, canReviewCards, canReviewWrongBook,
    restoreEntryImages: wrongBookImageCloudEntitled && cloudBackupOptIn && accessToken
      ? entry => restoreWrongBookEntryImages({
        userId: historyOwnerId, entry, getImage: id => getWrongBookImage(historyOwnerId, id),
        saveImage: ({ id, blob }) => saveWrongBookImage({ ownerId: historyOwnerId, id, blob }),
        options: { accessToken, getSession: refreshSession, onAuthFailure: clearSession },
      }) : undefined,
    solve: { conversation: solve.conversation, getActiveSessionId: solve.getActiveSessionId, applyPageMessages: solve.applyPageMessages },
  });
  reviewTurnContextRef.current = reviewChat.requestContext;

  // 打开 App 接着今天的老师对话（C2，T4）：账号历史载入后做一次，静默、不切页。
  const { silentSessionId: silentResumeSessionId } = useTeacherResume({
    ownerId: historyOwnerId, historyReady, onHome: tab === "solve", sessions: historySessions,
    solveSessionId: solve.getActiveSessionId(),
    conversationEmpty: !solve.conversation?.length, redoActive: Boolean(solve.activeEntryId),
    reviewRunning: Boolean(reviewChat.view.active), reviewPaused: Boolean(reviewChat.view.paused),
    continuingHistoryId, chatInput,
    resume: (session, options) => resumeTeacherSilently(session as StoredHistorySession, options),
  });

  /**
   * F19 R3: every "Start review" outside the teacher conversation (home desk, shelf, notebook, /review, the chat page) goes here.
   * It opens the teacher page and starts today's review in the conversation; from outside the page it gets its own conversation.
   * Before the study data, history and plan are loaded, the start waits (pendingReviewStartRef) and runs once they are.
   * Nothing due and no stopped round: the shelf, where the due and mastered lists are.
   */
  const reviewDataReady = ready && historyReady && Boolean(entitlement || allFreeMode);
  const startReviewInChat = ({ replace = false, newConversation = true }: { replace?: boolean; newConversation?: boolean } = {}) => {
    clearHistoryOpenError();
    if (reviewDataReady && reviewModel.executableDueItems.length === 0 && !reviewChat.view.paused && !reviewChat.view.active) {
      navigateToTab("notebooks", { replace, search: "" });
      return;
    }
    if (tab !== "solve") navigateToTab("solve", { replace, search: "" });
    pendingReviewStartRef.current = { newConversation };
    setReviewStartRequest(value => value + 1);
  };
  useEffect(() => {
    const pending = pendingReviewStartRef.current;
    if (!pending || !reviewDataReady || tab !== "solve") return;
    pendingReviewStartRef.current = null;
    if (reviewModel.executableDueItems.length === 0 && !reviewChat.view.paused && !reviewChat.view.active) {
      navigateToTab("notebooks", { replace: true, search: "" });
      return;
    }
    void reviewChat.start({ newConversation: pending.newConversation });
    // reviewChat is a fresh object each render; the request counter and readiness decide when this runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewStartRequest, reviewDataReady, tab]);

  // 页面只通知 account runtime 当前是否打开订单/备份页；请求和取消由 provider 持有。
  useEffect(() => {
    setOrdersActive(tab === "mine");
  }, [setOrdersActive, tab]);

  useEffect(() => {
    // 云端数量只为有权读取云备份的账号加载（我的／备份页显示用）。
    if (!accessToken || !user?.id || (!cloudBackupEntitled && !cloudBackupExpired)) {
      cancelCloudBackupStatus();
      return undefined;
    }
    void refreshCloudBackupStatus().catch(() => null);
    return () => {
      cancelCloudBackupStatus();
    };
  }, [accessToken, cancelCloudBackupStatus, cloudBackupEntitled, cloudBackupExpired, refreshCloudBackupStatus, user?.id]);
  const { subjectEntries, subjectStats, activeList, masteredList, dueList, upcomingList, dueCount, weekAdded, struggling, wrongBookActiveList, wrongBookMasteredList, wrongBookDueList, wrongBookUpcomingList, scienceSubjectEntries, scienceStats, masteredCards, dueCards, upcomingCards, dueCardCount, viewMasteredCards, viewDueCards, viewUpcomingCards, subjectViewAllAvailable, subjectPillActiveKey, currentSubjectLabel, solveSubject, subjectSolveHistory, subjectExplainHistory, chatHistory, lastStoppedSession, handleLastStoppedAction } = useStudyViewModel({
    entries,
    flashcards,
    notebooks,
    historySessions,
    subject,
    solveStartSubject,
    subjectViewAll,
    chart,
    solve: { conversation: solve.conversation, activeSubject: solve.activeSubject },
    handleSubjectChange,
    continueHistorySession,
    setHistoryFocusSessionId,
    handleTabChange,
  });

  const accountRouteProps = buildAccountRouteProps({
    user, entitlement, paymentOrders, paymentOrdersLoading, paymentOrdersError, isAdmin, productMode, productModeSaving, productModeError, handleProductModeChange, refreshPaymentOrders, handleTabChange, cloudBackupEntitled, cloudBackupExpired, cloudBackupStatus, cloudBackupStatusLoading, signOut
  });
  const backupRouteProps = buildBackupRouteProps({
    notebooks, entries, flashcards, historySessions, localStorageStats, backupBusy, backupNotice, backupError, cloudBackupEntitled, cloudBackupExpired, cloudBackupOptIn, cloudBackupStatus, cloudBackupStatusLoading, cloudBackupSyncing, cloudBackupStatusError, cloudSyncState, handleCloudBackupToggle, handleManualCloudSync, handleTabChange, wrongBookImageCloudEntitled, handleExportStudyBackup, handleImportStudyBackup, handleRestorePreMigrationSnapshot, navigateToTab
  });
  const subscriptionRouteProps = buildSubscriptionRouteProps({
    entitlement, subscriptionNotice, handlePaymentActivated, refreshEntitlement, navigateToTab
  });
  const memoryRouteProps = buildMemoryRouteProps({
    navigateToTab, entries, setSubjectViewAll, setWrongBookFocusEntryId, navigateToNotebook, setHistoryFocusSessionId
  });

  const historyRouteProps = buildHistoryRouteProps({
    subject, historySessions, handleClearHistory, localStorageError, historyReady, subjectSolveHistory, subjectExplainHistory, chatHistory, handleDeleteHistory, handleRenameHistory, handleAddHistoryToWrongBook, addingHistoryId, isHistoryLinked, continueHistorySession, continuingHistoryId, historyFocusSessionId, navigateToTab, focusSearchRequested:historySearchRequested, onSearchFocused:()=>setHistorySearchRequested(false),
    ...(notebookUiAvailable ? { sessionLabel: (session: HistorySession) => notebookHistoryLabel(session, notebooks) } : {}),
  });
  const reportRouteProps = buildReportRouteProps({
    subject, scienceSubjectEntries, subjectEntries, subjectStats, scienceStats, chart, resetAll, entitlement, historySessions, flashcards, accessToken, refreshSession, clearSession, refreshEntitlement, navigateToTab, setSubjectViewAll, setWrongBookFocusEntryId, entries, navigateToNotebook, setHistoryFocusSessionId, solve, cardSources
  });

  /**
   * P3："Conversation 顶部也保留管理入口"——重命名/加入错题本/删除不能只能
   * 从历史列表操作，正在对话里的这一条也要能管理，不用先跳回历史再找到它。
   *
   * 复用跟历史列表完全相同的三个顶层写入函数（handleRenameHistory /
   * handleDeleteHistory / handleAddHistoryToWrongBook），不是又写一套——
   * 这样无论从哪个入口改，持久化和"当前活跃会话内存态同步"都只有一条路径。
   * 没有 activeId（还没开始过一条会话）或者 History 里还找不到这条记录
   * （比如第一条消息还没来得及落盘）时不渲染，不能替一个不存在的会话
   * 生成菜单。
   */
  const activeSessionMenu = (activeId: string) => {
    if (!activeId) return null;
    const session = historySessions.find((item) => item.id === activeId);
    if (!session) return null;
    return <ActiveSessionMenu
      activeId={activeId} session={session} isHistoryLinked={isHistoryLinked}
      renamingSessionMenuId={renamingSessionMenuId} setRenamingSessionMenuId={setRenamingSessionMenuId}
      handleRenameHistory={handleRenameHistory} handleAddHistoryToWrongBook={handleAddHistoryToWrongBook}
      addingHistoryId={addingHistoryId} handleDeleteHistory={handleDeleteHistory}
    />;
  };

  // Phase 7：做题页的 route props。做题、批量找错题、拆题队列三份 runtime 都活在
  // route 之上，这里只是把它们的视图数据和窄 actions 交给 Router。
  const solveRouteProps = buildSolveRouteProps({
    replyQuoteOwnerId: historyOwnerId,
    // 主页老师对话往上翻能看到的以前的段（只读，C1）。
    teacherThread: { ownerId: historyOwnerId, sessions: historySessions, restoreConversation: cloudRuntime.restoreConversation, fallbackImageIds: (session) => historyImageIdsForSession(session as never) },
    silentResumeSessionId,
    reviewDueCount: reviewModel.executableDueItems.length,
    // On the teacher page the opener, the desk card and the teacher's "Start review" start it in the conversation on screen.
    onStartReview: () => { void reviewChat.start(); },
    reviewChat,
    theme, solveSubject, solve, activeSessionMenu, localStorageError, allFreeMode, usageCheckError, lastStoppedSession, continuingHistoryId, handleLastStoppedAction, usageBlocked, entitlement, handleTabChange, canUploadImages, maxImagesThisTurn, problemText, setProblemText, chatInput, setChatInput, hasFeature, setLocalStorageError, entries, CurrentUsageBlockedNotice, solveGreeting, questionQueue, resetSolveFromRoute, openExplainFromSession, finishRedoReview, addManualWrongBookEntry
  });

  // Phase 6：聊天与讲题检查的 route props。两页的 runtime 都活在 route 之上，
  // 这里只是把它的视图数据和窄 actions 交给 Router。
  const chatRouteProps = buildChatRouteProps({
    replyQuoteOwnerId: historyOwnerId,
    theme, chatGreeting, chatThread, activeSessionMenu, localStorageError, allFreeMode, usageCheckError, usageBlocked, canUploadImages, maxImagesThisTurn, chatImagePicker, entitlement, CurrentUsageBlockedNotice, handleTabChange, hasFeature, onStartReview: () => startReviewInChat(),
    ...(notebookUiAvailable && chatThread.notebookStudy ? { notebookStudy: {
      selection: chatThread.notebookStudy,
      defaultSubjectKey: subject,
      name: notebooks.find(book => book.id === chatThread.notebookStudy?.notebookId)?.name || notebookStudyCopy.deletedNotebook,
      missing: !notebooks.some(book => book.id === chatThread.notebookStudy?.notebookId),
      writable: notebookAccess.writable && notebooks.some(book => book.id === chatThread.notebookStudy?.notebookId),
      onOpenNotebook: () => navigateToNotebook({ notebookId: chatThread.notebookStudy?.notebookId }),
      onSelectMode: chatThread.setNotebookMode,
      onOpenReview: target => {
        if (!notebookAdmissionRef.current.canStudy || !chatThread.notebookStudy
          || !notebookAdmissionRef.current.notebooks.some(book => book.id === chatThread.notebookStudy?.notebookId)) return;
        navigateToNotebook({ notebookId: chatThread.notebookStudy.notebookId, tab: target });
      },
      onSavePractice: saveNotebookPractice,
    } } : {}),
  });
  const explainRouteProps = buildExplainRouteProps({
    replyQuoteOwnerId: historyOwnerId,
    subject, activeSessionMenu, explain, allFreeMode, usageCheckError, usageBlocked, entitlement, handleTabChange, canUploadImages, maxImagesThisTurn, CurrentUsageBlockedNotice, saveExplainMissedPoint, saveExplainToBook
  });

  // Phase 5：错题本与学习卡片的 route props。跨 feature 动作集中在 actions 里，
  // 只暴露必要的几个动作，而不是把整个 App runtime 交给路由页面。
  const wrongBookRouteProps = buildWrongBookRouteProps({
    subject, subjectViewAll, wrongBookFocusEntryId, wrongBookActiveList, wrongBookMasteredList, wrongBookDueList, wrongBookUpcomingList, showQuickAdd, setShowQuickAdd, quickProblem, setQuickProblem, quickChapter, setQuickChapter, addCustomChapter, allChapters, quickCategory, setQuickCategory, addManualWrongBookEntry, classificationEditorEntryId, contentEditorEntryId, chaptersFor, allFreeMode, entitlement, entries, retryEntitlement, cardSources, setClassificationEditorEntryId, setContentEditorEntryId, deleteEntry, deleteEntriesConfirmed, saveClassification, saveWrongBookContent, renameWrongBookEntry, localWrongBookImagesEnabled, historyOwnerId, saveEntryStuckPoint, confirmEntryStuckPoint, clearEntryStuckPoint, openExplainFromWrongBook, solve, openGeneratedPractice, addGeneratedPracticeQuestion, navigateToTab
  });
  const cardsRouteProps = buildCardsRouteProps({
    cardSources, entries, allFreeMode, entitlement, retryEntitlement, viewDueCards, currentSubjectLabel, subjectViewAll, showAddCard, setShowAddCard, cardSubject, setCardSubject, cardChapter, setCardChapter, cardFront, setCardFront, cardBack, setCardBack, addFlashcard, viewUpcomingCards, revealedIds, toggleReveal, updateCardReview, deleteFlashcard, viewMasteredCards, subject, setSubjectViewAll, navigateToNotebook, saveGeneratedCardsToNotebook, navigateToTab
  });

  const notebookRouteProps = buildNotebookRouteProps({
    notebooks, entries, flashcards, wrongBookRouteProps, cardsRouteProps, hasFeature, notebookActions, navigateToTab,
    onStartReview: () => startReviewInChat(),
    // F19 R3 (D-2): the shelf lists what is due and what is mastered, for looking and deleting only.
    reviewLists: {
      dueItems: reviewModel.dueItems,
      masteredItems: reviewModel.masteredItems,
      onDelete: (item: ReviewItemView) => item.kind === "wrong" ? deleteEntry(item.id) : deleteFlashcard(item.id),
    },
    ...(notebookUiAvailable ? { study: {
      ownerId: historyOwnerId,
      canStudy: notebookAccess.writable,
      requestOptions: { accessToken, getSession: refreshSession, onAuthFailure: clearSession, ownerId: historyOwnerId, currentOwnerId: () => historyOwnerRef.current },
      historySessions, onContinue: (session: HistorySession) => { void continueHistorySession(session as StoredHistorySession); },
      onStart: openNotebookConversation,
      onOpenSubscription: () => handleTabChange("subscription"),
      onOpenBackup: () => handleTabChange("backup"),
      continuingHistoryId,
    } } : {}),
  });

  const reviewRouteProps = buildReviewRouteProps({
    onOpen: () => startReviewInChat({ replace: true }),
  });

  if (!routeAccess.allowed) {
    return <RouteGateLoading message={routeGateMessage} />;
  }

  if (tab === "admin") {
    if (!isAdminReady) return <RouteGateLoading message={shellCopy.checkingAdmin} />;
    if (isAdmin) return <PaymentAdminPage onBack={() => navigateToTab("mine")} />;
    return <RouteGateLoading message={shellCopy.returning} />;
  }

  return (
    <AppShell
      tab={tab}
      theme={theme}
      historySessions={historySessions}
      currentSessionId={tab === "solve" ? solve.getActiveSessionId() : tab === "explain" ? explain.sessionId : tab === "chat" ? chatThread.sessionId : undefined}
      onContinueHistorySession={continueHistorySession}
      onSearchHistory={()=>{setHistorySearchRequested(true);handleTabChange("history");}}
      onNewProblem={()=>{
        if(!hasFeature("solve")){handleTabChange("solve");return;}
        const run=async()=>{
          if(newProblemBusyRef.current)return;
          newProblemBusyRef.current=true;
          try{await replaceHistoryContinuation(async()=>{if(await resetSolveFromRoute())handleTabChange("solve");});}
          catch{setLocalStorageError(shellCopy.newProblemFailed);}
          finally{newProblemBusyRef.current=false;}
        };
        if(solve.aiBusy&&!allFreeMode&&!isAdmin)setStopConfirmAction({onConfirm:()=>void run()});
        else void run();
      }}
      entitlementSyncing={entitlementSyncing}
      entitlement={entitlement}
      onTabChange={handleTabChange}
      hasFeature={hasFeature}
      notebookStudyPreview={notebookUiAvailable}
      dueCount={dueCount}
      dueCardCount={dueCardCount}
      reviewDueCount={reviewModel.executableDueItems.length}
      headerControls={(
        showsSubjectRow(tab) && (
          <SubjectRow
            options={[
              ...(subjectViewAllAvailable ? [{ key: ALL_SUBJECTS_KEY, label: displayTerm(ALL_TERM) }] : []),
              ...SUBJECT_ORDER.map((key) => ({ key, label: displayTerm(SUBJECTS[key].label) })),
            ]}
            activeKey={subjectViewAll ? ALL_SUBJECTS_KEY : subjectPillActiveKey}
            disabled={!entitlement}
            onSelect={(key) => {
              if (key === ALL_SUBJECTS_KEY) { setSubjectViewAll(true); return; }
              if (subjectViewAllAvailable) setSubjectViewAll(false);
              handleSubjectChange(key);
            }}
          />
        )
      )}
      pageRef={pageRef}
      pageClassName={`msc-page${tab === "solve" || tab === "chat" || tab === "teammates" || tab === "explain" ? " msc-page-session" : ""}${tab === "solve" || tab === "teammates" ? " msc-page-mates" : ""}`}
      stopConfirmAction={stopConfirmAction}
      stopConfirmDialogRef={stopConfirmDialogRef}
      onDismissStopConfirm={() => setStopConfirmAction(null)}
    >
      <AddToHomeScreenPrompt
        hasStudySession={historyReady && historySessions.length > 0}
        theme={theme}
      />
      <Suspense fallback={null}><NewDeviceImportPrompt
        key={user?.id || "anonymous"}
        userId={user?.id}
        localReady={ready}
        historyReady={historyReady}
        accountReady={Boolean(entitlement)}
        cloudSync={cloudBackupEntitled || cloudBackupExpired}
        accountCreatedAt={user?.created_at}
        localCounts={{
          entries: entries.length,
          flashcards: flashcards.length,
          history: historySessions.length,
        }}
        onOpenBackup={() => handleTabChange("backup")}
      /></Suspense>
      {HELP_CENTER_ENABLED && <HelpOnboardingSurface />}
      {!allFreeMode && entitlement?.pendingAdvance && !["mine", "subscription"].includes(tab) && (
        <AdvanceQuotaBanner
          pendingAdvance={entitlement.pendingAdvance}
          onOpenMine={() => handleTabChange("mine")}
        />
      )}
      {!allFreeMode && entitlement && <QuotaAlertBanner alert={quotaAlert} onDismiss={() => setQuotaAlert(null)} />}
      <Presence>{notebookPicker.requestState && (
        <NotebookPicker
          request={notebookPicker.requestState}
          notebooks={notebooks}
          lastNotebookId={lastNotebookId}
          reasons={CATEGORIES}
          onCreate={notebookActions.create}
          onConfirm={notebookPicker.confirm}
          onCancel={notebookPicker.cancel}
        />
      )}</Presence>
      {notebookPicker.notice && (
        <NotebookSavedNotice
          choice={notebookPicker.notice}
          onView={(notebookId) => {
            notebookPicker.dismissNotice();
            navigateToNotebook({ notebookId });
          }}
          onDismiss={notebookPicker.dismissNotice}
        />
      )}
      {tab !== "help" && (!entitlement || notebookAdmissionPending) ? (
        <EntitlementLoading error={entitlementLoadError} onRetry={retryEntitlement} />
      ) : tab !== "help" && !ready ? (
        <div className="msc-empty">{shellCopy.loadingShort}</div>
      ) : (
        <RouteContent
          runtime={{
            account: accountRouteProps,
            backup: backupRouteProps,
            subscription: subscriptionRouteProps,
            history: historyRouteProps,
            report: reportRouteProps,
            memory: memoryRouteProps,
            notebooks: notebookRouteProps,
            review: reviewRouteProps,
            chat: chatRouteProps,
            explain: explainRouteProps,
            solve: solveRouteProps,
            onTeacherVisibleChange: setTeacherVisible,
          }}
        />
      )}
    </AppShell>
  );
}
