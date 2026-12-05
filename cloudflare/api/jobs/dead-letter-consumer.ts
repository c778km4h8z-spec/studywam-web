import { jobsServerCopy } from "../../../shared/copy/serverJobs.ts";
import type { AsyncJobMessage, CloudflareEnv, CloudflareQueueBatch, CloudflareQueueMessage } from "../types.ts";
import { validMessage } from "./consumer.ts";
import { workerClient } from "./legacy-runtime.ts";

const ACTIVE = ["queued", "running", "needs_reconcile"];
const INSERT_TIMEOUT_MS = 1500;

type OldFamily = "study_reply" | "batch_check" | "practice_generation" | "card_generation";
type Action = "terminal" | "released" | "reconcile_pending" | "manual_review" | "missing";
type Identity = { family: OldFamily; jobId: string; jobKind: "generation" | "replacement"; table: string };
type NewIdentity = { family: "notebook_material_recognition"; jobId: string }
  | { family: "teammate_round"; ownerId: string; roundId: string }
  | { family: "memory_review"; ownerId: string; conversationId: string }
  | { family: "history_reindex"; conversationId: string; revision: number };
type Outcome = { action: Action; note?: string; statusBefore?: string | null; userId?: string | null };
type JobRow = {
  id: string; user_id: string; status: string; attempt_count?: number;
  provider_started_at?: string | null; parsed_result?: unknown;
  reservation_key?: string | null;
};

/** The implementation must lock the job epoch/status/provider/result and ledger before it changes either. */
export type TerminateUnstarted = (input: {
  family: "study_reply" | "batch_check"; jobId: string; userId: string;
  attemptCount: number; reservationKey: string;
}) => Promise<boolean>;

export type DeadLetterOptions = {
  client?: any;
  terminateUnstarted?: TerminateUnstarted;
  insertTimeoutMs?: number;
};

function identityOf(body: unknown): Identity | NewIdentity | null {
  if (!validMessage(body)) return null;
  if (body.family === "memory_review") {
    return { family: body.family, ownerId: body.ownerId, conversationId: body.conversationId };
  }
  if (body.family === "notebook_material_recognition") {
    return { family: body.family, jobId: body.jobId };
  }
  if (body.family === "teammate_round") {
    return { family: body.family, ownerId: body.ownerId, roundId: body.roundId };
  }
  if (body.family === "history_reindex") {
    // The log carries no account id; the index is derived data and a later sync rebuilds it.
    return { family: body.family, conversationId: body.conversationId, revision: body.revision };
  }
  if (body.family === "study_reply" || body.family === "batch_check") {
    // Validation identifies study/batch jobs by jobId even when extra keys
    // are present in the primary consumer's accepted payload.
    return {
      family: body.family,
      jobId: body.jobId,
      jobKind: "generation",
      table: body.family === "study_reply" ? "study_reply_jobs" : "batch_check_jobs",
    };
  }
  const replacement = Boolean(body.replacementId);
  const jobId = replacement ? body.replacementId : body.jobId;
  if (!jobId) return null;
  return {
    family: body.family,
    jobId,
    jobKind: replacement ? "replacement" : "generation",
    table: replacement
      ? body.family === "practice_generation" ? "practice_generation_replacements" : "card_generation_replacements"
      : body.family === "practice_generation" ? "practice_generation_jobs" : "card_generation_jobs",
  };
}

function checked<T>(result: { data?: T; error?: unknown }): T {
  if (result.error) throw new Error("dead_letter_storage_error");
  return result.data as T;
}

