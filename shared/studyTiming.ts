/** Content-free, local-clock measurements. Never subtract offsets from different spans. */
export const STUDY_TIMING_STAGES = [
  "send_click", "context_ready", "request_attempt", "request_body_read", "save_complete", "extraction_complete",
  "request", "require_user", "get_product_mode", "assert_mode_feature",
  "reserve_token_usage", "mark_token_provider_started", "provider_start_combined", "settle_token_usage",
  "release_token_usage", "record_token_provider_usage", "provider_start", "provider_call", "provider_headers", "provider_first_answer",
  "provider_stream_complete", "provider_result_save", "job_claim", "queue_wait_db", "job_dispatch",
  "job_finalize", "study_reply_worker_settle", "upload_roundtrip", "poll_roundtrip",
  "poll_sleep", "first_answer_received", "first_ui_delivery", "first_visible_frame", "response_complete",
  "local_save", "cloud_save", "cloud_image_upload", "cloud_document_commit", "image_preparation",
  "image_reference_access", "image_reference_read", "memory_load",
  // E12（PERFORMANCE_PLAN 第 2.8 批）后续小批使用；只追加，不改已有名字。
  "verify_token", "auth_get_user", "account_active", "admit_study_answer", "study_access_decision",
] as const;
export type StudyTimingStage = typeof STUDY_TIMING_STAGES[number];
export type StudyTimingEvent = {
  kind: "study_timing"; version: 1; requestId: string; spanId: string;
  runtime: "browser" | "cloudflare" | "netlify";
  stage: StudyTimingStage; elapsedMs: number; durationMs?: number;
  outcome: "ok" | "error";
  payloadBytes?: number; retryCount?: number;
  clockSource?: "database";
  durationOrigin?: "before_submission";
};
export type StudyTimingSink = (event: StudyTimingEvent) => void;
export const isStudyTimingId = (value: unknown): value is string => typeof value === "string"
  && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const stages = new Set<string>(STUDY_TIMING_STAGES);

export function createStudyTiming({ requestId, runtime, sink, clock = () => performance.now(), startedAt }: {
  requestId?: string; runtime: StudyTimingEvent["runtime"]; sink?: StudyTimingSink; clock?: () => number; startedAt?: number;
}) {
  let id = isStudyTimingId(requestId) ? requestId : crypto.randomUUID();
  const spanId = crypto.randomUUID();
  const started = startedAt ?? clock();
  const once = new Set<string>();
  let attempts = 0;
  const emit = (stage: string, outcome: "ok" | "error", start?: number) => {
    if (!sink || !stages.has(stage)) return;
    try {
      const end = clock();
      const elapsedMs = stage === "send_click" ? 0 : Math.max(0, end - started);
      const durationMs = start === undefined ? undefined : Math.max(0, end - start);
      if (!Number.isFinite(elapsedMs) || (durationMs !== undefined && !Number.isFinite(durationMs))) return;
      sink({ kind: "study_timing", version: 1, requestId: id, spanId, runtime,
        stage: stage as StudyTimingStage, elapsedMs, outcome,
        ...(durationMs === undefined ? {} : { durationMs }) });
    } catch { /* Diagnostics cannot break an answer, settlement, or persistence. */ }
  };
  return {
    requestAttempt(payloadBytes: number) {
      if (!sink || !Number.isSafeInteger(payloadBytes) || payloadBytes < 0) return;
      try { sink({ kind: "study_timing", version: 1, requestId: id, spanId, runtime,
        stage: "request_attempt", elapsedMs: Math.max(0, clock() - started), outcome: "ok",
        payloadBytes, retryCount: attempts++ }); } catch {}
    },
    fork(): StudyTiming {
      const child = createStudyTiming({ runtime, sink, clock, startedAt: started });
      child.mark("send_click");
      return child;
    },
    get requestId() { return id; },
    // Queue IDs already identify the generation and survive retry. Diagnostics
    // adopt them; they never influence the payload hash or execution identity.
    identify(value: unknown) { if (isStudyTimingId(value)) id = value; },
    preparedImage(durationMs: number) {
      // Preparation happens before Send. Its duration is not request latency,
      // and parallel images' durations must not be summed as wall-clock time.
      if (!sink || !Number.isFinite(durationMs) || durationMs < 0) return;
      try { sink({ kind: "study_timing", version: 1, requestId: id, spanId, runtime,
        stage: "image_preparation", durationMs, elapsedMs: Math.max(0, clock() - started),
        outcome: "ok", durationOrigin: "before_submission" }); } catch {}
    },
    databaseQueueWait(createdAt: unknown, startedAt: unknown, attempt: unknown) {
      // Both fields are written by PostgreSQL now(), not by the browser/Worker.
      // Restrict to the first claim; later claims are recovery, not queue wait.
      if (!sink || attempt !== 1 || typeof createdAt !== "string" || typeof startedAt !== "string") return;
      const durationMs = Date.parse(startedAt) - Date.parse(createdAt);
      if (!Number.isFinite(durationMs) || durationMs < 0) return;
      try { sink({ kind: "study_timing", version: 1, requestId: id, spanId, runtime,
        stage: "queue_wait_db", durationMs, elapsedMs: Math.max(0, clock() - started), outcome: "ok", clockSource: "database" }); } catch {}
    },
    mark(stage: StudyTimingStage) { if (!once.has(stage)) { once.add(stage); emit(stage, "ok"); } },
    async timed<T>(stage: string, fn: () => PromiseLike<T> | T): Promise<T> {
      const start = clock();
      try { const result = await fn(); emit(stage, "ok", start); return result; }
      catch (error) { emit(stage, "error", start); throw error; }
    },
  };
}
export interface StudyTiming {
  readonly requestId: string;
  requestAttempt(payloadBytes: number): void;
  fork(): StudyTiming;
  identify(value: unknown): void;
  preparedImage(durationMs: number): void;
  databaseQueueWait(createdAt: unknown, startedAt: unknown, attempt: unknown): void;
  mark(stage: StudyTimingStage): void;
  timed<T>(stage: string, fn: () => PromiseLike<T> | T): Promise<T>;
}
