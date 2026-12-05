import { homeworkCheckFrom, homeworkResultFrom, type HomeworkCheckEvent } from "../../shared/teacherTools.ts";
import { homeworkIssueId, storedHomeworkCheckFrom, type StoredHomeworkCheck } from "../../shared/storedHomeworkCheck.ts";
import { modelImagesForQuestion, sourceImagesForQuestion } from "../solve/questionQueue.ts";
import type { BatchCheckResult } from "../../shared/batchCheck.ts";

/**
 * The teacher's homework check, kept on the teacher reply it belongs to (docs/HOME_TEACHER_PLAN.md H5).
 * The value is the `homeworkCheck` stream event (shared/teacherTools.ts) in its saved form (shared/storedHomeworkCheck.ts): a pending job
 * id, the whole list (with the questions already gone through) or "failed". While the answer is on its way the message may also carry
 * `{ status: "running" }`; that one is never saved, synced or restored.
 * Pure logic: attaching it, reading it back, finishing a pending one, marking a question as gone through, and working out what the
 * learner's tap on a flagged question sends (its words and the photos it needs, taken from the learner message the check read).
 */

type MessageLike = { id?: unknown; role?: unknown; [key: string]: unknown };

/** What a message carries while a check is live or saved. */
export type HomeworkCheckState = StoredHomeworkCheck | { status: "running" };

/** A photo of the learner's homework, in the form the study requests send. */
export type HomeworkSourceImage = { dataUrl: string; mediaType: string; base64: string };

/** A flagged question the learner tapped, named by the reply that holds the list and the issue id (`homeworkIssueId`). */
export type HomeworkIssuePick = { messageId: string; issueId: string };

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** A stored or restored value, re-read with the same rules as the saved form. Null for anything that is not a check (running included). */
export function storedHomeworkCheck(value: unknown): StoredHomeworkCheck | null {
  return storedHomeworkCheckFrom(value);
}

/** What a message holds right now: a live `running` line or a check in its saved form; null for anything else. */
export function homeworkCheckOf(message: MessageLike | null | undefined): HomeworkCheckState | null {
  if (!message || message.role !== "assistant") return null;
  const value = message.homeworkCheck;
  if (isObject(value) && value.status === "running") return { status: "running" };
  return storedHomeworkCheckFrom(value);
}

/**
 * The check to save with a finished reply: the turn's last `homeworkCheck` event in its saved form. A `running` event that nothing
 * followed is not saved. Spread into the reply: `{ ...homeworkForReply(event) }`.
 */
export function homeworkForReply(event: unknown): { homeworkCheck?: StoredHomeworkCheck } {
  const check = homeworkCheckFrom(event);
  const stored = check ? storedHomeworkCheckFrom(check) : null;
  return stored ? { homeworkCheck: stored } : {};
}

/**
 * The check to save with a finished reply, from the two places a turn can learn it: the last live `homeworkCheck` event of the stream
 * and the `homeworkCheck` of the turn's final result (the reply job's receipt, which also reaches a queue delivery or a reconnect that
 * missed the live event). Both are read in the saved form, so `running` and a half list are nothing. When both hold a check, the
 * further-along one wins (done beats failed beats pending; two different jobs: the final result's), a tie goes to the final result.
 */
export function homeworkForTurn(live: unknown, final: unknown): { homeworkCheck?: StoredHomeworkCheck } {
  const fromLive = storedHomeworkCheckFrom(live);
  const fromFinal = storedHomeworkCheckFrom(final);
  if (!fromLive && !fromFinal) return {};
  if (!fromLive) return { homeworkCheck: fromFinal! };
  if (!fromFinal) return { homeworkCheck: fromLive };
  const liveJob = fromLive.status === "failed" ? "" : fromLive.jobId;
  const finalJob = fromFinal.status === "failed" ? "" : fromFinal.jobId;
  if (liveJob && finalJob && liveJob !== finalJob) return { homeworkCheck: fromFinal };
  return { homeworkCheck: rank(fromLive) > rank(fromFinal) ? fromLive : fromFinal };
}

/**
 * Puts a `homeworkCheck` stream event on the reply it belongs to (by id). Returns a new list; the other messages are untouched.
 * An event that does not read as a check changes nothing. A finished list is never replaced by a later live event, and `running` never
 * replaces anything but an earlier `running`.
 */
