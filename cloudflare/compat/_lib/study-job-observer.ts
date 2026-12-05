import { encodeStudyStreamEvent, STUDY_STREAM_HEARTBEAT, STUDY_STREAM_HEARTBEAT_MS } from "../../../shared/studyStreamEvents.ts";
import { searchStatusFrom } from "../../../shared/webSearch.ts";

type Job = Record<string, any>;

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
}

/** This HTTP stream observes durable progress. It cannot claim, dispatch,
 * cancel, bill, or invoke a provider; its signal belongs only to its reader. */
export function createStudyJobObserver({
  jobId, load, after = 0, signal, intervalMs = 750, maxDurationMs = 120_000,
}: {
  jobId: string; load: () => Promise<Job | null>; after?: number; signal?: AbortSignal;
  intervalMs?: number; maxDurationMs?: number;
}) {
  const abort = new AbortController();
  let closed = false;
  const cancel = () => abort.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: Parameters<typeof encodeStudyStreamEvent>[0], data: any) => {
        if (!closed && !abort.signal.aborted) controller.enqueue(new TextEncoder().encode(encodeStudyStreamEvent(event, data)));
      };
      const began = Date.now();
      let offset = after, thinking = false, heartbeatAt = began, previousSearch = "";
      try {
        send("start", { requestId: jobId });
        while (!abort.signal.aborted) {
          const job = await load();
          if (!job) { send("error", { code: "study_job_not_found" }); break; }
          if (job.cancel_requested_at) { send("error", { code: "study_job_cancelled" }); break; }
          if (job.result_expired_at) { send("error", { code: "study_job_result_expired" }); break; }
          const progress = typeof job.progress_text === "string" ? job.progress_text : "";
          if (offset > progress.length) { send("error", { code: "study_observer_offset_invalid" }); break; }
          if (!thinking && job.thinking_started_at) { thinking = true; send("thinking", {}); }
          if (job.progress_search && typeof job.progress_search === "object" && !Array.isArray(job.progress_search)) {
            // Status only; a source list stored by an older worker reads as "searched" and is never sent.
            const status = Array.isArray(job.progress_search.sources) && job.progress_search.sources.length ? "searched"
              : searchStatusFrom(job.progress_search.status);
            const search = status ? { status } : {};
            const serialized = JSON.stringify(search);
            if (serialized !== previousSearch) { previousSearch = serialized; send("search", search); }
          }
          if (progress.length > offset) { send("delta", { text: progress.slice(offset) }); offset = progress.length; }
          if (job.status === "succeeded" && job.response?.statusCode === 200) {
            const result = JSON.parse(job.response.body);
            send("usage", { usage: result.usage || null, billing: result.billing || null });
            send("done", { finishReason: "stop", result }); break;
          }
          if (job.status === "failed" || job.status === "needs_reconcile") {
            send("error", { code: job.last_error_code || job.error_reason || "study_job_interrupted" }); break;
          }
          if (Date.now() - began >= maxDurationMs) { send("error", { code: "study_observer_reconnect" }); break; }
          if (Date.now() - heartbeatAt >= STUDY_STREAM_HEARTBEAT_MS) {
            if (!closed && !abort.signal.aborted) controller.enqueue(new TextEncoder().encode(STUDY_STREAM_HEARTBEAT));
            heartbeatAt = Date.now();
          }
          await pause(intervalMs, abort.signal);
        }
      } catch {
        send("error", { code: "study_observer_unavailable" });
      } finally {
        signal?.removeEventListener("abort", cancel);
        if (!closed) { closed = true; controller.close(); }
      }
    },
    cancel() { closed = true; cancel(); signal?.removeEventListener("abort", cancel); },
  });
}
