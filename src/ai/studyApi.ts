import { referencePreparedStudyImages, sameOwnerSession, forgetStudyDrafts } from "../images/studyImagePreupload.ts";
import type { TeammateIdentity } from "../../shared/teammates.ts";
import type { TeacherBotProfile } from "../../shared/botProfiles.ts";
import { searchStatusFrom } from "../../shared/webSearch.ts";
import { answerSearchMetadata, mergeSearchUpdate, type SearchMetadata, type SearchUpdate } from "../search/searchMetadata.ts";
import { releaseStreamReader } from "../../shared/streamReader.ts";
import { streamDeadline, STUDY_TEXT_STREAM_TOTAL_MS, STUDY_IMAGE_STREAM_TOTAL_MS } from "./streamDeadline.ts";
import { textReceiptRequest } from "./textReceiptRequest.ts";
import { durableStudyReply, cancelDurableStudyReply } from "./durableStudyReply.ts";
import { listReplyRecoveries, redactOrphanedClassroomRecoveries, type ReplyRecoveryIdentity, type ReplyRecoveryMode } from "./replyRecoveryStorage.ts";
import { containsStudyImages, imageReplyJob, type ImageReplyProgress } from "./imageReplyJob.ts";
import { memoryOperationsFrom, type MemoryOperation } from "../../shared/learningMemory.ts";
import {
  AUTH_SESSION_ERROR_REASON,
  AUTH_SESSION_MESSAGE,
  AuthSessionError,
  awaitWithAbort,
  type AuthFetch,
  fetchWithAuthRetry,
  type AuthFailureCallback,
  type AuthSessionGetter,
  type AuthRetryCallback,
} from "../auth/sessionRequest.ts";
import { SseParser, type SseEvent } from "../../shared/sse.ts";
import { decodeStudyStreamEvent } from "../../shared/studyStreamEvents.ts";
import { browserStudyTiming, registerMessageTiming } from "./studyTiming.ts";
import { observeAnswerVisibility } from "./answerVisibility.ts";
import type { StudyTiming, StudyTimingSink } from "../../shared/studyTiming.ts";
import { takeImagePreparationDurations } from "../images/imagePreparationTiming.ts";
import { referenceStudyImages, attachmentOwnerFromToken, setAttachmentReferenceCapability } from "./attachmentReferences.ts";
import { visibleStudyAnswer } from "../../shared/studyAnswerText.ts";
import { createTeachingReplyProjector, type TeachingReplyOptions, type TeachingReplyResult, type TeachingReplySnapshot } from "../../shared/teachingReply.ts";
import { buildStudyTurnBody, type StudyTurnBodyInput } from "../../shared/studyTurn.ts";
import type { ReviewItem } from "../../shared/reviewChat.ts";
import type { TeacherStreamEvent } from "../teacherTools/teacherTurn.ts";
import type { ExplainCheckEvent, HomeworkCheckEvent } from "../../shared/teacherTools.ts";
import { storedHomeworkCheckFrom, type StoredHomeworkCheck } from "../../shared/storedHomeworkCheck.ts";
import type { NotebookStudyContextRequest } from "../../shared/notebookStudyContext.ts";
import { aiErrorsCopy } from "../copy/aiErrors.ts";

export type StudyMode = "solve" | "explain" | "chat" | "batch_check";

export type StudyRequestPhase = "question_extraction";

type StudyApiOptions = {
  /** Diagnostic-only, local sink; never sent in the provider request. */
  onTiming?: StudyTimingSink;
  timing?: StudyTiming;
  timingStructured?: boolean;
  timingMessageId?: string;
  timingImages?: Array<{ blob?: Blob; base64?: string }>;
  getSession?: AuthSessionGetter;
  onAuthRetry?: AuthRetryCallback;
  onAuthRecovered?: AuthRetryCallback;
  onAuthFailure?: AuthFailureCallback;
  fetchImpl?: AuthFetch;
  signal?: AbortSignal;
  /** The first Explain check has its own structured JSON preview, outside the
   * teaching-reply format. Only explain + timingStructured may use this path. */
  onStructuredDelta?: (text: string) => void;
  /** A reconnected observer replays the raw structured prefix from zero. */
  onStructuredReset?: () => void;
  /** Client-only projection context; never sent in the learning-turn request. */
  replyContext?: TeachingReplyOptions;
  /** Safe teaching snapshots. Stop is also a completion checkpoint, not a
   * cancellation signal; initial/stop delivery must not start thinking UI. */
  onReply?: (reply: TeachingReplySnapshot, delivery?: "initial" | "delta" | "stop") => void;
  /** 服务端通知模型开始了一段思考（不含任何思考内容）。 */
  onThinking?: () => void;
  /** 老师等待时自己说的一句话（P6，服务端推理摘要；开关关闭时不会出现）。只显示，不存进正文、历史、云端。 */
  onStatus?: (text: string) => void;
  /** Internal: bind an image delivery channel to its persisted execution. */
  expectedJobId?: string;
  /** Internal: the live channel only delivers the durable final result (question discovery). */
  resultOnly?: boolean;
  generationKey?: string;
  /** The caller saves canonical incomplete history before durable admission. */
  recovery?: ReplyRecoveryIdentity;
  /** Explicit user Retry; never supplied by automatic recovery effects. */
  retryFailed?: boolean;
  confirmRetry?: (message: string) => boolean | Promise<boolean>;
  /** Client-only save acknowledgement fence; never included in request JSON. */
  onRecoveryJob?: (jobId: string) => void;
  cancelMode?: ReplyRecoveryMode;
  isCurrent?: () => boolean;
  onProgress?: (progress: ImageReplyProgress) => void;
  /** 图片首轮仅识别题目结构；仍走 solve 的原有权限与计费边界。 */
  phase?: StudyRequestPhase;
  /** 深度思考开关：这一轮发送时固定的选择。识题阶段服务端始终不思考。 */
  thinking?: boolean;
  webSearch?: boolean;
  onSearch?: (update: SearchUpdate) => void;
  /** A memory search: "recalling" while it runs, then what was looked up. */
  onRecall?: (update: { status: "recalling" | "done"; query?: string; found?: number }) => void;
  /** The teacher using a tool for the learner, offering a costly action, or pointing to where to go next (docs/TEACHER_TOOLS_PLAN.md §3.2). This turn only. */
  onTeacherEvent?: (event: TeacherStreamEvent) => void;
  /** The teacher's explanation check on the learner's last message (F18 U5/U6). Arrives before the answer text. This turn only. */
  onExplainCheck?: (check: ExplainCheckEvent) => void;
  /** The teacher's homework check (F20 H5): running while it works, then the whole list, a pending job id, or failed. Goes on the teacher's reply. This turn only. */
  onHomeworkCheck?: (check: HomeworkCheckEvent) => void;
  /** "I'll explain it" (the home shortcut): ask the teacher to check this message. Sent on answer turns only; a server without the right ignores it. */
  explainRequested?: boolean;
  /** The learner pressed "OK" on a teacher offer: its signed token rides on this one turn (§3.3). */
  toolConsent?: { token: string };
  /** 学习记忆工具：只能传 false 关闭（讲题检查首轮等没有可挂提示的结构化请求）。 */
  memoryTools?: boolean;
  /** Server-side diagram labels only; never included in provider messages. */
  diagramForbid?: string[];
  notebookContext?: NotebookStudyContextRequest;
  teammate?: TeammateIdentity;
  /** The learner's teacher persona: the solve, chat and explain pages answer as the same teacher as the teammates page. */
  teacherProfile?: TeacherBotProfile;
  /** F19: how many review items are due on this device (sent when no review is running), so the teacher may offer one. */
  dueReviewCount?: number;
  /** F19: the review item the learner is on right now (sent instead of the count while a review runs in the conversation). */
  reviewItem?: ReviewItem;
  /** The choice made for this solve turn; sent only for an ordinary solo solve answer. */
  socraticTutor?: boolean;
};

