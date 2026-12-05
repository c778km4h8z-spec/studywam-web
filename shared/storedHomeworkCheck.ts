import type { BatchCheckResult } from "./batchCheck.ts";
import { homeworkCheckFrom } from "./teacherTools.ts";

/**
 * The homework check as it is kept on the teacher reply it belongs to (docs/HOME_TEACHER_PLAN.md H5).
 * The live `homeworkCheck` stream event (shared/teacherTools.ts) is what the browser gets during the answer; this is the part of it
 * that is saved, synced and restored:
 *  - `running` is never kept: it is only a status line while the answer is on its way;
 *  - `pending` keeps the batch check job id, so the page can ask `/batch-check-status?jobId=` again after a reload;
 *  - `done` keeps the whole list (the same canonical form the event has), the questions the learner already went through (`seen`,
 *    issue ids as `homeworkIssueId` makes them) and whether "all of these were right" was reported (`feedbackGiven`);
 *  - `failed` keeps nothing else: there is no list, and a half list is never kept.
 */
export type StoredHomeworkCheck =
  | { status: "pending"; jobId: string }
  | { status: "failed" }
  | { status: "done"; jobId: string; result: BatchCheckResult; seen?: string[]; feedbackGiven?: true };

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The id of one flagged question inside a check: the same text the batch panel and the old batch flow use (`batch:<image>:<number>`). */
export function homeworkIssueId(issue: { imageIndex?: number | null; number?: number }): string {
  return `batch:${issue.imageIndex || 0}:${issue.number || 0}`;
}

/**
 * Reads a stored homework check in its one canonical form, or null. The list is read like the stream event (homeworkCheckFrom: a bad or
 * half list is null, never a part of it); `seen` keeps only ids of flagged questions that are really in the list, once each, in the
 * order they were seen. Callers that must refuse a non-canonical value (the cloud whitelist) compare the result with the input.
 */
export function storedHomeworkCheckFrom(value: unknown): StoredHomeworkCheck | null {
  if (!isObject(value)) return null;
  if (value.status === "failed") return { status: "failed" };
  if (value.status !== "pending" && value.status !== "done") return null;
  const event = homeworkCheckFrom(value.status === "pending" ? { status: "pending", jobId: value.jobId } : { status: "done", jobId: value.jobId, result: value.result });
  if (!event) return null;
  if (event.status === "pending") return { status: "pending", jobId: event.jobId };
  if (event.status !== "done") return null;
  const known = new Set(event.result.issues.map(homeworkIssueId));
  const seen = Array.isArray(value.seen)
    ? [...new Set(value.seen.filter((id): id is string => typeof id === "string" && known.has(id)))]
    : [];
  return {
    status: "done",
    jobId: event.jobId,
    result: event.result,
    ...(seen.length ? { seen } : {}),
    ...(value.feedbackGiven === true ? { feedbackGiven: true as const } : {}),
  };
}
