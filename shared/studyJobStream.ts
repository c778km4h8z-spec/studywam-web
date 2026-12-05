import type { StudyTeacherEventCallback } from "./collectStudyStream.ts";
import { encodeStudyStreamEvent, STUDY_STREAM_HEARTBEAT, STUDY_STREAM_HEARTBEAT_MS, type StudyStreamEventData, type StudyStreamEventName } from "./studyStreamEvents.ts";

/** HTTP is only the live delivery channel. The durable job/receipt is the
 * execution authority; failure here never schedules a replacement generation. */
export function createStudyJobStream(options: {
  jobId: string;
  signal?: AbortSignal;
  track?: (promise: Promise<void>) => void;
  /** Durable execution outlives this delivery channel; requires lifetime tracking. */
  detachExecution?: boolean;
  initialThinking?: boolean;
  /** thinking：一段推理开始时调用，只发空的 thinking 事件，不带推理内容。 */
  run: (emit: (text: string) => void, signal: AbortSignal, thinking: () => void, search: (data: StudyStreamEventData["search"]) => void, teacherEvent: StudyTeacherEventCallback) => Promise<Record<string, any>>;
}) {
  const abort = new AbortController();
  const execution = options.detachExecution ? new AbortController() : abort;
  let closed = false;
  let closeDelivery = () => {};
  const cancel = () => { abort.abort(); if (options.detachExecution) closeDelivery(); };
  options.signal?.addEventListener("abort", cancel, { once: true });
  if (options.signal?.aborted) cancel();
  const cleanup = () => options.signal?.removeEventListener("abort", cancel);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      closeDelivery = () => { if (!closed) { closed = true; controller.close(); } };
      if (abort.signal.aborted && options.detachExecution) closeDelivery();
      const send = <K extends StudyStreamEventName>(event: K, data: StudyStreamEventData[K]) => {
        if (!closed && !abort.signal.aborted) controller.enqueue(new TextEncoder().encode(encodeStudyStreamEvent(event, data)));
      };
      const running = (async () => {
        // Comments keep idle intermediaries alive, but are never answer text.
        const heartbeat = setInterval(() => {
          if (!closed && !abort.signal.aborted) controller.enqueue(new TextEncoder().encode(STUDY_STREAM_HEARTBEAT));
        }, STUDY_STREAM_HEARTBEAT_MS);
        try {
          execution.signal.throwIfAborted();
          send("start", { requestId: options.jobId });
          if (options.initialThinking) send("thinking", {});
          const result = await options.run(text => { if (text) send("delta", { text }); }, execution.signal, () => send("thinking", {}), data => send("search", data), delta => {
            if (delta.status?.text) send("status", { text: delta.status.text });
            if (delta.teacherTool) send("teacherTool", delta.teacherTool);
            if (delta.choices) send("choices", delta.choices);
            if (delta.offer) send("offer", delta.offer);
            if (delta.followUp) send("followUp", delta.followUp);
            if (delta.placement) send("placement", delta.placement);
            if (delta.explainCheck) send("explainCheck", delta.explainCheck);
            if (delta.homeworkCheck) send("homeworkCheck", delta.homeworkCheck);
          });
          execution.signal.throwIfAborted();
          send("usage", { usage: result.usage || null, billing: result.billing || null });
          // The final result is the already-confirmed job response, including
          // metadata for canonical parsing. Only delta is appended as UI text.
          send("done", { finishReason: "stop", result });
        } catch (cause: any) {
          const reason = typeof cause?.reason === "string" && /^[a-z][a-z0-9_]*$/.test(cause.reason)
            ? cause.reason : "stream_failed";
          send("error", { code: reason, ...(cause?.usageRefunded === true ? { usageRefunded: true } : {}) });
        } finally {
          clearInterval(heartbeat); cleanup();
          if (!closed) { closed = true; controller.close(); }
        }
      })();
      options.track?.(running);
      return options.detachExecution ? undefined : running;
    },
    cancel() { closed = true; cancel(); cleanup(); },
  });
}
