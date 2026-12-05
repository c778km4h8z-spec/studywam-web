import { replyRecoveryCopy } from "../copy/replyRecovery.ts";
import { actorBoundSession } from "../auth/actorBoundSession.ts";
import { askClaude, stopStudyReply, aiErrorMessage, retryStudyReplyCancellations } from "../ai/studyApi.ts";
import { finishReplyRecovery, getReplyRecovery, REPLY_RECOVERY_MAX_AGE_MS } from "../ai/replyRecoveryStorage.ts";
import { updateTeammateClassroom, readHistorySessionRaw } from "../localStudyStorage.ts";
import { restoreLiveDiagramMarkers } from "../../shared/diagramMessage.ts";
import { isTeammateId, teammateAnswerWithDiagrams, validClassroom, type TeammateRequestExtra, type LessonMessage, type TeammateClassroom, type TeammateQuote, type TeammateSpeaker } from "../../shared/teammates.ts";
import { teammatesCopy as copy } from "../copy/teammates.ts";
import { beginTurn, TurnError } from "../../shared/teammateRequest.ts";
import type { AuthSessionGetter } from "../auth/sessionRequest.ts";
import { parseMateState, splitMateState, type MateStateUpdate } from "../../shared/mateState.ts";
import { readTeammateImages, teammateImageBlocks } from "./teammateImages.ts";

type Identity = { ownerId: string; sessionId: string };
const mayPass = (input: string) => { try { return JSON.parse(input).mayPass === true; } catch { return false; } };
export async function readClassroom({ ownerId, sessionId }: Identity): Promise<TeammateClassroom | null> {
  const session = await readHistorySessionRaw(ownerId, sessionId);
  if (!session) throw new Error(copy.changed);
  return validClassroom(session.teammates) ? session.teammates : null;
}
/** True when `words` are still part of the learner's own (authored) message. */
export async function isAuthoredClassroomQuote(identity: Identity, messageId: string, words: string): Promise<boolean> {
  const room = await readClassroom(identity);
  return Boolean(room?.messages.some(m => m.id === messageId && m.role === "user" && m.authored !== false && m.text.includes(words)));
}
export async function beginContribution(identity: Identity, room: TeammateClassroom | null,
  speaker: TeammateSpeaker, question: string, problem: string, lesson: LessonMessage[], quote?: TeammateQuote,
  reuseUserMessageId?: string,
  authored = true,
  extra?: TeammateRequestExtra,
  /** A new learner message: its id chosen ahead (its pictures are stored under it first) and how many pictures it has.
   * from: in a private conversation, the participant asking (the message is theirs, not the learner's). */
  learner: { messageId?: string; images?: number; from?: TeammateSpeaker } = {},
): Promise<TeammateClassroom> {
  const next = await updateTeammateClassroom(identity.ownerId, identity.sessionId, room, (current, session) => {
    try {
      return beginTurn(current, session, { actorId: identity.ownerId, speaker, question, problem, lesson, quote, reuseUserMessageId, authored, extra, learner,
        newId: () => `msg-${crypto.randomUUID()}`, now: new Date().toISOString() });
    } catch (cause) { throw cause instanceof TurnError ? new Error(copy[cause.code]) : cause; }
  });
  return next!;
}
/** An explicit retry is counted as another call before any resubmission. */
export async function reserveContributionRetry(identity: Identity, room: TeammateClassroom): Promise<TeammateClassroom> {
  return (await updateTeammateClassroom(identity.ownerId, identity.sessionId, room, state => {
    if (!state?.pending || state.pending.actorId !== identity.ownerId) throw new Error(copy.changed);
    return { ...state, calls: state.calls + 1, revision: state.revision + 1 };
  }))!;
}
export type ContributionOptions = Identity & {
  room: TeammateClassroom; accessToken: string; getSession?: AuthSessionGetter; signal: AbortSignal;
  subject: string; isCurrent: () => boolean; retryFailed?: boolean; onChange?: (room: TeammateClassroom) => Promise<void>; onPreview?: (text: string) => void;
  /** The speaker is searching the learning memory (true) or done searching (false). */
  onRecall?: (recalling: boolean) => void;
  /** The speaker chose to stay silent this round (only when its request allowed it): nothing is stored. */
  onPass?: (speaker: string) => void;
  /** The speaker's hidden state block, if the reply had one (teammates page and solve page). */
  onState?: (speaker: string, update: MateStateUpdate | null) => void;
  /** Asked before the reply is stored: whom its speaker now goes to message privately, if anyone (stored as sentTo). */
  sendsTo?: (update: MateStateUpdate | null) => TeammateSpeaker | undefined;
  /** This reply passes on what that participant answered privately (stored as replyFrom). */
  replyFrom?: TeammateSpeaker;
  /** The learner lets this speaker go online (search and read official pages); the server still checks the plan. */
  webSearch?: boolean;
  /** A web search or page read started ("searching") or finished. */
  onSearch?: (status: string | undefined) => void;
};
/** A retry uses the durable receipt first. Only the shared confirmed-failure path
 * can create another attempt, with the same user-visible contribution identity. */