/** IANA zone of this device, or undefined when the runtime cannot tell (the server then uses its default). */
function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** Raw delivery is private to the transport/projection boundary. */
type StudyStreamOptions = StudyApiOptions & { onDelta?: (text: string) => void };

export type BatchCheckJobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "needs_reconcile";

export type BatchCheckSubmission = {
  jobId: string;
  status: "queued" | "dispatch_uncertain";
};

export type BatchCheckStatusResponse = {
  jobId: string;
  status: BatchCheckJobStatus;
  result: Record<string, any> | null;
  error: { reason?: string; message?: string } | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  attemptCount?: number;
  heartbeatAt?: string | null;
  providerStartedAt?: string | null;
  providerCompletedAt?: string | null;
  lastErrorCode?: string | null;
  dispatchAttemptCount?: number;
  lastDispatchedAt?: string | null;
  subject?: string | null;
};

type StudyRequestInit = Omit<RequestInit, "headers"> & {
  headers?: Record<string, string>;
};

export class StudyApiError extends Error {
  status?: number;
  reason?: string;
  usageRefunded?: boolean;
}

async function readStudyApiJson(
  path: string,
  accessToken: string,
  authOptions: StudyApiOptions,
  init: StudyRequestInit
): Promise<Record<string, any>> {
  const owner = attachmentOwnerFromToken(accessToken);
  if (init.method === "POST" && typeof init.body === "string" && /(?:\/api\/|\/\.netlify\/functions\/)(?:ask-claude|study-reply-submit|batch-check-submit)(?:\?|$)/.test(path)) {
    const body = JSON.parse(init.body);
    if (Array.isArray(body.messages)) {
      const prepared = await referencePreparedStudyImages(body.messages, { accessToken, getSession: authOptions.getSession, fetchImpl: authOptions.fetchImpl, signal: authOptions.signal });
      body.messages = /(?:\/api\/|\/\.netlify\/functions\/)study-reply-submit(?:\?|$)/.test(path) ? await referenceStudyImages(prepared, owner) : prepared;
      if (authOptions.signal?.aborted) throw authOptions.signal.reason || new DOMException("Aborted", "AbortError");
      init = { ...init, body: JSON.stringify(body) };
    }
  }
  let response: Response;
  try {
    if (init.method === "POST") authOptions.timing?.mark("context_ready");
    response = await fetchWithAuthRetry(path, {
      accessToken,
      getSession: owner ? sameOwnerSession(owner, authOptions.getSession) : authOptions.getSession,
      onAuthRetry: authOptions.onAuthRetry,
      onAuthRecovered: authOptions.onAuthRecovered,
      onAuthFailure: authOptions.onAuthFailure,
      fetchImpl: authOptions.timing && init.method === "POST" ? ((input, options) => {
        authOptions.timing?.requestAttempt(new TextEncoder().encode(typeof options?.body === "string" ? options.body : "").byteLength);
        return (authOptions.fetchImpl || fetch)(input, options);
      }) : authOptions.fetchImpl,
      signal: authOptions.signal,
      ...init,
    });
  } catch (cause) {
    if (authOptions.signal?.aborted || cause instanceof AuthSessionError) throw cause;
    const error = new StudyApiError(aiErrorsCopy.networkRetry);
    error.reason = "network_error";
    throw error;
  }

  let data: Record<string, any> = {};
  try {
    data = await response.json();
  } catch {
    // 非 JSON 错误统一使用下面的 HTTP 分支处理。
  }
  if (!response.ok) {
    if (owner && ["study_draft_expired", "study_draft_missing", "study_draft_conflict"].includes(data.reason)) forgetStudyDrafts(owner);
    const error = new StudyApiError(data.error || aiErrorsCopy.aiUnavailable);
    error.status = response.status;
    error.reason = data.reason || (response.status === 504 || response.status === 524 ? "ai_provider_timeout" : response.status === 413 ? "study_image_payload_too_large" : undefined);
    error.usageRefunded = data.usageRefunded === true;
    throw error;
  }
  return data;
}

