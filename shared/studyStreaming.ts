import type { SearchStatus } from "./webSearch.ts";
/// <reference lib="dom" />

import { encodeStudyStreamEvent, STUDY_STREAM_HEARTBEAT, STUDY_STREAM_HEARTBEAT_MS, type StudyStreamEventData, type StudyStreamEventName } from "./studyStreamEvents.ts";
import type { MemoryOperation } from "./learningMemory.ts";
import type { ExplainCheckEvent, HomeworkCheckEvent, TeacherChoices, TeacherFollowUp, TeacherOffer, TeacherPlacement, TeacherToolUpdate } from "./teacherTools.ts";

export type { ExplainCheckEvent, HomeworkCheckEvent, TeacherFollowUp, TeacherOffer, TeacherPlacement, TeacherToolUpdate, TeacherToolKind, TeacherOfferAction } from "./teacherTools.ts";

export type NormalizedStreamDelta = {
  text?: string;
  /** 模型推理原文：只在服务端使用（记忆工具续写要回传），不得写进任何响应。 */
  reasoning?: string;
  /** 这一段是推理片段。只用来通知前端「模型正在思考」，不携带内容。 */
  thinking?: boolean;
  /** 老师等待时的状态句（P6，只有一句话，不是推理内容）。只发给前端，不存。 */
  status?: { text: string };
  usage?: Record<string, unknown> | null;
  finishReason?: string | null;
  providerRequestId?: string | null;
  /** 学习记忆：本轮实际生效的操作，只在回答结束时出现一次。 */
  memoryOps?: MemoryOperation[];
  searchStatus?: SearchStatus;
  search?: { status?: SearchStatus };
  /** A memory search: "recalling" while it runs, then what was looked up. Shown to the learner, never stored. */
  recall?: RecallUpdate;
  /** The teacher's tools (docs/TEACHER_TOOLS_PLAN.md 3.2): same rule as recall, shown to the learner and never stored. */
  teacherTool?: TeacherToolUpdate;
  choices?: TeacherChoices;
  offer?: TeacherOffer;
  followUp?: { items: TeacherFollowUp[] };
  placement?: TeacherPlacement;
  /** The explanation check on the learner's last message (U5): shown to the learner, never stored by the server. */
  explainCheck?: ExplainCheckEvent;
  /** The teacher's homework check (H4): running, pending with the job id, the whole list, or failed. Shown to the learner, never stored by the server. */
  homeworkCheck?: HomeworkCheckEvent;
};
export type RecallUpdate = { status: "recalling" | "done"; query?: string; found?: number };

export type StudyStreamState = {
  text: string;
  providerUsage: Record<string, unknown> | null;
  finishReason: string | null;
  providerRequestId: string | null;
  memoryOps?: MemoryOperation[];
  searchStatus?: SearchStatus;
  search?: { status?: SearchStatus };
};

export type StudyStreamSettlement = {
  usage?: unknown;
  billing?: unknown;
};

export type StudyStreamFailure = {
  usageRefunded?: boolean;
};

type StreamOptions = {
  providerStream: (options: { signal: AbortSignal }) => AsyncIterable<NormalizedStreamDelta>;
  onComplete: (state: StudyStreamState) => Promise<StudyStreamSettlement | void>;
  onFailure?: (error: any, state: StudyStreamState) => Promise<StudyStreamFailure | void>;
  requestSignal?: AbortSignal;
  requestId?: string;
};

function abortError(): Error {
  const error = new Error("请求已中止");
  error.name = "AbortError";
  (error as Error & { reason?: string }).reason = "stream_aborted";
  return error;
}

function safeErrorCode(error: any): string {
  const reason = error?.reason === "network_error" ? "provider_network_error" : error?.reason;
  return typeof reason === "string" && /^[a-z][a-z0-9_]*$/.test(reason)
    ? reason
    : "stream_failed";
}

function enqueueEvent<K extends StudyStreamEventName>(controller: ReadableStreamDefaultController<Uint8Array>, event: K, data: StudyStreamEventData[K]) {
  controller.enqueue(new TextEncoder().encode(encodeStudyStreamEvent(event, data)));
}

/**
 * 把推理片段折叠成「一段思考开始了」的信号：一段连续推理只返回一次 true，
 * 出现可见文字后结束；记忆工具续写时重新推理会再开始一段。
 * 只看 thinking 标记，从不读取 reasoning 原文。
 */
export function createThinkingRunTracker() {
  let active = false;
  return (delta: NormalizedStreamDelta): boolean => {
    let started = false;
    if (delta.thinking === true && !active) {
      active = true;
      started = true;
    }
    if (delta.text) active = false;
    return started;
  };
}

/**
 * Turns normalized provider deltas into the public StudyWAM SSE protocol.
 * Billing is deliberately supplied as callbacks so the existing reservation /
 * settlement lifecycle remains owned by the current answer handler.
 */
export { STUDY_STREAM_HEARTBEAT_MS };