export async function observeContribution(options: ContributionOptions): Promise<TeammateClassroom> {
  const { ownerId, sessionId, accessToken, getSession, signal, isCurrent, subject } = options;
  let room = options.room;
  const pending = room.pending;
  if (!pending) throw new Error(copy.changed);
  if (pending.actorId !== ownerId) throw new Error(copy.foreignPending);
  if (Date.now() - Date.parse(pending.at) > REPLY_RECOVERY_MAX_AGE_MS) throw new Error(replyRecoveryCopy.expired);
  signal.throwIfAborted();
  if (!isCurrent()) throw new Error(copy.changed);
  if (options.retryFailed) { room = await reserveContributionRetry({ ownerId, sessionId }, room); await options.onChange?.(room); }
  const boundSession = actorBoundSession(ownerId, getSession, isCurrent, signal);
  await retryStudyReplyCancellations(ownerId, accessToken, { getSession: boundSession, signal, isCurrent });
  signal.throwIfAborted();
  if (!isCurrent()) throw new Error(copy.changed);
  let jobId: string | undefined;
  // The pictures of the learner message being answered go first, as in the ordinary chat; reloads read them back.
  const images = await teammateImageBlocks(await readTeammateImages(ownerId, sessionId, pending.userMessageId));
  signal.throwIfAborted();
  const content = images.length ? [...images, { type: "text" as const, text: pending.input }] : pending.input;
  const result = await askClaude([{ role: "user", content }], subject, "chat", accessToken, "default", {
    getSession: boundSession, signal, generationKey: pending.generationKey, memoryTools: true, thinking: false,
    webSearch: options.webSearch === true ? true : undefined, onSearch: (update: { status?: string }) => options.onSearch?.(update.status),
    teammate: { version: 1, id: pending.speaker }, retryFailed: options.retryFailed,
    recovery: { ownerId, sessionId, studentMessageId: pending.userMessageId, replyMessageId: pending.replyMessageId, kind: "teammate", snapshot: {} },
    // The hidden state block never reaches the preview either.
    replyContext: { student: pending.input, evaluation: false }, onReply: reply => options.onPreview?.(splitMateState(restoreLiveDiagramMarkers(reply.displayText, reply.diagrams)).text), onRecoveryJob: id => { jobId = id; },
    onRecall: update => options.onRecall?.(update.status === "recalling"),
  });
  signal.throwIfAborted();
  if (!isCurrent()) throw new Error(copy.changed);
  // The state block is for the app, not the learner: store the visible reply only, with its diagrams (the reply's
  // display text has them taken out, at offsets the state block after them does not move).
  const split = splitMateState(result.reply ? result.reply.displayText : result.text);
  const update = parseMateState(split.json);
  const answer = teammateAnswerWithDiagrams(split.text, result.reply?.diagrams);
  if (!answer.trim() && !split.json) throw new Error(copy.failed);
  if (!answer.trim()) {
    // A speaker allowed to stay silent in a group round said nothing: the round goes on without a message from it.
    if (!update?.pass || !mayPass(pending.input)) throw new Error(copy.failed);
    const current = await readClassroom({ ownerId, sessionId });
    if (current?.pending?.generationKey !== pending.generationKey) throw new Error(copy.changed);
    const next = await updateTeammateClassroom(ownerId, sessionId, current, state => {
      if (!state || state.pending?.generationKey !== pending.generationKey) throw new Error(copy.changed);
      const { pending: _pending, ...rest } = state;
      return { ...rest, revision: state.revision + 1 };
    });
    await finishReplyRecovery(ownerId, pending.generationKey, jobId);
    options.onState?.(pending.speaker, update);
    options.onPass?.(pending.speaker);
    return next!;
  }
  const current = await readClassroom({ ownerId, sessionId });
  if (current?.pending?.generationKey !== pending.generationKey) throw new Error(copy.changed);
  const next = await updateTeammateClassroom(ownerId, sessionId, current, state => {
    if (!state || state.pending?.generationKey !== pending.generationKey) throw new Error(copy.changed);
    const { pending: _pending, ...rest } = state;
    const sentTo = options.sendsTo?.(update), replyFrom = options.replyFrom;
    const message = { id: pending.replyMessageId, role: "assistant" as const, speaker: pending.speaker, text: answer, at: new Date().toISOString(),
      ...(sentTo && sentTo !== pending.speaker ? { sentTo } : {}), ...(replyFrom && replyFrom !== pending.speaker ? { replyFrom } : {}) };
    return { ...rest, revision: state.revision + 1, messages: [...state.messages, message] };
  });
  await finishReplyRecovery(ownerId, pending.generationKey, jobId);
  options.onState?.(pending.speaker, update);
  return next!;
}
export async function stopContribution(identity: Identity, room: TeammateClassroom, accessToken: string, getSession?: AuthSessionGetter, isCurrent: () => boolean = () => true, onCancellationPending?: (cause: unknown) => void): Promise<TeammateClassroom> {
  const pending = room.pending;
  if (!pending) return room;
  let cancellationFailure: unknown;
  if (pending.actorId === identity.ownerId && Date.now() - Date.parse(pending.at) <= REPLY_RECOVERY_MAX_AGE_MS) {
    try { await stopStudyReply(identity.ownerId, pending.generationKey, accessToken, { getSession: actorBoundSession(identity.ownerId, getSession, isCurrent), isCurrent, cancelMode: "chat", recovery: { ...identity, studentMessageId: pending.userMessageId, replyMessageId: pending.replyMessageId, kind: "teammate", snapshot: {} } }); }
    catch (cause) {
      // stopStudyReply writes an immutable local tombstone before the request.
      // An unavailable network cannot prevent local Stop/delete; the existing
      // cancellation outbox still owns delivery of that same task's cancellation.
      const proof = await getReplyRecovery(identity.ownerId, pending.generationKey);
      if (proof?.state !== "stopped" || proof.sessionId !== identity.sessionId || proof.replyMessageId !== pending.replyMessageId) throw cause;
      cancellationFailure = cause;
    }
  }
  const next = await updateTeammateClassroom(identity.ownerId, identity.sessionId, room, state => {
    if (!state || state.pending?.generationKey !== pending.generationKey) throw new Error(copy.changed);
    const { pending: _pending, ...rest } = state;
    return { ...rest, revision: state.revision + 1 };
  });
  if (cancellationFailure) onCancellationPending?.(cancellationFailure);
  return next!;
}

/** Keep internal CAS/parser codes out of learner-facing error messages. */
export function classroomError(cause: unknown): string {
  const message = (cause as Error)?.message || "";
  if (message === "teammate_quote_stale") return copy.staleQuote;
  if (["teammate_changed", "teammate_history_deleted", "invalid_teammate_state"].includes(message)) return copy.changed;
  if (message === "teammate_context_large") return copy.contextLarge;
  if (["QuotaExceededError", "UnknownError", "InvalidStateError"].includes((cause as Error)?.name)) return copy.saveFailed;
  return aiErrorMessage(cause) || copy.failed;
}

/** The participant whose private answer a frozen relay request passes on, if any (so a resumed relay keeps its
 * "Message from …" line). */
export function relayedFrom(input: string): { replyFrom?: TeammateSpeaker } {
  try {
    const id = (JSON.parse(input) as { answerFrom?: { id?: unknown } })?.answerFrom?.id;
    return id === "teacher" || isTeammateId(id) ? { replyFrom: id as TeammateSpeaker } : {};
  } catch { return {}; }
}