type StudyStreamResult = SearchMetadata & {
  text: string;
  usage: Record<string, unknown> | null;
  billing?: Record<string, unknown> | null;
  finishReason: string;
  result?: Record<string, any>;
  memory?: MemoryOperation[];
};

const STREAM_UI_FLUSH_MS = 40;

function createDeltaBuffer(onDelta: (text: string) => void, signal?: AbortSignal) {
  let pending = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const flush = () => {
    clearTimer();
    if (closed || signal?.aborted || !pending) return;
    const next = pending;
    pending = "";
    onDelta(next);
  };
  const schedule = () => {
    if (timer === null) timer = setTimeout(flush, STREAM_UI_FLUSH_MS);
  };

  return {
    push(text: string) {
      if (closed || signal?.aborted || !text) return;
      pending += text;
      schedule();
    },
    flush,
    cancel() {
      closed = true;
      clearTimer();
      pending = "";
    },
  };
}

function streamProtocolError(message = aiErrorsCopy.streamIncomplete) {
  const error = new StudyApiError(message);
  error.reason = "stream_malformed";
  return error;
}

function textFromStudyResponse(data: Record<string, any>): string {
  if (typeof data.text === "string") return data.text.trim();
  return (Array.isArray(data.content) ? data.content : [])
    .map((block: any) => (block?.type === "text" ? block.text : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
}

/** Consume the StudyWAM SSE contract without assuming network chunk boundaries. */
export async function readStudyApiStream(
  path: string,
  accessToken: string,
  authOptions: StudyStreamOptions,
  init: StudyRequestInit,
): Promise<StudyStreamResult> {
  const deadline = streamDeadline(authOptions.signal, authOptions.expectedJobId ? STUDY_IMAGE_STREAM_TOTAL_MS : STUDY_TEXT_STREAM_TOTAL_MS, () => {
    const error = new StudyApiError(aiErrorsCopy.byReason.study_stream_timeout);
    error.reason = "study_stream_timeout";
    return error;
  });
  try {
    return await consumeStudyApiStream(path, accessToken, { ...authOptions, signal: deadline.signal }, init, deadline.touch);
  } finally { deadline.cleanup(); }
}

async function consumeStudyApiStream(
  path: string, accessToken: string, authOptions: StudyStreamOptions, init: StudyRequestInit, touch: () => void,
): Promise<StudyStreamResult> {
  let response: Response;
  try {
    if (init.method === "POST") authOptions.timing?.mark("context_ready");
    response = await fetchWithAuthRetry(path, {
      accessToken,
      getSession: authOptions.getSession,
      onAuthRetry: authOptions.onAuthRetry,
      onAuthRecovered: authOptions.onAuthRecovered,
      onAuthFailure: authOptions.onAuthFailure,
      fetchImpl: authOptions.timing && init.method === "POST" ? ((input, options) => {
        authOptions.timing?.requestAttempt(new TextEncoder().encode(typeof options?.body === "string" ? options.body : "").byteLength);
        return (authOptions.fetchImpl || fetch)(input, options);
      }) : authOptions.fetchImpl,
      ...init,
      signal: authOptions.signal,
    });
  } catch (cause) {
    if (cause instanceof AuthSessionError) throw cause;
    if (authOptions.signal?.aborted) throw cause;
    const error = new StudyApiError(aiErrorsCopy.networkRetry);
    error.reason = "network_error";
    throw error;
  }

  touch();
  if (!response.ok) {
    let data: Record<string, any> = {};
    try { data = await awaitWithAbort(response.json(), authOptions.signal); } catch (cause) { if (authOptions.signal?.aborted) throw cause; }
    const error = new StudyApiError(data.error || aiErrorsCopy.aiUnavailable);
    error.status = response.status;
    error.reason = data.reason || (response.status === 504 || response.status === 524 ? "ai_provider_timeout" : undefined);
    error.usageRefunded = data.usageRefunded === true;
    throw error;
  }
  // Candidate/older function runtimes may still return the legacy JSON body
  // even when this client requested stream mode. Keep that deployment skew
  // recoverable; production SSE responses are selected by their content type.
  const contentType = response.headers?.get?.("content-type") || "";
  if ((!response.body && typeof response.json === "function")
    || (contentType && !/text\/event-stream/i.test(contentType))) {
    if (authOptions.expectedJobId) throw streamProtocolError();
    let data: Record<string, any> = {};
    try { data = await awaitWithAbort(response.json(), authOptions.signal); } catch (cause) { if (authOptions.signal?.aborted) throw cause; }
    const text = textFromStudyResponse(data);
    if (!text) {
      const error = new StudyApiError(aiErrorsCopy.emptyResponse);
      error.reason = "empty_ai_response";
      throw error;
    }
    if (!authOptions.timingStructured) authOptions.timing?.mark("first_answer_received");
    const buffer = createDeltaBuffer((text) => {
      (authOptions.onDelta || (() => {}))(text);
      authOptions.timing?.mark("first_ui_delivery");
    }, authOptions.signal);
    buffer.push(text);
    buffer.flush();
    authOptions.timing?.mark("response_complete");
    return {
      text,
      usage: data.usage || null,
      billing: data.billing || null,
      finishReason: data.finishReason || "stop",
      ...answerSearchMetadata(data),
    };
  }
  if (!response.body) throw streamProtocolError(aiErrorsCopy.noStream);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  const buffer = createDeltaBuffer((delta) => {
    (authOptions.onDelta || (() => {}))(delta);
    // Delivery to React is NOT browser paint. Never label this first-visible.
    if (delta.trim()) authOptions.timing?.mark("first_ui_delivery");
  }, authOptions.signal);
  let text = "";
  let usage: Record<string, unknown> | null = null;
  let billing: Record<string, unknown> | null = null;
  let finishReason = "stop";
  let sawStart = false;
  let sawDone = false;
  let aborted = false;
  let cancelReader = false;
  let finalResult: Record<string, any> | undefined;
  let memory: MemoryOperation[] = [];
  let searchMetadata: SearchMetadata = {};

  // 事件名与数据形状只在 shared/studyStreamEvents.ts 定义；这里只管顺序与交付。
  const consume = (sse: SseEvent) => {
    const decoded = decodeStudyStreamEvent(sse);
    if (!decoded) throw streamProtocolError();
    switch (decoded.event) {
      case "start":
        if (sawStart || (authOptions.expectedJobId && decoded.data.requestId !== authOptions.expectedJobId)) throw streamProtocolError();
        sawStart = true;
        return;
      case "delta": {
        if (!sawStart || sawDone) throw streamProtocolError();
        const delta = decoded.data.text;
        // A result-only channel never shows intermediate text (e.g. raw catalog JSON).
        if (delta && !authOptions.resultOnly) {
          if (delta.trim() && !authOptions.timingStructured) authOptions.timing?.mark("first_answer_received");
          text += delta;
          buffer.push(delta);
        }
        return;
      }
      case "usage":
        if (!sawStart || sawDone) throw streamProtocolError();
        usage = (decoded.data.usage as Record<string, unknown> | null) || null;
        billing = (decoded.data.billing as Record<string, unknown> | null) ?? null;
        return;
      case "done": {
        if (!sawStart || sawDone) throw streamProtocolError();
        const result = decoded.data.result as Record<string, any> | undefined;
        finishReason = decoded.data.finishReason || "stop";
        if (finishReason !== "stop") throw streamProtocolError();
        if (authOptions.expectedJobId) {
          if (!result || typeof result !== "object" || Array.isArray(result)
            || (!authOptions.resultOnly && visibleStudyAnswer(textFromStudyResponse(result)) !== text.trim())) throw streamProtocolError();
          finalResult = result;
        }
        sawDone = true;
        return;
      }
      case "thinking":
        // 只是「模型正在思考」的信号，没有内容；顺序不对时忽略，不为装饰性事件中断回答。
        if (sawStart && !sawDone && !authOptions.resultOnly) authOptions.onThinking?.();
        return;
      case "status":
        // Decorative like thinking: out of order it is ignored, never an error for the answer.
        if (sawStart && !sawDone && !authOptions.resultOnly) authOptions.onStatus?.(decoded.data.text);
        return;
      case "memory":
        // 学习记忆：回答结束后、done 之前发出；只含实际生效的操作。
        if (!sawStart || sawDone) throw streamProtocolError();
        memory = memoryOperationsFrom(decoded.data.operations);
        return;
      case "search": {
        if (!sawStart || sawDone) throw streamProtocolError();
        if (authOptions.resultOnly) return;
        const status = searchStatusFrom(decoded.data.status);
        const update: SearchUpdate = status ? { status } : {};
        if (!Object.keys(update).length) return;
        searchMetadata = mergeSearchUpdate(searchMetadata, update);
        authOptions.onSearch?.(update);
        return;
      }
      case "recall":
        // Decorative, like thinking: shown while the answer is on its way, ignored out of order.
        if (sawStart && !sawDone && !authOptions.resultOnly) authOptions.onRecall?.(decoded.data);
        return;
      case "teacherTool":
      case "choices":
      case "offer":
      case "followUp":
      case "placement":
        // Decorative too: a status line, buttons and a mode hint never break the answer when they arrive out of order.
        if (sawStart && !sawDone && !authOptions.resultOnly) authOptions.onTeacherEvent?.(decoded);
        return;
      case "explainCheck":
        // The notes of the teacher's explanation check (F18 U5), sent before the answer text. The page puts them on the learner's
        // last message. Decorative like the events above: out of order it is ignored, never an error for the answer.
        if (sawStart && !sawDone && !authOptions.resultOnly) authOptions.onExplainCheck?.(decoded.data);
        return;
      case "homeworkCheck":
        // The homework check of the teacher's tool (F20 H4/H5). Its list is the only copy the browser gets, so it is handed over as it
        // comes; out of order it is ignored like the events above, never an error for the answer.
        if (sawStart && !sawDone && !authOptions.resultOnly) authOptions.onHomeworkCheck?.(decoded.data);
        return;
      case "error": {
        const error = new StudyApiError(aiErrorsCopy.replyInterrupted);
        error.reason = decoded.data.code;
        error.usageRefunded = decoded.data.usageRefunded === true;
        throw error;
      }
      case "unknown":
        // Unknown events are ignored so a future server metadata event does not
        // break older clients; all user-visible text still comes from delta.
        return;
    }
  };

  try {
    while (!sawDone) {
      const result = await awaitWithAbort(reader.read(), authOptions.signal);
      touch();
      if (result.done) break;
      for (const event of parser.push(decoder.decode(result.value, { stream: true }))) consume(event);
    }
    const tail = decoder.decode();
    for (const event of parser.push(tail)) consume(event);
    for (const event of parser.end()) consume(event);
    if (!sawStart || !sawDone) throw streamProtocolError();
    if (authOptions.resultOnly) {
      if (!finalResult) throw streamProtocolError();
      authOptions.timing?.mark("response_complete");
      return { text: textFromStudyResponse(finalResult).trim(), usage, billing, finishReason, result: finalResult };
    }
    if (!text.trim()) {
      const error = new StudyApiError(aiErrorsCopy.emptyResponse);
      error.reason = "empty_ai_response";
      throw error;
    }
    buffer.flush();
    authOptions.timing?.mark("response_complete");
    return { text: text.trim(), usage, billing, finishReason, ...searchMetadata, ...(finalResult ? { result: finalResult } : {}),
      ...(memory.length ? { memory } : {}) };
  } catch (cause) {
    cancelReader = true;
    aborted = Boolean(authOptions.signal?.aborted || (cause as Error)?.name === "AbortError");
    if (!aborted) buffer.flush();
    else buffer.cancel();
    throw cause;
  } finally {
    if (aborted) buffer.cancel();
    // A done event completes the contract even if the socket stays open.
    releaseStreamReader(reader, cancelReader || sawDone);
  }
}

export async function submitBatchCheck(
  messages: unknown[],
  subject: string,
  accessToken: string,
  authOptions: StudyApiOptions = {}
): Promise<BatchCheckSubmission> {
  const data = await readStudyApiJson(
    "/api/batch-check-submit",
    accessToken,
    authOptions,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject, mode: "batch_check", messages }),
    }
  );
  if (
    typeof data.jobId !== "string"
    || !["queued", "dispatch_uncertain"].includes(data.status)
  ) {
    const error = new StudyApiError(aiErrorsCopy.batchCreateFailed);
    error.reason = "batch_check_submit_invalid";
    throw error;
  }
  return { jobId: data.jobId, status: data.status };
}