export function withHomeworkCheckOnMessage<T extends MessageLike>(messages: readonly T[], messageId: unknown, event: unknown): T[] {
  const check = homeworkCheckFrom(event);
  if (!check || typeof messageId !== "string" || !messageId) return [...messages];
  return messages.map(message => {
    if (message.role !== "assistant" || message.id !== messageId) return message;
    const current = homeworkCheckOf(message);
    if (current?.status === "done") return message;
    if (check.status === "running" && current && current.status !== "running") return message;
    return { ...message, homeworkCheck: check };
  });
}

/** Takes the check off a reply (the same answer is generated again). */
export function withoutHomeworkCheck<T extends MessageLike>(messages: readonly T[], messageId: unknown): T[] {
  if (typeof messageId !== "string" || !messageId) return [...messages];
  return messages.map(message => {
    if (message.id !== messageId || !("homeworkCheck" in message)) return message;
    const { homeworkCheck: _removed, ...rest } = message;
    return rest as T;
  });
}

/** The pending checks in a conversation: which reply holds each and which job to ask about. */
export function pendingHomeworkJobs(messages: readonly MessageLike[]): Array<{ messageId: string; jobId: string }> {
  const jobs: Array<{ messageId: string; jobId: string }> = [];
  for (const message of messages) {
    const check = homeworkCheckOf(message);
    if (check?.status === "pending" && typeof message.id === "string" && message.id) jobs.push({ messageId: message.id, jobId: check.jobId });
  }
  return jobs;
}

/**
 * What a batch check job's status says about a pending check: the whole list, a failure, or null while it is still going
 * (queued, running, or waiting to be settled). A finished job whose list is not whole is a failure, never a part of the list.
 * `imageCount` is how many photos the learner message the check read has.
 */
export function homeworkOutcomeFromJob(
  job: { status?: unknown; result?: unknown } | null | undefined,
  jobId: string,
  imageCount: number,
): HomeworkCheckEvent | null {
  if (!job) return null;
  if (job.status === "failed") return { status: "failed" };
  if (job.status !== "succeeded") return null;
  const stored = isObject(job.result) ? job.result.batchCheck : null;
  const result = homeworkResultFrom(stored, imageCount > 0 ? imageCount : undefined);
  return result ? { status: "done", jobId, result } : { status: "failed" };
}

/**
 * Finishes a pending check: the reply keeps its job id until the job says how it ended. Only a reply whose check is still pending
 * for this job changes (done: the list; failed: failed). `running`, `pending` and null change nothing.
 */
export function settleHomeworkCheck<T extends MessageLike>(messages: readonly T[], messageId: unknown, jobId: string, outcome: unknown): T[] {
  const check = outcome === null ? null : homeworkCheckFrom(outcome);
  if (!check || (check.status !== "done" && check.status !== "failed") || typeof messageId !== "string" || !messageId) return [...messages];
  if (check.status === "done" && check.jobId !== jobId) return [...messages];
  return messages.map(message => {
    if (message.role !== "assistant" || message.id !== messageId) return message;
    const current = homeworkCheckOf(message);
    if (current?.status !== "pending" || current.jobId !== jobId) return message;
    return { ...message, homeworkCheck: check };
  });
}

/**
 * Marks a flagged question as gone through, on the reply that holds the list. A reply without a whole list, an id that is not one of
 * its flagged questions, or a question already marked is left as it is.
 */
export function withHomeworkIssueSeen<T extends MessageLike>(messages: readonly T[], pick: HomeworkIssuePick | null | undefined): T[] {
  if (!pick?.messageId || !pick.issueId) return messages.slice();
  return messages.map(message => {
    if (message.role !== "assistant" || message.id !== pick.messageId) return message;
    const current = homeworkCheckOf(message);
    if (current?.status !== "done") return message;
    if (!current.result.issues.some(issue => homeworkIssueId(issue) === pick.issueId)) return message;
    if (current.seen?.includes(pick.issueId)) return message;
    return { ...message, homeworkCheck: { ...current, seen: [...(current.seen ?? []), pick.issueId] } };
  });
}

