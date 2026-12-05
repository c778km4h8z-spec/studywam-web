import { hasUnreadyDraftImages } from "../images/studyImagePreupload.ts";
import { studyImageUploadCopy } from "../copy/studyImageUpload.ts";
import { currentSearchChoice, searchForTurn } from "../search/searchPreference.ts";
import { answerSearchMetadata, mergeSearchUpdate, withSearchMetadata, type SearchMetadata, type SearchMessageMetadata, type SearchUpdate } from "../search/searchMetadata.ts";
import { diagramCopy } from "../copy/diagram.ts";
import { studentDiagramText } from "../../shared/diagramMessage.ts";
import type { TeachingReplySnapshot } from "../../shared/teachingReply.ts";
import { useEffect, useRef, useState } from "react";
import { recordAnswerMemory } from "../memory/recordAnswerMemory.ts";
import type { TeacherStreamEvent } from "../teacherTools/teacherTurn.ts";
import { clearTeacherTurn, handleTeacherStreamEvent } from "../teacherTools/teacherTurnStore.ts";
import { lastLearnerMessageId, withExplainCheckOnMessage } from "../teacherTools/explainOnMessage.ts";
import type { ExplainCheckEvent } from "../../shared/teacherTools.ts";
import { aiErrorMessage, askClaude, isRetryableAiError, stopStudyReply, retryStudyReplyCancellations } from "../ai/studyApi.ts";
import { attachmentOwnerFromToken } from "../ai/attachmentReferences.ts";
import { finishReplyRecovery, forgetSessionReplyRecoveries, listReplyRecoveries, recoveryMatchesHistory, stopReplyRecovery, findStoppedReplyRecovery, type ReplyRecoveryRecord } from "../ai/replyRecoveryStorage.ts";
import { readAllHistorySessionsRaw } from "../localStudyStorage.ts";
import { replyStopMessage, type ReplyStopOutcome } from "../ai/replyStop.ts";
import { replyRecoveryCopy } from "../copy/replyRecovery.ts";
import { historyRequestMessages } from "../ai/historyRequest.ts";
import { latestUserMessageHasImages, phaseForStudyProgress } from "../ui/statusPhrases.ts";
import { requestContentFor } from "../solve/evaluationMarker.ts";
import { generalConversationContent } from "../solve/generalConversation.ts";
import { makeMessageId } from "../messageId.ts";
import { currentThinkingChoice, thinkingForTurn } from "../ai/thinkingPreference.ts";
import { beginStudyTiming, timeLocalMessageSave } from "../ai/studyTiming.ts";
import { incompleteReply, requireQuestionSave, requireReplySave } from "../ai/replyLifecycle.ts";
import { checkpointReplyOnHide, ReplyDeparture } from "../ai/replyDeparture.ts";
import type { CompressedStudyImage } from "../images/imageCompression.ts";
import type { StudyMode } from "../ai/studyApi.ts";
import type { AuthFailureCallback, AuthSessionGetter } from "../auth/sessionRequest.ts";
import { createNotebookBoundAuth, type NotebookAuthScope } from "../notebookStudy/notebookBoundAuth.ts";
import { solveSessionCopy } from "../copy/solveSession.ts";
import { conversationCopy as cc } from "../copy/conversation.ts";
import { CHAT_IMAGES_ONLY } from "../ai/modelText.ts";
import type { NotebookStudyMode } from "../../shared/notebookStudy.ts";
import { notebookSelection } from "../notebookStudy/notebookStudyView.ts";
import type { NotebookStudySelection, NotebookStudyRequestContext } from "../notebookStudy/types.ts";
import { formatQuotedReply, quotedReplyRequest, quotedReplySourceMatches, type QuotedReplyReference } from "../../shared/quotedReply.ts";
import { getLocale } from "../i18n/locale.ts";
import { readTeacherProfile } from "../teammates/teacherProfile.ts";

// 聊天消息：canonical 全文留在 conversation/历史里，发给 provider 的只是 apiContent。
// 字段比这里列的多（历史恢复回来的消息还带 imageIds 等），所以用索引签名放开。
export interface ChatMessage extends SearchMessageMetadata {
  webSearch?: boolean;
  /** 这一轮发送时固定的深度思考选择（只在学生消息上）。 */
  thinking?: boolean;
  id: string;
  role: string;
  apiContent: unknown;
  displayText?: string;
  diagrams?: import("../../shared/diagramMessage.ts").StoredDiagram[];
  hasInlineDiagram?: true;
  generationStatus?: string;
  imageDataUrls?: string[];
  imageObjects?: ChatMessageImage[];