function parseBatchCheckStatus(data: Record<string, any>): BatchCheckStatusResponse {
  if (
    typeof data.jobId !== "string" ||
    !["queued", "running", "succeeded", "failed", "needs_reconcile"].includes(data.status)
  ) {
    const error = new StudyApiError(aiErrorsCopy.batchStatusUnreadable);
    error.reason = "batch_check_status_invalid";
    throw error;
  }
  return data as BatchCheckStatusResponse;
}

export async function getBatchCheckStatus(
  jobId: string,
  accessToken: string,
  authOptions: StudyApiOptions = {}
): Promise<BatchCheckStatusResponse> {
  const data = await readStudyApiJson(
    `/api/batch-check-status?jobId=${encodeURIComponent(jobId)}`,
    accessToken,
    authOptions,
    { method: "GET" }
  );
  return parseBatchCheckStatus(data);
}

export async function getLatestBatchCheckStatus(
  accessToken: string,
  authOptions: StudyApiOptions = {}
): Promise<BatchCheckStatusResponse> {
  const data = await readStudyApiJson(
    "/api/batch-check-status",
    accessToken,
    authOptions,
    { method: "GET" }
  );
  return parseBatchCheckStatus(data);
}

export async function askClaude(
  messages: unknown[],
  subject: string,
  mode: StudyMode,
  accessToken: string,
  modelKey = "default",
  authOptions: StudyApiOptions = {}
): Promise<{ text: string; usage: Record<string, unknown> | null; batchCheck: unknown; memory: MemoryOperation[]; searchStatus?: SearchMetadata["searchStatus"]; reply?: TeachingReplyResult;
  /** The teacher's homework check as the reply job kept it (F20 H4b), in the saved form: pending, done or failed, never running. */
  homeworkCheck?: StoredHomeworkCheck }> {
  const timing = authOptions.timing || browserStudyTiming(authOptions.onTiming);
  authOptions = { ...authOptions, timing };
  registerMessageTiming(authOptions.timingMessageId, timing);
  const stopObserving = observeAnswerVisibility(timing, authOptions.timingMessageId, authOptions.signal);
  const preparationDurations = timing ? takeImagePreparationDurations(authOptions.timingImages || [], messages) : [];
  const timingHeaders: Record<string, string> = timing ? { "x-study-request-id": timing.requestId } : {};
  const hasImages = containsStudyImages(messages);
  const makeProjector = () => !authOptions.phase && !authOptions.timingStructured && mode !== "batch_check"
    && (authOptions.onReply || authOptions.replyContext)
    ? createTeachingReplyProjector(authOptions.replyContext || { student: "", forbid: authOptions.diagramForbid, evaluation: false })
    : undefined;
  let projector = makeProjector();
  const structuredDelta = mode === "explain" && authOptions.timingStructured ? authOptions.onStructuredDelta : undefined;
  const shouldStream = (typeof structuredDelta === "function" || Boolean(projector && authOptions.onReply)) && !authOptions.phase;
  let replyStopped = false;
  const publishStop = () => {
    if (!projector || replyStopped) return;
    replyStopped = true;
    authOptions.onReply?.(projector.snapshotForStop(), "stop");
  };
  const streamOptions: StudyStreamOptions = { ...authOptions, onDelta: projector ? (delta) => {
      if (!replyStopped) {
        const reply = projector!.push(delta);
        authOptions.onReply?.(reply, "delta");
      }
    } : structuredDelta };
  // 学习回合请求体的字段只在 shared/studyTurn.ts 定义（docs/HARNESS_PLAN.md §3.1）。
  const turnInput: StudyTurnBodyInput = {
    subject, mode, messages, modelKey,
    phase: authOptions.phase, thinking: authOptions.thinking,
    socraticTutor: authOptions.socraticTutor === true && authOptions.phase !== "question_extraction" && !authOptions.timingStructured
      && mode === "solve" && !authOptions.teammate ? true : undefined,
    webSearch: authOptions.webSearch === true && !authOptions.phase && !authOptions.timingStructured && mode !== "batch_check" ? true : undefined,
    memoryTools: authOptions.memoryTools, diagramForbid: authOptions.diagramForbid,
    notebookContext: authOptions.notebookContext,
    teammate: authOptions.teammate,
    teacherProfile: authOptions.teammate ? undefined : authOptions.teacherProfile,
    // Only a real answer turn can carry a consent token; the server also ignores it on teammate turns.
    toolConsent: !authOptions.phase && !authOptions.teammate && mode !== "batch_check" ? authOptions.toolConsent : undefined,
    // Same rule as consent: only a real answer turn asks for the check.
    explainRequested: authOptions.explainRequested === true && !authOptions.phase && !authOptions.teammate && mode !== "batch_check" && mode !== "explain" ? true : undefined,
    // Review data rides only real solo answer turns (solve / chat); the server reads it on those turns only as well.
    ...(!authOptions.phase && !authOptions.teammate && (mode === "solve" || mode === "chat")
      ? { dueReviewCount: authOptions.reviewItem ? undefined : authOptions.dueReviewCount, reviewItem: authOptions.reviewItem } : {}),
    // Only answer turns carry the device clock zone; extraction and batch checks never see the clock line.
    timeZone: !authOptions.phase && mode !== "batch_check" ? deviceTimeZone() : undefined,
  };
  // 识题阶段不显示中间文字，但同样走实时连接直接拿结果，省掉排队与轮询等待。
  const discoveryStream = authOptions.phase === "question_extraction";
  // Start (toolConsent) must use the stream path so the server enables soloTeacher and runs the offer.
  // An explain request also rides the stream: the body already says stream:true, so this side must read it as one.
  const forceStreamForConsent = Boolean(turnInput.toolConsent?.token) || turnInput.explainRequested === true;
  const useStream = shouldStream || discoveryStream || forceStreamForConsent;
  if (mode === "batch_check" || !hasImages) preparationDurations.forEach(duration => timing?.preparedImage(duration));
  try {
  if (projector) {
    authOptions.onReply?.(projector.push(""), "initial");
    // Departure checkpoints run immediately after abort(), before this promise
    // rejects. Publish the stop snapshot synchronously, using only UI-delivered
    // deltas; the existing 40ms buffer still cancels its undisplayed tail.
    authOptions.signal?.addEventListener("abort", publishStop, { once: true });
    if (authOptions.signal?.aborted) publishStop();
  }
  const data = authOptions.recovery && authOptions.generationKey && mode !== "batch_check"
    ? await durableStudyReply(buildStudyTurnBody(turnInput, { stream: useStream }), authOptions.recovery, authOptions.generationKey,
        mode as ReplyRecoveryMode, (path, init) => {
          const controller = new AbortController();
          const cancel = () => controller.abort();
          authOptions.signal?.addEventListener("abort", cancel, { once: true });
          if (authOptions.signal?.aborted) cancel();
          const timer = setTimeout(cancel, 12_000);
          return readStudyApiJson(path, accessToken, { ...authOptions, signal: controller.signal }, init as StudyRequestInit)
            .catch(cause => {
              if (controller.signal.aborted && !authOptions.signal?.aborted) throw Object.assign(new Error(aiErrorsCopy.networkRetry), { reason: "network_error", retryable: true });
              throw cause;
            })
            .finally(() => { clearTimeout(timer); authOptions.signal?.removeEventListener("abort", cancel); });
        }, { signal: authOptions.signal, onProgress: authOptions.onProgress, retryFailed: authOptions.retryFailed, confirmRetry: authOptions.confirmRetry, onRecoveryJob: authOptions.onRecoveryJob,
          openStream: useStream ? async jobId => {
            // Each durable connection replays the visible prefix from zero.
            // Rebuild the projector and replace the same assistant message.
            projector = makeProjector(); replyStopped = false;
            authOptions.onStructuredReset?.();
            if (projector) authOptions.onReply?.(projector.push(""), "initial");
            const streamed = await readStudyApiStream(`/api/study-reply-stream?jobId=${encodeURIComponent(jobId)}`,
              accessToken, { ...streamOptions, expectedJobId: jobId,
                onThinking: () => { authOptions.onProgress?.("running"); authOptions.onThinking?.(); },
                onStatus: authOptions.onStatus,
                ...(discoveryStream ? { resultOnly: true, onDelta: undefined } : {}) },
              { method: "GET", headers: timingHeaders });
            if (!streamed.result) throw streamProtocolError();
            return streamed.result;
          } : undefined })
    : mode !== "batch_check" && hasImages
    ? await imageReplyJob(buildStudyTurnBody(turnInput), accessToken,
        async (path, init) => {
          const controller = new AbortController();
          const cancel = () => controller.abort();
          authOptions.signal?.addEventListener("abort", cancel, { once: true });
          if (authOptions.signal?.aborted) cancel();
          const timer = setTimeout(cancel, studyRequestTimeoutMs(init.body));
          try {
            return await readStudyApiJson(path, accessToken, { ...authOptions, signal: controller.signal }, init as StudyRequestInit);
          } catch (cause) {
            // Only an explicit pre-generation reference rejection invalidates
            // transport hints. Do not auto-retry: a user's next retry sends the
            // retained original bytes under the SAME generation identity.
            if (init.method === "POST" && (cause as StudyApiError)?.reason?.startsWith("image_reference_")) {
              const owner = attachmentOwnerFromToken(accessToken);
              if (owner) setAttachmentReferenceCapability(owner, false);
            }
            throw cause;
          } finally {
            clearTimeout(timer);
            authOptions.signal?.removeEventListener("abort", cancel);
          }
        }, {
          signal: authOptions.signal, onProgress: authOptions.onProgress, timing, preparationDurations, generationKey: authOptions.generationKey,
          openStream: shouldStream || discoveryStream ? async (jobId) => {
            const streamed = await readStudyApiStream(`/api/study-reply-stream?jobId=${encodeURIComponent(jobId)}`,
              accessToken, { ...streamOptions, expectedJobId: jobId, ...(discoveryStream ? { resultOnly: true, onDelta: undefined } : {}) }, { method: "GET",
                headers: timing ? { "x-study-request-id": timing.requestId } : {} });
            if (!streamed.result) throw streamProtocolError();
            return streamed.result;
          } : undefined,
        })
    // Discovery rides the stream only on the durable/image paths above (resultOnly). A plain text request keeps the JSON path,
    // otherwise the raw catalog JSON would be delivered as deltas and the JSON fallback would drop the memory operations.
    : await textReceiptRequest(async (requestKey) => shouldStream || forceStreamForConsent
      ? await readStudyApiStream("/api/ask-claude", accessToken, streamOptions, {
          method: "POST", headers: { "Content-Type": "application/json", ...timingHeaders },
          body: JSON.stringify(buildStudyTurnBody(turnInput, { requestKey, stream: true })),
        })
      : await readStudyApiJson("/api/ask-claude", accessToken, authOptions, {
          method: "POST", headers: { "Content-Type": "application/json", ...timingHeaders },
          body: JSON.stringify(buildStudyTurnBody(turnInput, { requestKey })),
        }), { owner: attachmentOwnerFromToken(accessToken) ?? null, generationKey: !authOptions.phase && mode !== "batch_check" ? authOptions.generationKey : undefined, signal: authOptions.signal });

  const responseData = data as any;
  const text = textFromStudyResponse(responseData);
  if (!text) {
    const error = new StudyApiError(aiErrorsCopy.emptyResponse);
    error.reason = "empty_ai_response";
    throw error;
  }
  if (authOptions.phase !== "question_extraction" && !authOptions.timingStructured) timing?.mark("first_answer_received");
  timing?.mark("response_complete");
  const reply = projector?.finish(text);
  // Keep a non-streaming partial checkpoint even after transport success:
  // callers can still reject an empty answer or fail before saving the result.
  publishStop();
  // Teaching callers have fully migrated: even the compatibility text field is
  // now display text. Discovery/first structured feedback keep their own format.
  // The check rides the receipt of the reply job (top level of its response); a plain stream hands the same object over as `result`.
  const homeworkCheck = storedHomeworkCheckFrom(responseData.homeworkCheck ?? responseData.result?.homeworkCheck);
  return { text: reply?.displayText ?? text, usage: responseData.usage || null, batchCheck: responseData.batchCheck || null,
    memory: memoryOperationsFrom(responseData.memory), ...answerSearchMetadata(responseData), ...(reply ? { reply } : {}),
    ...(homeworkCheck ? { homeworkCheck } : {}) };
  } catch (error) {
    publishStop();
    stopObserving();
    throw error;
  } finally {
    authOptions.signal?.removeEventListener("abort", publishStop);
  }
}