/** Records that the learner said "these were all right" for this list. Only a whole list takes it; once is enough. */
export function withHomeworkFeedback<T extends MessageLike>(messages: readonly T[], messageId: unknown): T[] {
  if (typeof messageId !== "string" || !messageId) return [...messages];
  return messages.map(message => {
    if (message.role !== "assistant" || message.id !== messageId) return message;
    const current = homeworkCheckOf(message);
    if (current?.status !== "done" || current.feedbackGiven || current.result.parseFailed || !current.result.complete) return message;
    return { ...message, homeworkCheck: { ...current, feedbackGiven: true } };
  });
}

const rank = (check: StoredHomeworkCheck | null): number => !check ? 0 : check.status === "pending" ? 1 : check.status === "failed" ? 2 : 3;

/**
 * A snapshot taken when a turn started can be older than the conversation now (a pending check finished, or a question was marked,
 * while the turn was on its way). For each reply in `snapshot`, takes the further-along check from `current`: done beats failed beats
 * pending beats nothing; two lists of the same job keep every question marked in either. A different job in `current` is not carried over.
 */
export function withCurrentHomeworkChecks<T extends MessageLike>(snapshot: readonly T[], current: readonly MessageLike[]): T[] {
  return snapshot.map(message => {
    if (message.role !== "assistant" || typeof message.id !== "string" || !message.id) return message;
    const older = storedHomeworkCheckFrom(message.homeworkCheck);
    const matches = current.filter(candidate => candidate.role === "assistant" && candidate.id === message.id);
    if (matches.length !== 1) return message;
    const newer = storedHomeworkCheckFrom(matches[0].homeworkCheck);
    if (!newer) return message;
    // Two different jobs are two different checks: the one in the snapshot stays.
    const olderJob = older && older.status !== "failed" ? older.jobId : "";
    const newerJob = newer.status !== "failed" ? newer.jobId : "";
    if (olderJob && newerJob && olderJob !== newerJob) return message;
    if (older?.status === "done" && newer.status === "done") {
      const seen = [...new Set([...(older.seen ?? []), ...(newer.seen ?? [])])];
      const feedbackGiven = older.feedbackGiven || newer.feedbackGiven;
      return { ...message, homeworkCheck: { ...newer, ...(seen.length ? { seen } : {}), ...(feedbackGiven ? { feedbackGiven: true as const } : {}) } };
    }
    if (rank(newer) <= rank(older)) return message;
    return { ...message, homeworkCheck: newer };
  });
}

function imageBlocks(content: unknown): Array<{ mediaType: string; base64: string }> {
  if (!Array.isArray(content)) return [];
  const blocks: Array<{ mediaType: string; base64: string }> = [];
  for (const block of content) {
    if (!isObject(block) || block.type !== "image" || !isObject(block.source)) continue;
    const { media_type: mediaType, data } = block.source;
    if (typeof mediaType === "string" && typeof data === "string" && mediaType && data) blocks.push({ mediaType, base64: data });
  }
  return blocks;
}

/** The photos a learner message holds on this device, in the order the model saw them (a restored message keeps them as `imageObjects`). */
export function messageImages(message: MessageLike | null | undefined): HomeworkSourceImage[] {
  if (!message) return [];
  if (Array.isArray(message.imageObjects)) {
    const restored = message.imageObjects.filter((image): image is HomeworkSourceImage => isObject(image) && typeof image.base64 === "string" && typeof image.mediaType === "string" && image.base64 !== "" && typeof image.dataUrl === "string");
    if (restored.length) return restored.map(image => ({ dataUrl: image.dataUrl, mediaType: image.mediaType, base64: image.base64 }));
  }
  const urls = Array.isArray(message.imageDataUrls) ? message.imageDataUrls : [];
  return imageBlocks(message.apiContent).map((image, index) => ({
    mediaType: image.mediaType,
    base64: image.base64,
    dataUrl: typeof urls[index] === "string" && urls[index] ? urls[index] as string : `data:${image.mediaType};base64,${image.base64}`,
  }));
}

/** The learner message a reply answers: the nearest learner message before it. Null when there is none. */
export function learnerMessageBefore<T extends MessageLike>(messages: readonly T[], messageId: unknown): T | null {
  const at = messages.findIndex(message => message.id === messageId);
  if (at < 0) return null;
  for (let index = at - 1; index >= 0; index -= 1) if (messages[index].role === "user") return messages[index];
  return null;
}