  [key: string]: unknown;
}

// 待发送的图片就是压缩后的完整对象：dataUrl 预览，base64/mediaType 组请求体，blob 计时。
type ChatImage = CompressedStudyImage;

// 消息上挂的图片可能是新压缩的完整对象，也可能是历史恢复回来的、只有 base64/dataUrl
// 的记录（没有 blob）；askClaude 的计时入参本来就全可选，所以按这个宽松形状收。
interface ChatMessageImage {
  blob?: Blob;
  base64?: string;
  [key: string]: unknown;
}

interface ChatSessionRecord {
  id?: string;
  createdAt?: string;
  problem?: string;
  title?: string;
  hadImage?: boolean;
  persistedMessageImageIds?: unknown;
  [key: string]: unknown;
}

// 重试上下文：要么带着 base/replyMessageId 重跑这一轮，要么只补存历史（save）。
interface ChatRetryContext {
  base?: ChatMessage[];
  replyMessageId?: string;
  /** The offer token of a consent turn; a retry sends the same one (in memory only). */
  toolConsent?: { token: string };
  save?: () => Promise<void>;
  isCurrent?: () => boolean;
  [key: string]: unknown;
}

interface UseChatThreadOptions {
  accessToken: string;
  historyOwnerId?: string;
  refreshSession: AuthSessionGetter;
  clearSession: AuthFailureCallback;
  authSessionMessage: string;
  applyUsageResult: (usage: unknown) => void;
  onQuotaExhausted?: (reason: string) => void;
  persistChatHistory?: (
    session: ChatSessionRecord | null,
    messages: ChatMessage[],
    belongs: () => boolean,
  ) => Promise<boolean | undefined> | undefined;
  makeSessionId: () => string;
  confirmStop?: (run: () => void) => void;
  /** Explicit legacy caller capability; the full app provides local history. */
  canPersistHistory?: () => boolean;
  notebookStudyEnabled?: boolean;
  notebookAuth?: NotebookAuthScope;
  getNotebookContext?: (selection: NotebookStudySelection) => NotebookStudyRequestContext | undefined;
}

/**
 * 聊天页自己的一条对话线。
 *
 * 刻意不复用做题页的 runTurn：那条路上挂着拆题、错题提取、批量查错、错题本
 * 保存、重做流程，全是聊天用不到、又必须逐个绕开的东西——之前把两者压在同一
 * 个 runTurn 里，就是靠一个 chatting 布尔量在五处地方分叉，最后还漏了一处，
 * 让请求函数引用到了作用域外的变量。这里只保留一条对话真正需要的：发一轮、
 * 停一轮、失败重来、存进历史。
 *
 * 学科固定为 general、模式固定为 chat：聊天不挂靠任何学科，「其他」是另一回事。
 */