/** Explicit Stop only. Hiding/unmounting/logging out merely unsubscribe. */
export async function stopStudyReply(ownerId: string, generationKey: string, accessToken: string, options: StudyApiOptions = {}) {
  return cancelDurableStudyReply(ownerId, generationKey,
    (path, init) => {
      if (options.isCurrent && !options.isCurrent()) throw new DOMException("Account changed", "AbortError");
      return readStudyApiJson(path, accessToken, { ...options, signal: AbortSignal.timeout(12_000) }, init as StudyRequestInit);
    },
    options.recovery && options.cancelMode ? { ...options.recovery, mode: options.cancelMode } : undefined, options.expectedJobId);
}

/** The cancellation outbox is owner-scoped and never admits/replays an answer. */
export async function retryStudyReplyCancellations(ownerId: string, accessToken: string, options: StudyApiOptions = {}) {
  let records = await listReplyRecoveries(ownerId);
  if (await redactOrphanedClassroomRecoveries(ownerId, records)) records = await listReplyRecoveries(ownerId);
  const stopped = records.filter(record => record.state === "stopped" && !record.cancelAck && !record.notAdmitted);
  for (const record of stopped) {
    options.signal?.throwIfAborted();
    if (options.isCurrent && !options.isCurrent()) return;
    try { await stopStudyReply(ownerId, record.generationKey, accessToken, { ...options, expectedJobId: record.jobId }); }
    catch { /* The durable outbox remains pending for a later online/pageshow. */ }
  }
}