export function createStudyStreamingBody({
  providerStream,
  onComplete,
  onFailure,
  requestSignal,
  requestId = globalThis.crypto?.randomUUID?.() || "study-stream",
}: StreamOptions): ReadableStream<Uint8Array> {
  const localController = new AbortController();
  let closed = false;
  let failureHandled = false;
  let removeRequestAbort: (() => void) | null = null;

  const abort = () => {
    if (!localController.signal.aborted) localController.abort();
  };

  if (requestSignal) {
    const onAbort = () => abort();
    requestSignal.addEventListener("abort", onAbort, { once: true });
    removeRequestAbort = () => requestSignal.removeEventListener("abort", onAbort);
    if (requestSignal.aborted) abort();
  }

  let heartbeat: ReturnType<typeof setInterval> | null = null;
  const stopHeartbeat = () => { if (heartbeat) { clearInterval(heartbeat); heartbeat = null; } };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      // 思考模式下第一个字可能要等很久：定期发 SSE 注释行保持连接，客户端解析器会忽略它，不会成为答案。
      heartbeat = setInterval(() => {
        if (closed || localController.signal.aborted) return stopHeartbeat();
        try { controller.enqueue(new TextEncoder().encode(STUDY_STREAM_HEARTBEAT)); } catch { stopHeartbeat(); }
      }, STUDY_STREAM_HEARTBEAT_MS);
      (heartbeat as { unref?: () => void }).unref?.();
      void (async () => {
        const state: StudyStreamState = {
          text: "",
          providerUsage: null,
          finishReason: null,
          providerRequestId: null,
        };
        const thinkingStarted = createThinkingRunTracker();
        try {
          if (!localController.signal.aborted) {
            enqueueEvent(controller, "start", { requestId });
          }
          for await (const delta of providerStream({ signal: localController.signal })) {
            if (localController.signal.aborted) throw abortError();
            // 只发空事件：思考进度是「正在思考」这一事实，推理原文不离开服务端。
            if (thinkingStarted(delta) && !closed) enqueueEvent(controller, "thinking", {});
            if (delta.providerRequestId) state.providerRequestId = delta.providerRequestId;
            if (delta.usage) state.providerUsage = delta.usage;
            if (delta.finishReason) state.finishReason = delta.finishReason;
            if (delta.memoryOps?.length) state.memoryOps = delta.memoryOps;
            if (delta.searchStatus) state.searchStatus = delta.searchStatus;
            if (delta.status?.text && !closed) enqueueEvent(controller, "status", { text: delta.status.text });
            if (delta.search && !closed) enqueueEvent(controller, "search", delta.search);
            if (delta.recall && !closed) enqueueEvent(controller, "recall", delta.recall);
            if (delta.teacherTool && !closed) enqueueEvent(controller, "teacherTool", delta.teacherTool);
            if (delta.choices && !closed) enqueueEvent(controller, "choices", delta.choices);
            if (delta.offer && !closed) enqueueEvent(controller, "offer", delta.offer);
            if (delta.placement && !closed) enqueueEvent(controller, "placement", delta.placement);
            if (delta.explainCheck && !closed) enqueueEvent(controller, "explainCheck", delta.explainCheck);
            if (delta.homeworkCheck && !closed) enqueueEvent(controller, "homeworkCheck", delta.homeworkCheck);
            if (delta.followUp?.items.length && !closed) enqueueEvent(controller, "followUp", delta.followUp);
            if (typeof delta.text === "string" && delta.text) {
              state.text += delta.text;
              if (!closed) enqueueEvent(controller, "delta", { text: delta.text });
            }
          }

          if (localController.signal.aborted) throw abortError();
          if (!state.finishReason) {
            throw Object.assign(new Error("模型流缺少完成标记"), { reason: "stream_incomplete" });
          }
          if (!state.text) {
            const error: any = new Error("AI 没有返回可显示内容，请重新发送一次");
            error.reason = "empty_ai_response";
            error.providerUsage = state.providerUsage;
            throw error;
          }
          if (state.finishReason === "length") {
            const error: any = new Error("AI 输出达到长度上限，请重新发送一次");
            error.reason = "ai_output_truncated";
            error.providerUsage = state.providerUsage;
            error.finishReason = state.finishReason;
            throw error;
          }
          if (state.finishReason !== "stop") {
            throw Object.assign(new Error("模型未完成正式回答"), { reason: "ai_output_invalid" });
          }

          const settlement = (await onComplete(state)) || {};
          if (!closed && settlement.usage !== undefined) {
            enqueueEvent(controller, "usage", {
              usage: settlement.usage,
              ...(settlement.billing === undefined ? {} : { billing: settlement.billing }),
            });
          }
          // 可见回答结束之后才发出记忆操作（§6.4）；没有生效的操作就不发这个事件。
          if (!closed && state.memoryOps?.length) {
            enqueueEvent(controller, "memory", { operations: state.memoryOps });
          }
          if (!closed) {
            enqueueEvent(controller, "done", { finishReason: state.finishReason || "stop" });
            closed = true;
            controller.close();
          }
        } catch (cause) {
          const error: any = cause instanceof Error ? cause : new Error("stream failed");
          if (!error.reason) error.reason = "stream_failed";
          if (!error.providerUsage && state.providerUsage) error.providerUsage = state.providerUsage;
          if (!error.finishReason && state.finishReason) error.finishReason = state.finishReason;
          if (!error.providerRequestId && state.providerRequestId) error.providerRequestId = state.providerRequestId;

          let failure: StudyStreamFailure | void = undefined;
          if (!failureHandled) {
            failureHandled = true;
            try {
              failure = await onFailure?.(error, state);
            } catch {
              failure = undefined;
            }
          }
          if (!closed) {
            if (!localController.signal.aborted) {
              enqueueEvent(controller, "error", {
                code: safeErrorCode(error),
                ...(failure?.usageRefunded === true ? { usageRefunded: true } : {}),
              });
            }
            closed = true;
            controller.close();
          }
        } finally {
          stopHeartbeat();
          removeRequestAbort?.();
          removeRequestAbort = null;
        }
      })();
    },
    cancel() {
      closed = true;
      stopHeartbeat();
      abort();
      removeRequestAbort?.();
      removeRequestAbort = null;
    },
  });

  return body;
}
