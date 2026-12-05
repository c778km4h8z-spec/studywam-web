import { createThinkingRunTracker, type NormalizedStreamDelta, type StudyStreamState } from "./studyStreaming.ts";
import { createStudyAnswerText } from "./studyAnswerText.ts";
import { storedHomeworkCheckFrom, type StoredHomeworkCheck } from "./storedHomeworkCheck.ts";

export type StudyTeacherEventCallback = (delta: Pick<NormalizedStreamDelta, "status" | "teacherTool" | "choices" | "offer" | "followUp" | "placement" | "explainCheck" | "homeworkCheck">) => void | Promise<void>;

const homeworkRank = (check: StoredHomeworkCheck) => (check.status === "done" ? 2 : check.status === "pending" ? 1 : 0);

/** One provider iterator, no retry or second model call. The caller still owns
 * reservation, durable receipt and settlement, exactly as for a JSON answer. */
export async function collectStudyStream(
  stream: AsyncIterable<NormalizedStreamDelta>,
  onVisibleDelta: (text: string) => void | Promise<void>,
  signal?: AbortSignal,
  /** 一段推理开始时调用一次；不传任何推理内容。 */
  onThinking?: (() => void | Promise<void>) | null,
  onSearch?: ((search: NonNullable<NormalizedStreamDelta["search"]>) => void | Promise<void>) | null,
  onTeacherEvent?: StudyTeacherEventCallback | null,
) {
  const state: StudyStreamState = { text: "", providerUsage: null, finishReason: null, providerRequestId: null };
  const projection = createStudyAnswerText();
  const thinkingStarted = createThinkingRunTracker();
  // The last homework check state that is not "running" (docs/HOME_TEACHER_PLAN.md H4b). It is the one teacher event that outlives the
  // stream: it goes into the returned result (and so into the job receipt), because a queued job has no live channel and a dropped
  // connection would otherwise lose the list or its job id. "running" is only a status line and is never kept.
  let homeworkCheck: StoredHomeworkCheck | null = null;
  try {
    signal?.throwIfAborted();
    for await (const delta of stream) {
      signal?.throwIfAborted();
      if (thinkingStarted(delta) && onThinking) await onThinking();
      if (delta.usage) state.providerUsage = delta.usage;
      if (delta.providerRequestId) state.providerRequestId = delta.providerRequestId;
      if (delta.finishReason) state.finishReason = delta.finishReason;
      if (delta.memoryOps?.length) state.memoryOps = delta.memoryOps;
      if (delta.searchStatus) state.searchStatus = delta.searchStatus;
      if (delta.search && onSearch) await onSearch(delta.search);
      if (delta.homeworkCheck && delta.homeworkCheck.status !== "running") {
        const next = storedHomeworkCheckFrom(delta.homeworkCheck);
        // The better state is kept: a later failed never replaces a list or a job id, and a list replaces a job id, not the reverse.
        if (next && (!homeworkCheck || homeworkRank(next) >= homeworkRank(homeworkCheck))) homeworkCheck = next;
      }
      if (onTeacherEvent && (delta.status || delta.teacherTool || delta.choices || delta.offer || delta.followUp || delta.placement || delta.explainCheck || delta.homeworkCheck)) {
        await onTeacherEvent({ status: delta.status, teacherTool: delta.teacherTool, choices: delta.choices, offer: delta.offer, followUp: delta.followUp, placement: delta.placement, explainCheck: delta.explainCheck, homeworkCheck: delta.homeworkCheck });
      }
      if (delta.text) {
        state.text += delta.text;
        const visible = projection.push(delta.text);
        if (visible) await onVisibleDelta(visible);
      }
    }
    signal?.throwIfAborted();
    if (state.finishReason !== "stop" || !state.text.trim()) {
      throw Object.assign(new Error("模型未完整完成回答"), { statusCode: 502,
        reason: state.finishReason === "length" ? "ai_output_truncated"
          : !state.finishReason ? "stream_incomplete" : !state.text.trim() ? "empty_ai_response" : "ai_output_invalid" });
    }
    const tail = projection.finish();
    if (tail) await onVisibleDelta(tail);
    return { content: [{ type: "text", text: state.text.trim() }], providerUsage: state.providerUsage,
      finishReason: state.finishReason, providerRequestId: state.providerRequestId,
      ...(state.memoryOps?.length ? { memory: state.memoryOps } : {}),
      ...(state.searchStatus ? { searchStatus: state.searchStatus } : {}),
      ...(homeworkCheck ? { homeworkCheck } : {}) };
  } catch (cause) {
    const error = cause instanceof Error ? cause : new Error("stream failed");
    const evidence = error as Error & Partial<StudyStreamState>;
    Object.assign(error, { providerUsage: state.providerUsage || evidence.providerUsage || null,
      finishReason: state.finishReason || evidence.finishReason || null, providerRequestId: state.providerRequestId || evidence.providerRequestId || null });
    if (signal?.aborted) Object.assign(error, { reason: "stream_aborted", statusCode: 499 });
    throw error;
  }
}