/** The request timer covers the upload too. A first send with several photos carries them inline, so a fixed 12 s
 * aborted every attempt on a slow link and the job retried until its deadline (audit D3). Allow about 12 s plus time
 * to upload at 64 KB/s, at most 2 minutes; polls and small bodies keep the 12 s timer. */
export function studyRequestTimeoutMs(body: unknown): number {
  const bytes = typeof body === "string" ? body.length : 0;
  return Math.min(120_000, 12_000 + Math.floor(bytes / 64_000) * 1_000);
}

const AI_ERROR_MESSAGES: Record<string, string> = {
  ...aiErrorsCopy.byReason,
  [AUTH_SESSION_ERROR_REASON]: AUTH_SESSION_MESSAGE,
};

const SERVER_WORDED_REASONS = new Set([
  "quota_exhausted",
  "advance_pending_exhausted",
  "model_locked",
]);
const RETRYABLE_AI_REASONS = new Set([
  "study_text_completed",
  "study_text_uncertain",
  "study_text_receipt_unavailable",
  "local_question_save_failed",
  "study_generation_in_progress",
  "study_text_storage_failed",
  "image_reference_disabled",
  "image_reference_plan_required",
  "image_reference_unavailable",
  "image_reference_missing",
  "image_reference_mismatch",
  "image_reference_invalid",
  "network_error",
  "provider_network_error",
  "study_job_wait_timeout",
  "study_job_interrupted",
  "study_job_already_running",
  "study_job_invalid",
  "study_job_not_found",
  "study_job_storage_unavailable",
  "provider_result_unpersisted",
  "ai_provider_error",
  "ai_rate_limited",
  "image_recognition_failed",
  "provider_context_overflow",
  "empty_ai_response",
  "ai_output_truncated",
  "ai_output_invalid",
  "ai_provider_timeout",
  "sync_budget_exhausted",
  "stream_failed",
  "study_stream_timeout",
  "stream_malformed",
  "stream_incomplete",
  "study_generation_uncertain",
  "batch_check_failed",
  "batch_check_timeout",
  "batch_check_enqueue_unreachable",
  "batch_check_enqueue_failed",
  "provider_result_unknown",
  "auth_service_unavailable",
  "usage_service_error",
  "internal_error",
]);