/** The photos the check read: the ones on the learner message before the reply that holds it. Empty when this device no longer has them. */
export function homeworkSourceImages(messages: readonly MessageLike[], messageId: unknown): HomeworkSourceImage[] {
  return messageImages(learnerMessageBefore(messages, messageId));
}

/** How many photos the learner message before the reply holds, counting the ones this device no longer has (`imageCount` on a saved message). */
export function homeworkSourceImageCount(messages: readonly MessageLike[], messageId: unknown): number {
  const learner = learnerMessageBefore(messages, messageId);
  if (!learner) return 0;
  const held = messageImages(learner).length;
  const recorded = Number(learner.imageCount);
  return Math.max(held, Number.isSafeInteger(recorded) && recorded > 0 ? recorded : 0);
}

/** What a tap on a flagged question sends as the learner's next message. */
export type HomeworkIssueTurn =
  | {
    ok: true;
    issueId: string;
    /** The learner message's words (from the caption builder). */
    text: string;
    /** The photos that show the question and go with the message (the page and the model see the same ones). */
    images: HomeworkSourceImage[];
  }
  | { ok: false; reason: "no_list" | "unknown_issue" | "need_original" };

/**
 * Works out the learner message for a tapped flagged question, in the same conversation:
 *  - the issue is looked up in the saved list by id (what the page passes is never trusted for its words);
 *  - the words come from `caption(image, number, transcript, sourceText)`; `image` is the photo number only when the check read several;
 *  - the photos are the ones of that question from the learner message the check read (`sourceImagesForQuestion` / `modelImagesForQuestion`:
 *    a question whose transcript is complete and has no figure goes by words alone);
 *  - a question that needs its photo (a figure, or a transcript that is not complete) while this device no longer has it is refused
 *    with `need_original`, and nothing is sent. When this device holds fewer photos than the check read, every such question is refused:
 *    the photo numbers cannot be trusted against a shortened list.
 */
export function homeworkIssueTurn(
  messages: readonly MessageLike[],
  pick: HomeworkIssuePick,
  caption: (image: number | null, number: string, transcript: string, sourceText: string) => string,
): HomeworkIssueTurn {
  const reply = messages.find(message => message.role === "assistant" && message.id === pick.messageId);
  const check = homeworkCheckOf(reply);
  if (check?.status !== "done") return { ok: false, reason: "no_list" };
  const issue = check.result.issues.find(candidate => homeworkIssueId(candidate) === pick.issueId);
  if (!issue) return { ok: false, reason: "unknown_issue" };
  const sources = homeworkSourceImages(messages, pick.messageId);
  const total = Math.max(sources.length, homeworkSourceImageCount(messages, pick.messageId), check.result.imageCount);
  const transcript = String(issue.transcript || "").trim();
  const question = {
    imageIndexes: issue.imageIndex ? [issue.imageIndex] : Array.from({ length: Math.max(1, total) }, (_, index) => index + 1),
    hasFigure: issue.hasFigure !== false || !transcript,
  };
  // A restored message drops the photos this device no longer has, so the list is shorter and the numbers `imageIndex` counts by
  // no longer line up with it: a question that needs its photo must not be sent with whichever photo now sits at that place.
  const photosMissing = sources.length < total;
  if (question.hasFigure && (photosMissing || sourceImagesForQuestion(question, sources).length === 0)) return { ok: false, reason: "need_original" };
  const images = modelImagesForQuestion(question, sources);
  const sourceText = String(learnerMessageBefore(messages, pick.messageId)?.displayText ?? "").trim();
  return {
    ok: true,
    issueId: pick.issueId,
    text: caption(issue.imageIndex && total > 1 ? Number(issue.imageIndex) : null, String(issue.number), transcript, sourceText),
    images,
  };
}

/** The list of a reply that holds a whole one, for drawing; null otherwise. */
export function homeworkListOf(message: MessageLike | null | undefined): { jobId: string; result: BatchCheckResult; seen: string[]; feedbackGiven: boolean } | null {
  const check = homeworkCheckOf(message);
  return check?.status === "done" ? { jobId: check.jobId, result: check.result, seen: check.seen ?? [], feedbackGiven: check.feedbackGiven === true } : null;
}