async function updateOne(client: any, identity: Identity, row: JobRow, changes: Record<string, unknown>, condition: "unstarted" | "parsed" | "provider" | "queued"): Promise<boolean> {
  let query = client.from(identity.table).update(changes).eq("id", identity.jobId)
    .eq("user_id", row.user_id).eq("status", row.status);
  if (identity.family === "study_reply" || identity.family === "batch_check") {
    query = query.eq("attempt_count", row.attempt_count);
    if (condition === "parsed") query = query.not("parsed_result", "is", null);
    else if (condition === "provider") query = query.not("provider_started_at", "is", null).is("parsed_result", null);
    else query = query.is("provider_started_at", null).is("parsed_result", null).is("reservation_key", null);
  } else if (condition !== "queued") {
    throw new Error("dead_letter_invalid_transition");
  }
  const updated = checked<Array<{ id: string }>>(await query.select("id"));
  return Array.isArray(updated) && updated.length === 1;
}

async function settle(client: any, identity: Identity, row: JobRow, options: DeadLetterOptions): Promise<Outcome> {
  const base = { statusBefore: row.status, userId: row.user_id };
  if (row.status === "succeeded" || row.status === "failed") return { ...base, action: "terminal" };
  if (!ACTIVE.includes(row.status)) return { ...base, action: "manual_review", note: "unknown_status" };
  if (identity.family === "practice_generation" || identity.family === "card_generation") {
    if (row.status !== "queued") return { ...base, action: "manual_review", note: "no_provider_receipt" };
    const note = identity.family === "practice_generation"
      ? identity.jobKind === "replacement" ? jobsServerCopy.replaceTimeout : jobsServerCopy.practiceJobTimeout
      : jobsServerCopy.cardJobTimeout;
    const done = await updateOne(client, identity, row, {
      status: "failed", request_payload: null, note, finished_at: new Date().toISOString(),
    }, "queued");
    return done ? { ...base, action: "released", note: "queued_no_reservation" }
      : { ...base, action: "manual_review", note: "concurrent_change" };
  }
  if (row.parsed_result != null) {
    if (row.status === "needs_reconcile") return { ...base, action: "reconcile_pending" };
    const done = await updateOne(client, identity, row, {
      status: "needs_reconcile", error_reason: "dead_letter_result_saved",
      last_error_code: "dead_letter_result_saved", finished_at: null, updated_at: new Date().toISOString(),
    }, "parsed");
    return done ? { ...base, action: "reconcile_pending" }
      : { ...base, action: "manual_review", note: "concurrent_change" };
  }
  if (row.provider_started_at != null) {
    if (row.status === "needs_reconcile") return { ...base, action: "manual_review", note: "provider_result_unknown" };
    const done = await updateOne(client, identity, row, {
      status: "needs_reconcile", error_reason: "provider_result_unknown",
      error_message: jobsServerCopy.modelStartedUnconfirmed,
      last_error_code: "provider_result_unknown", finished_at: null, updated_at: new Date().toISOString(),
    }, "provider");
    return done ? { ...base, action: "manual_review", note: "provider_result_unknown" }
      : { ...base, action: "manual_review", note: "concurrent_change" };
  }
  if (row.reservation_key != null) {
    if (!options.terminateUnstarted) return { ...base, action: "manual_review", note: "pending_atomic_cleanup" };
    const done = await options.terminateUnstarted({ family: identity.family, jobId: identity.jobId,
      userId: row.user_id, attemptCount: row.attempt_count!, reservationKey: row.reservation_key });
    return done ? { ...base, action: "released" }
      : { ...base, action: "manual_review", note: "concurrent_change" };
  }
  // Claim precedes reservation persistence, so an active execution may still
  // have no reservation or provider marker on its job row.
  if (row.status !== "queued") {
    return { ...base, action: "manual_review", note: "possibly_active_execution" };
  }
  const reason = identity.family === "study_reply" ? "study_job_interrupted" : "batch_check_interrupted";
  const finishedAt = new Date().toISOString();
  const done = await updateOne(client, identity, row, {
    status: "failed", ...(identity.family === "study_reply" ? { request_payload: null } : {}),
    attempt_count: row.attempt_count! + 1,
    ...(identity.family === "study_reply" ? { response: { statusCode: 504, body: JSON.stringify({ reason, error: jobsServerCopy.backgroundAnswerFailed }) } } : {}),
    error_reason: reason, error_message: identity.family === "study_reply" ? jobsServerCopy.backgroundAnswerFailed : jobsServerCopy.batchStartFailed,
    last_error_code: reason, billing_status: "not_required", billing_finalized_at: finishedAt,
    finished_at: finishedAt, updated_at: finishedAt,
  }, "unstarted");
  return done ? { ...base, action: "released", note: "no_reservation" }
    : { ...base, action: "manual_review", note: "concurrent_change" };
}