export function aiErrorMessage(error: unknown): string {
  const candidate = error as { reason?: string; message?: string } | null;
  const reason = candidate?.reason || "";
  if (SERVER_WORDED_REASONS.has(reason)) return candidate?.message || aiErrorsCopy.requestFailed;
  if (AI_ERROR_MESSAGES[reason]) return AI_ERROR_MESSAGES[reason];
  if (candidate?.message) return candidate.message;
  // A code without wording yet (often a server round's failure) is shown, so the screenshot names the real cause.
  return /^[a-z][a-z0-9_]{1,63}$/.test(reason) ? aiErrorsCopy.noResponseWithCode(reason) : aiErrorsCopy.noResponse;
}

export function isRetryableAiError(error: unknown): boolean {
  const reason = (error as { reason?: string } | null)?.reason;
  return !reason || RETRYABLE_AI_REASONS.has(reason);
}

export class UsageRequestError extends Error {
  status?: number;
  reason?: string;

  constructor(message: string, { status, reason }: { status?: number; reason?: string } = {}) {
    super(message);
    this.name = "UsageRequestError";
    this.status = status;
    this.reason = reason;
  }
}

export const CHECK_USAGE_DEADLINE_MS = 12_000;
export const USAGE_REQUEST_TIMEOUT_REASON = "usage_request_timeout";

