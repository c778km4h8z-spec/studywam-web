import { jobsServerCopy } from "../../../shared/copy/serverJobs.ts";
/** A lost answer must not hold the account's active-job slot indefinitely. */
export const STUDY_ORPHAN_GRACE_MS = 15 * 60_000;

type Job = Record<string, any>;

export async function expireUnrecoverableStudyJob(client: any, job: Job, nowMs: number): Promise<Job> {
  const lastActivity = Date.parse(job.heartbeat_at || job.started_at || job.updated_at || job.created_at);
  if (job.status !== "needs_reconcile" || job.parsed_result != null || job.response != null
    || !Number.isFinite(lastActivity) || nowMs - lastActivity < STUDY_ORPHAN_GRACE_MS
    || !Number.isInteger(job.attempt_count)) return job;

  // A single conditional write competes with receipt persistence and reclaim.
  // Advancing the execution epoch also fences late billing/finalization writes.
  // The original ledger, reservation and diagnostic fields remain untouched:
  // an unknown/settled charge must never be described as refunded.
  let query = client.from("study_reply_jobs").update({
    status: "failed",
    attempt_count: job.attempt_count + 1,
    request_payload: null,
    finished_at: new Date(nowMs).toISOString(),
    updated_at: new Date(nowMs).toISOString(),
    response: {
      statusCode: 504,
      body: JSON.stringify({
        reason: "study_job_interrupted",
        error: jobsServerCopy.answerNotSaved,
      }),
    },
  }).eq("id", job.id).eq("user_id", job.user_id)
    .eq("status", "needs_reconcile").eq("attempt_count", job.attempt_count)
    .is("parsed_result", null).is("response", null);
  for (const field of ["heartbeat_at", "started_at", "updated_at"] as const) {
    query = job[field] == null ? query.is(field, null) : query.eq(field, job[field]);
  }
  const result = await query.select("*").maybeSingle();
  if (result.error) throw result.error;
  return result.data || job;
}