async function record(client: any, identity: Identity, outcome: Outcome, timeoutMs: number): Promise<void> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    let query = client.from("async_job_dead_letters").insert({
      user_id: outcome.userId || null, family: identity.family, job_kind: identity.jobKind,
      job_id: identity.jobId, action: outcome.action, job_status_before: outcome.statusBefore || null,
      note: outcome.note || null,
    });
    if (typeof query.abortSignal === "function") query = query.abortSignal(abort.signal);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { abort.abort(); reject(new Error("dead_letter_record_timeout")); }, timeoutMs);
    });
    checked(await Promise.race([query, timeout]));
  } catch {
    console.error("[dead-letter]", { family: identity.family, jobId: identity.jobId, jobKind: identity.jobKind, code: "record_failed" });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function consumeDeadLetterMessage(message: CloudflareQueueMessage<AsyncJobMessage>, env: CloudflareEnv, options: DeadLetterOptions = {}): Promise<void> {
  let identity: Identity | NewIdentity | null = null;
  try {
    identity = identityOf(message.body);
    if (identity === null) {
      console.error("[dead-letter]", { code: "invalid_message" });
      return;
    }
    if (identity.family === "memory_review") {
      // The two-minute lease expires naturally; a later successful conversation save/index lets scheduleMemoryReview requeue after pending_until is over an hour old.
      console.error("[dead-letter]", { family: identity.family, ownerId: identity.ownerId,
        conversationId: identity.conversationId, action: "manual_review", code: "new_family_manual_review" });
      return;
    }
    if (identity.family === "notebook_material_recognition" || identity.family === "teammate_round" || identity.family === "history_reindex") {
      console.error("[dead-letter]", { ...identity, action: "manual_review", code: "new_family_manual_review" });
      return;
    }
    let client: any;
    try { client = options.client || workerClient(env); }
    catch {
      console.error("[dead-letter]", { family: identity.family, jobId: identity.jobId, jobKind: identity.jobKind, code: "client_unavailable" });
      return;
    }
    let outcome: Outcome;
    let row: JobRow | null = null;
    try {
      row = checked<JobRow | null>(await client.from(identity.table)
        .select(identity.family === "study_reply" || identity.family === "batch_check"
          ? "id,user_id,status,attempt_count,provider_started_at,parsed_result,reservation_key"
          : "id,user_id,status")
        .eq("id", identity.jobId).maybeSingle());
      outcome = row ? await settle(client, identity, row, options) : { action: "missing", note: "job_missing" };
    } catch {
      outcome = { action: "manual_review", note: "cleanup_failed", userId: row?.user_id, statusBefore: row?.status };
    }
    console.error("[dead-letter]", { family: identity.family, jobId: identity.jobId,
      jobKind: identity.jobKind, status: outcome.statusBefore || null, action: outcome.action,
      note: outcome.note || null });
    await record(client, identity, outcome, options.insertTimeoutMs ?? INSERT_TIMEOUT_MS);
  } catch {
    console.error("[dead-letter]", identity && "jobId" in identity
      ? { family: identity.family, jobId: identity.jobId, code: "consumer_failed" }
      : { code: "consumer_failed" });
  } finally {
    try { message.ack(); } catch { console.error("[dead-letter]", { code: "ack_failed" }); }
  }
}

export async function consumeDeadLetterBatch(batch: CloudflareQueueBatch<AsyncJobMessage>, env: CloudflareEnv, options: DeadLetterOptions = {}): Promise<void> {
  await Promise.all(batch.messages.map(message => consumeDeadLetterMessage(message, env, options)));
}