function usageRequestTimeoutError(): UsageRequestError {
  return new UsageRequestError(aiErrorsCopy.entitlementTimeout, {
    reason: USAGE_REQUEST_TIMEOUT_REASON,
  });
}

function createDeadlineSignal(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
) {
  const controller = new AbortController();
  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const timeoutError = () => {
    const error = new Error(aiErrorsCopy.entitlementTimeout);
    error.name = "TimeoutError";
    return error;
  };
  const abortFromParent = () => {
    if (!controller.signal.aborted) {
      const reason = parentSignal?.reason || Object.assign(new Error(aiErrorsCopy.requestAborted), { name: "AbortError" });
      controller.abort(reason);
    }
  };

  if (parentSignal?.aborted) {
    abortFromParent();
  } else {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort(timeoutError());
    }, Math.max(0, timeoutMs));
    parentSignal?.addEventListener("abort", abortFromParent, { once: true });
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      parentSignal?.removeEventListener("abort", abortFromParent);
    },
  };
}

export async function checkUsage(
  accessToken: string,
  {
    peek,
    modelKey = "default",
    getSession,
    onAuthRetry,
    onAuthRecovered,
    onAuthFailure,
    fetchImpl,
    signal,
    timeoutMs = CHECK_USAGE_DEADLINE_MS,
  }: {
    peek?: boolean;
    modelKey?: string;
    getSession?: AuthSessionGetter;
    onAuthRetry?: AuthRetryCallback;
    onAuthRecovered?: AuthRetryCallback;
    onAuthFailure?: AuthFailureCallback;
    fetchImpl?: AuthFetch;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {}
): Promise<Record<string, any>> {
  const deadline = createDeadlineSignal(signal, timeoutMs);
  try {
    const response = await fetchWithAuthRetry("/api/check-usage", {
      accessToken,
      getSession,
      onAuthRetry,
      onAuthRecovered,
      onAuthFailure,
      fetchImpl,
      signal: deadline.signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ peek, modelKey }),
    });
    let data: Record<string, any> = {};
    try {
      data = await awaitWithAbort(response.json(), deadline.signal);
    } catch (cause) {
      if (deadline.didTimeout()) throw usageRequestTimeoutError();
      if (deadline.signal.aborted) throw cause;
      // 下面统一转成可识别的请求错误，避免把空响应当成免费次数用完。
    }
    if (!response.ok) {
      throw new UsageRequestError(data.error || aiErrorsCopy.usageRequestFailed(response.status), {
        status: response.status,
        reason: data.reason,
      });
    }
    if (typeof data.ok !== "boolean") {
      throw new UsageRequestError(aiErrorsCopy.usageShortage, {
        status: response.status,
        reason: data.reason,
      });
    }
    return data;
  } catch (cause) {
    if (deadline.didTimeout()) throw usageRequestTimeoutError();
    if (cause instanceof AuthSessionError) {
      throw new UsageRequestError(AUTH_SESSION_MESSAGE, {
        status: cause.status,
        reason: cause.reason,
      });
    }
    if (deadline.signal.aborted) throw cause;
    if (cause instanceof UsageRequestError) throw cause;
    throw new UsageRequestError(aiErrorsCopy.loadFailed, { reason: "network_error" });
  } finally {
    deadline.cleanup();
  }
}

export async function requestMaxLearningInsight(
  payload: Record<string, unknown>,
  accessToken: string,
  authOptions: StudyApiOptions = {},
): Promise<Record<string, any>> {
  return readStudyApiJson("/api/max-learning-insights", accessToken, authOptions, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}