export default function useChatThread({
  accessToken,
  historyOwnerId,
  refreshSession,
  clearSession,
  authSessionMessage,
  applyUsageResult,
  onQuotaExhausted,
  persistChatHistory,
  makeSessionId,
  confirmStop,
  canPersistHistory,
  notebookStudyEnabled = false,
  notebookAuth,
  getNotebookContext,
}: UseChatThreadOptions) {
  const [conversation, setConversation] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [images, setImages] = useState<ChatImage[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [errorRefunded, setErrorRefunded] = useState(false);
  const [retryContext, setRetryContext] = useState<ChatRetryContext | null>(null);
  const [phase, setPhase] = useState("preparing");
  // The teacher's own line while it works (P6). Shown only while waiting; never stored in the reply, history or the cloud.
  const [liveStatusText, setLiveStatusText] = useState("");
  const [notebookStudy, setNotebookStudy] = useState<NotebookStudySelection | null>(null);
  const notebookStudyRef = useRef<NotebookStudySelection | null>(null);
  const notebookContextRef = useRef(getNotebookContext);
  notebookContextRef.current = getNotebookContext;
  const notebookAuthRef = useRef(notebookAuth);
  notebookAuthRef.current = notebookAuth;
  const controllerRef = useRef<AbortController | null>(null);
  const sessionRef = useRef<ChatSessionRecord | null>(null);
  const requestSequenceRef = useRef(0);
  const navigationEpochRef = useRef(0);
  const partialRepliesRef = useRef(new Map<string, TeachingReplySnapshot>());
  const owner = historyOwnerId || attachmentOwnerFromToken(accessToken) || "";
  const ownerRef = useRef(owner);
  ownerRef.current = owner;
  const sessionOwnerRef = useRef(owner);
  const activeRecoveryRef = useRef<{ ownerId: string; generationKey: string; sessionId: string; studentMessageId: string; replyMessageId: string; stopOutcome?: ReplyStopOutcome; completed?: true } | null>(null);
  const resumeRetryLookupRef = useRef<object | null>(null);
  const recoveryRef = useRef<() => Promise<void>>(async () => {});
  const recoveringRef = useRef(false);
  const mountedRef = useRef(true);
  const departure = useRef(new ReplyDeparture()).current;
  useEffect(() => checkpointReplyOnHide(departure), [departure]);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; controllerRef.current?.abort(); controllerRef.current = null; partialRepliesRef.current.clear(); }; }, []);
  useEffect(() => {
    if (sessionOwnerRef.current === owner) return;
    sessionOwnerRef.current = owner;
    requestSequenceRef.current += 1;
    controllerRef.current?.abort(); controllerRef.current = null;
    sessionRef.current = null; activeRecoveryRef.current = null;
    notebookStudyRef.current = null; setNotebookStudy(null);
    setConversation([]); setImages([]); setInput(""); setBusy(false); setError(""); setRetryContext(null);
  }, [owner]);
  useEffect(() => {
    const recover = () => { queueMicrotask(() => { void recoveryRef.current(); }); };
    const visible = () => { if (document.visibilityState === "visible") recover(); };
    recover(); window.addEventListener("online", recover); window.addEventListener("pageshow", recover); document.addEventListener("visibilitychange", visible);
    return () => { window.removeEventListener("online", recover); window.removeEventListener("pageshow", recover); document.removeEventListener("visibilitychange", visible); };
  }, [owner]);

  const resetConversation = async (signal?: AbortSignal) => {
    navigationEpochRef.current += 1;
    const leaving = departure.beforeLeave();
    if (leaving && !await leaving) return false;
    if (signal?.aborted) return false;
    controllerRef.current?.abort();
    controllerRef.current = null;
    partialRepliesRef.current.clear();
    sessionRef.current = null;
    notebookStudyRef.current = null;
    setNotebookStudy(null);
    setConversation([]);
    setInput("");
    setImages([]);
    setBusy(false);
    setError("");
    setErrorRefunded(false);
    setRetryContext(null);
    setPhase("preparing");
    return true;
  };
  const reset = () => resetConversation();

  const startNotebook = async (selection: NotebookStudySelection, signal?: AbortSignal) => {
    if (!notebookStudyEnabled || signal?.aborted || !await resetConversation(signal) || signal?.aborted) return false;
    notebookStudyRef.current = { ...selection };
    setNotebookStudy(notebookStudyRef.current);
    return true;
  };

  const setNotebookMode = (studyMode: NotebookStudyMode) => {
    if (!notebookStudyEnabled || !notebookStudyRef.current || busy || controllerRef.current || departure.saving) return;
    notebookStudyRef.current = { ...notebookStudyRef.current, studyMode };
    setNotebookStudy(notebookStudyRef.current);
    if (sessionRef.current) sessionRef.current.studyMode = studyMode;
  };

  /** The teacher moved the notebook study mode mid-answer: it applies to the next turn, so the request already in flight is untouched. */
  const applyTeacherPlacement = (placement: { notebookId: string; studyMode: NotebookStudyMode }) => {
    const selected = notebookStudyRef.current;
    if (!notebookStudyEnabled || !selected || selected.notebookId !== placement.notebookId || selected.studyMode === placement.studyMode) return false;
    notebookStudyRef.current = { ...selected, studyMode: placement.studyMode };
    setNotebookStudy(notebookStudyRef.current);
    if (sessionRef.current) sessionRef.current.studyMode = placement.studyMode;
    return true;
  };

  const request = async (base: ChatMessage[], replyMessageId: string = makeMessageId(), timing = beginStudyTiming(), retryFailed = false, toolConsent?: { token: string }) => {
    resumeRetryLookupRef.current = null;
    const controller = new AbortController();
    const requestSession = sessionRef.current;
    const requestOwner = ownerRef.current;
    // Select before admission. Never fall back after a durable task fails.
    const persistentRequest = canPersistHistory ? canPersistHistory() : Boolean(persistChatHistory);
    const generationKey = `${requestSession?.id}:${base.at(-1)?.id}`;
    const sequence = ++requestSequenceRef.current;
    const belongs = () => ownerRef.current === requestOwner && sessionRef.current === requestSession && requestSequenceRef.current === sequence;
    const current = () => belongs() && controllerRef.current === controller && !controller.signal.aborted;
    controllerRef.current = controller;
    activeRecoveryRef.current = persistentRequest ? { ownerId: requestOwner, generationKey, sessionId: String(requestSession?.id || ""), studentMessageId: String(base.at(-1)?.id || ""), replyMessageId } : null;
    setBusy(true);
    setError("");
    setErrorRefunded(false);
    let assistantId = "";
    const retainedText = conversation.find(message => message.id === replyMessageId)?.displayText || "";
    // Restored history keeps the old retry placeholder: only drafts produced in
    // this runtime retain their graph cards while the next request is pending.
    const retainedReply: TeachingReplySnapshot = partialRepliesRef.current.get(replyMessageId)
      || { apiContent: retainedText, displayText: retainedText };
    let replySnapshot: TeachingReplySnapshot = retainedReply;
    let searchMetadata: SearchMetadata = {};
    // What memory searches looked up; kept on the finished reply too (shown above it on this visit).
    const memoryRecall: string[] = [];
    const partialReply = (id: string): ChatMessage[] => {
      const partial: ChatMessage[] = incompleteReply(base, id, "");
      if (id) partial[partial.length - 1] = { ...partial[partial.length - 1], ...replySnapshot, ...searchMetadata };
      return partial;
    };
    let completed: ChatMessage[] | null = null;
    let recoveryJobId: string | undefined;
    let departing = false;
    // timeLocalMessageSave 在没有计时痕迹时可能返回 undefined；保存中的 promise 只用来判等。
    let saving: Promise<unknown> | null = null;
    const save = (messages: ChatMessage[]) => {
      // persistChatHistory 可选传入：没传时这里返回 undefined，requireReplySave
      // 照样放行；标注成 Promise 只是满足它的入参类型，运行时不变。
      const pending = timeLocalMessageSave(replyMessageId, () => requireReplySave(
        () => persistChatHistory?.(requestSession, messages, belongs) as Promise<boolean | undefined>,
      )).then(async saved => { if (persistentRequest && completed && messages === completed && requestOwner) await finishReplyRecovery(requestOwner, generationKey, recoveryJobId); return saved; });
      saving = pending;
      void pending.finally(() => { if (saving === pending) saving = null; }).catch(() => {});
      return pending;
    };
    const releaseDeparture = departure.register(async () => {
      departing = true;
      controller.abort();
      const snapshot = completed || partialReply(assistantId);
      setConversation(snapshot);
      setError(completed ? solveSessionCopy.keptSaving : solveSessionCopy.stoppedKept);
      setRetryContext(completed ? null : { base, replyMessageId });
      setBusy(true);
      try {
        await (saving || save(snapshot));
        releaseDeparture();
        if (completed && belongs()) setError("");
        return belongs();
      } catch {
        if (belongs()) {
          setError(solveSessionCopy.saveFailedNoSwitch);
          setRetryContext({ save: async () => { await save(snapshot); releaseDeparture(); }, isCurrent: belongs });
        }
        return false;
      } finally { if (belongs()) setBusy(false); }
    }, async () => { if (!belongs()) return false; await (saving || save(completed || partialReply(replyMessageId))); return belongs(); });
    try {
      // canonical 的 base 完整保留在 conversation/History 里；发给 provider 的
      // 只是按 token 预算截取的最近一段（P3：canonical history 与 model
      // context 分离，续聊几十轮不会让请求体无限增长）。
      // Long conversations send the first question, a summary of the older turns and the recent turns (task B).
      const apiMessages = await historyRequestMessages({
        messages: base.map((message) => ({ role: message.role, content: requestContentFor({ ...message, evaluation: undefined }) })),
        ids: base.map((message) => String(message.id || "")), ownerId: owner, sessionId: sessionRef.current?.id || "", mode: "chat",
        auth: { accessToken, getSession: refreshSession, signal: controller.signal }, onUsage: applyUsageResult,
      });
      if (!current()) return;
      // This message only: an image sent earlier in the conversation does not make every later wait say "reading".
      const hasImages = latestUserMessageHasImages(apiMessages as any[]);
      const selectedNotebook = notebookStudyRef.current;
      const notebookContext = notebookStudyEnabled && selectedNotebook
        ? notebookContextRef.current?.(selectedNotebook) : undefined;
      const boundAuth = notebookStudyEnabled && selectedNotebook ? createNotebookBoundAuth({
        ownerId: notebookAuthRef.current?.ownerId || "",
        currentOwnerId: notebookAuthRef.current?.currentOwnerId || (() => ""),
        getSession: refreshSession, onAuthFailure: clearSession,
      }, controller) : undefined;
      boundAuth?.assertCurrent();
      setLiveStatusText("");
      setPhase(hasImages ? "reading" : "reasoning");
      assistantId = replyMessageId;
      clearTeacherTurn(assistantId);
      let streamStarted = false;
      if (assistantId) {
        setConversation([
          ...base,
          {
            id: assistantId,
            role: "assistant",
            ...retainedReply, ...searchMetadata,
            ...(retainedReply.displayText || retainedReply.diagrams?.length || retainedReply.hasInlineDiagram
              ? { generationStatus: "incomplete" } : {}),
            imageDataUrls: [],
          },
        ]);
      }
      // Process termination may dispatch no pagehide. Save the original turn
      // before its admission, then let askClaude persist the immutable task ID.
      await requireQuestionSave(() => save(partialReply(replyMessageId)));
      if (!current()) return;
      const result = await askClaude(
        apiMessages,
        "general",
        // 聊天是运行时真实存在的模式，但 StudyMode 只列了做题/讲解/批量批改；
        // 这里只做类型标注，不改运行时传值。
        "chat" as StudyMode,
        accessToken,
        "default",
        {
          getSession: boundAuth ? boundAuth.getSession : refreshSession,
          onAuthRetry: () => setError(authSessionMessage),
          onAuthFailure: boundAuth ? boundAuth.onAuthFailure : clearSession,
          signal: controller.signal,
          timing,
          timingMessageId: replyMessageId,
          generationKey,
          retryFailed,
          onRecoveryJob: (jobId: string) => { recoveryJobId = jobId; },
          recovery: persistentRequest ? { ownerId: requestOwner, sessionId: String(requestSession?.id || ""), studentMessageId: String(base.at(-1)?.id || ""), replyMessageId, kind: "reply",
            snapshot: { session: requestSession, base, subject: "general", model: "default" } } : undefined,
          thinking: thinkingForTurn(base),
          webSearch: searchForTurn(base),
          teacherProfile: readTeacherProfile(requestOwner) || undefined,
          onSearch: (update: SearchUpdate) => {
            if (!current()) return;
            searchMetadata = mergeSearchUpdate(searchMetadata, update);
            if (!streamStarted) setPhase(update.status === "searching" ? "searching" : "reasoning");
            setConversation(messages => messages.map(message => message.id === assistantId ? withSearchMetadata(message, searchMetadata, update.status === "searching") : message));
          },
          toolConsent,
          // The teacher's explanation check: its notes go on the learner message this reply answers, in the screen and in what is saved.
          onExplainCheck: (check: ExplainCheckEvent) => {
            if (!current()) return;
            const studentId = lastLearnerMessageId(base);
            if (!studentId) return;
            base = withExplainCheckOnMessage(base, studentId, check);
            setConversation(messages => withExplainCheckOnMessage(messages, studentId, check));
          },
          // The teacher using a tool, offering a costly action, pointing to a next step or switching the book mode.
          onTeacherEvent: (event: TeacherStreamEvent) => {
            if (!current()) return;
            handleTeacherStreamEvent(event, { messageId: assistantId, setPhase: streamStarted ? undefined : setPhase, applyPlacement: applyTeacherPlacement });
          },
          // Memory searches: "recalling…" while one runs, then what was looked up above the reply.
          onRecall: (update: { status: "recalling" | "done"; query?: string }) => {
            if (!current()) return;
            if (!streamStarted) setPhase(update.status === "recalling" ? "recalling" : "reasoning");
            if (update.query) memoryRecall.push(update.query);
            if (update.query) setConversation(messages => messages.map(message => message.id === assistantId
              ? { ...message, memoryRecall: [...((message as { memoryRecall?: string[] }).memoryRecall || []), update.query!] } : message));
          },
          notebookContext,
          timingImages: base.flatMap(message => message.imageObjects || []),
          replyContext: {
            student: studentDiagramText(base),
            evaluation: false,
            conversationDiagramCompatibility: true,
            retained: retainedReply,
          },
          onReply: assistantId
            ? (projected: TeachingReplySnapshot, delivery?: "initial" | "delta" | "stop") => {
                if (!belongs() || controllerRef.current !== controller || (delivery !== "stop" && !current())) return;
                replySnapshot = projected;
                partialRepliesRef.current.set(replyMessageId, projected);
                if (delivery === "delta" && !streamStarted) {
                  streamStarted = true;
                  setLiveStatusText("");
                  setPhase("composing");
                }
                setConversation((currentMessages) => currentMessages.map((message) => message.id === assistantId
                  ? { ...message, ...projected, diagrams: projected.diagrams, hasInlineDiagram: projected.hasInlineDiagram,
                      ...(delivery === "delta" ? { generationStatus: undefined } : {}) }
                  : message));
              }
            : undefined,
          onStatus: (text: string) => {
            if (current() && !streamStarted) setLiveStatusText(text);
          },
          onProgress: (progress: unknown) => {
            if (current() && !streamStarted) setPhase(phaseForStudyProgress(progress, { hasImages }));
          },
        }
      );
      if (!current()) return;
      setPhase("composing");
      if (result.usage) applyUsageResult(result.usage);
      recordAnswerMemory(assistantId || replyMessageId, result.memory);
      // 聊天同样让模型带一个历史标题回来，否则历史记录里全是"未命名"。
      const reply = result.reply;
      if (!reply) throw new Error(aiErrorMessage(null));
      // 标题要求只随第一条消息发出；后续轮次模型偶尔也会写标题行，不能拿它改掉历史标题。
      if (reply.title && sessionRef.current && base.filter((message) => message.role === "user").length === 1) {
        sessionRef.current.title = reply.title;
      }
      const next: ChatMessage[] = [
        ...base,
        {
          id: assistantId || replyMessageId,
          role: "assistant",
          ...answerSearchMetadata(result),
          ...(memoryRecall.length ? { memoryRecall: [...memoryRecall] } : {}),
          apiContent: reply.apiContent,
          displayText: reply.displayText,
          ...(reply.diagrams ? { diagrams: reply.diagrams } : {}),
          imageDataUrls: [],
        },
      ];
      completed = next;
      if (activeRecoveryRef.current?.generationKey === generationKey) activeRecoveryRef.current.completed = true;
      partialRepliesRef.current.delete(replyMessageId);
      setConversation(next);
      setError("");
      setRetryContext(null);
      setPhase("finalizing");
      // 回复已经拿到了：等待状态到此结束。下面只是把历史落盘，
      // 再继续显示"正在思考"就是在描述一件没发生的事。
      setBusy(false);
      await save(next);
      releaseDeparture();
    } catch (e) {
      if (departing) return;
      if (!belongs() || controllerRef.current !== controller) return;
      if (completed) {
        setError(solveSessionCopy.keptHistoryFailed);
        setRetryContext({ save: async () => { await save(completed as ChatMessage[]); releaseDeparture(); }, isCurrent: belongs });
        return;
      }
      const partial = partialReply(assistantId);
      setConversation(partial);
      try { await save(partial); releaseDeparture(); } catch { /* Keep the partial in memory; never label it synced. */ }
      if (!belongs()) return;
      if (controller.signal.aborted) {
        setError(persistentRequest ? replyStopMessage(activeRecoveryRef.current?.stopOutcome) : solveSessionCopy.stoppedKept);
        setRetryContext(null);
        return;
      }
      const failure = e as { reason?: string; usageRefunded?: boolean };
      setError(aiErrorMessage(e));
      setErrorRefunded(failure?.usageRefunded === true);
      setRetryContext(isRetryableAiError(e) ? { base, replyMessageId, ...(toolConsent ? { toolConsent } : {}) } : null);
      if (failure?.reason === "quota_exhausted" || failure?.reason === "advance_pending_exhausted") onQuotaExhausted?.(failure.reason);
    } finally {
      // 同 useSolveSession：旧请求的收尾不得清掉新请求的 busy。
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setBusy(false);
      }
    }
  };

  const send = async (textOverride?: string, quote?: QuotedReplyReference, options?: { toolConsent?: { token: string } }) => {
    const text = (textOverride ?? input).trim();
    const turnImages = textOverride === undefined || quote ? images : [];
    if (hasUnreadyDraftImages(turnImages)) { setError(studyImageUploadCopy.wait); return; }
    if ((!text && !turnImages.length) || busy || controllerRef.current || departure.saving) return;
    if (quote && (!text || !quotedReplySourceMatches(quote, sessionRef.current?.id || "", conversation))) return;
    resumeRetryLookupRef.current = null;
    const displayText = quote ? formatQuotedReply(quote, text, getLocale()) : text || cc.imageOnly;
    const requestText = quote ? quotedReplyRequest(displayText, quote) : text;
    const timing = beginStudyTiming();
    const isFirst = conversation.length === 0;
    if (isFirst) {
      sessionRef.current = {
        id: makeSessionId(),
        createdAt: new Date().toISOString(),
        problem: text || cc.imageChat,
        title: "",
        hadImage: turnImages.length > 0,
        ...(notebookStudyEnabled && notebookStudyRef.current ? {
          notebookId: notebookStudyRef.current.notebookId,
          studyMode: notebookStudyRef.current.studyMode,
        } : {}),
      };
    }
    const apiContent = isFirst
      ? generalConversationContent(text, turnImages)
      : turnImages.length
        ? [
            ...turnImages.map((image) => ({
              type: "image",
              source: { type: "base64", media_type: image.mediaType, data: image.base64 },
            })),
            { type: "text", text: requestText || CHAT_IMAGES_ONLY },
          ]
        : requestText;
    const base: ChatMessage[] = [
      ...conversation,
      {
        id: makeMessageId(),
        role: "user",
        apiContent,
        displayText,
        imageDataUrls: turnImages.map((image) => image.dataUrl).filter(Boolean),
        imageObjects: turnImages,
        thinking: currentThinkingChoice(),
        ...(currentSearchChoice() ? { webSearch: true } : {}),
      },
    ];
    setConversation(base);
    if (textOverride === undefined || quote) { setInput(""); setImages([]); }
    setPhase("preparing");
    await request(base, undefined, timing, false, options?.toolConsent);
  };

  const retry = async () => {
    if (!retryContext || busy || departure.saving) return;
    if (retryContext.save) {
      setBusy(true);
      try { await retryContext.save(); if (retryContext.isCurrent?.()) { setRetryContext(null); setError(""); } }
      catch { if (retryContext.isCurrent?.()) setError(solveSessionCopy.historyStillUnsaved); }
      finally { if (retryContext.isCurrent?.()) setBusy(false); }
      return;
    }
    await request(retryContext.base as ChatMessage[], retryContext.replyMessageId as string, beginStudyTiming(), true, retryContext.toolConsent);
  };

  const stop = () => {
    const run = () => {
      const recovery = activeRecoveryRef.current;
      if (recovery?.completed) return;
      const selectedSession = sessionRef.current;
      const navigationEpoch = navigationEpochRef.current;
      const currentStop = () => mountedRef.current && ownerRef.current === recovery?.ownerId && activeRecoveryRef.current === recovery
        && sessionRef.current === selectedSession && navigationEpochRef.current === navigationEpoch;
      if (recovery) recovery.stopOutcome = "pending";
      if (recovery) setRetryContext(current => current?.save && current.isCurrent?.() ? current : null);
      if (recovery) void stopStudyReply(recovery.ownerId, recovery.generationKey, accessToken, { cancelMode: "chat", recovery: { ...recovery, kind: "reply", snapshot: {} }, isCurrent: () => ownerRef.current === recovery.ownerId }).then(receipt => {
        recovery.stopOutcome = receipt?.providerStartedAt ? "started" : "queued";
        if (currentStop()) setError(replyStopMessage(recovery.stopOutcome));
      }).catch(() => { if (currentStop()) setError(replyStopMessage(recovery.stopOutcome)); });
      controllerRef.current?.abort();
    };
    if (confirmStop) confirmStop(run);
    else run();
  };

  // 历史记录里点"继续对话"：把那条聊天恢复成当前这条线，接着往下聊。
  const resume = async (session: ChatSessionRecord, restoredMessages: ChatMessage[]) => {
    navigationEpochRef.current += 1;
    const leaving = departure.beforeLeave();
    if (leaving && !await leaving) return;
    controllerRef.current?.abort();
    controllerRef.current = null;
    partialRepliesRef.current.clear();
    sessionRef.current = {
      id: session.id,
      createdAt: session.createdAt,
      problem: session.problem,
      title: session.title,
      hadImage: session.hadImage,
      persistedMessageImageIds: session.persistedMessageImageIds,
      ...(Object.hasOwn(session, "notebookId") ? { notebookId: session.notebookId } : {}),
      ...(Object.hasOwn(session, "studyMode") ? { studyMode: session.studyMode } : {}),
    };
    notebookStudyRef.current = notebookStudyEnabled ? notebookSelection(session) : null;
    setNotebookStudy(notebookStudyRef.current);
    setConversation(restoredMessages);
    setInput("");
    setImages([]);
    setBusy(false);
    setError("");
    setErrorRefunded(false);
    const last = restoredMessages.at(-1);
    if (last?.generationStatus === "incomplete") setError(cc.replyUnfinishedCheck);
    const pending = last?.generationStatus === "incomplete" ? { base: restoredMessages.slice(0, -1), replyMessageId: last.id } : null;
    const checkStopped = pending && (canPersistHistory ? canPersistHistory() : Boolean(persistChatHistory));
    setRetryContext(checkStopped ? null : pending);
    setPhase("preparing");
    if (pending && checkStopped) {
      const lookup = {}; resumeRetryLookupRef.current = lookup;
      const selectedSession = sessionRef.current;
      const owner = ownerRef.current, navigationEpoch = navigationEpochRef.current;
      let stopped;
      try {
        stopped = await findStoppedReplyRecovery(owner, "chat", String(session.id || ""),
          String(pending.base.at(-1)?.id || ""), String(pending.replyMessageId || ""));
      } catch { /* Missing/unknown receipts never imply cancellation. */ }
      if (!mountedRef.current || ownerRef.current !== owner || sessionRef.current !== selectedSession
        || navigationEpochRef.current !== navigationEpoch || resumeRetryLookupRef.current !== lookup) return;
      setRetryContext(stopped ? null : pending);
      if (stopped) setError(replyRecoveryCopy.stopped);
    }
    queueMicrotask(() => { void recoveryRef.current(); });
  };

  recoveryRef.current = async () => {
    if (!(canPersistHistory ? canPersistHistory() : Boolean(persistChatHistory))) return;
    const recoveryOwner = ownerRef.current;
    const selectedSession = sessionRef.current;
    const navigationEpoch = navigationEpochRef.current;
    const belongs = () => mountedRef.current && ownerRef.current === recoveryOwner && sessionRef.current === selectedSession && navigationEpochRef.current === navigationEpoch && !controllerRef.current;
    if (!mountedRef.current || !recoveryOwner || controllerRef.current || recoveringRef.current) return;
    recoveringRef.current = true;
    try {
      await retryStudyReplyCancellations(recoveryOwner, accessToken, { isCurrent: () => ownerRef.current === recoveryOwner });
      if (!belongs()) return;
      const records = await listReplyRecoveries(recoveryOwner, "chat");
      if (!belongs()) return;
      const recordsForSession = records.filter(record => record.kind !== "teammate" && (record.state === "pending" || record.state === "complete")
        && (!sessionRef.current || record.sessionId === sessionRef.current.id));
      const record: ReplyRecoveryRecord | undefined = recordsForSession[0];
      if (!record) return;
      const history = await readAllHistorySessionsRaw(recoveryOwner);
      if (!belongs()) return;
      if (!history.some(session => session.id === record.sessionId)) { await forgetSessionReplyRecoveries(recoveryOwner, record.sessionId); return; }
      const stored = history.find(session => session.id === record.sessionId)!;
      if (!recoveryMatchesHistory(record, stored)) { await stopReplyRecovery(recoveryOwner, record.generationKey); return; }
      if (!sessionRef.current) {
        sessionRef.current = record.snapshot.session;
        notebookStudyRef.current = notebookStudyEnabled ? notebookSelection(stored) : null;
        setNotebookStudy(notebookStudyRef.current);
        setConversation(record.snapshot.base);
      }
      if (sessionRef.current?.id !== record.sessionId) return;
      await request(record.snapshot.base, record.replyMessageId);
    } catch (failure) { if (ownerRef.current === recoveryOwner) setError(aiErrorMessage(failure)); }
    finally { recoveringRef.current = false; if (mountedRef.current && (ownerRef.current !== recoveryOwner || (sessionRef.current && (sessionRef.current !== selectedSession || navigationEpochRef.current !== navigationEpoch)))) queueMicrotask(() => { void recoveryRef.current(); }); }
  };

  const renameActiveSession = (id: string, nextTitle: string) => {
    if (sessionRef.current?.id === id) sessionRef.current.title = nextTitle;
  };

  return {
    imageDraftScope: `${owner}:${navigationEpochRef.current}`,
    conversation,
    notebookStudy,
    startNotebook,
    setNotebookMode,
    /** 当前这条会话的稳定标识；没开始会话时为空串。 */
    sessionId: sessionRef.current?.id || "",
    input,
    setInput,
    images,
    setImages,
    busy,
    error,
    errorRefunded,
    retryContext,
    phase,
    liveStatusText,
    send,
    redrawDiagram: () => { if (sessionRef.current) void send(diagramCopy.redrawRequest); },
    retry,
    stop,
    reset,
    resume,
    renameActiveSession,
  };
}
