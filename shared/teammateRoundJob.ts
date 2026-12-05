import { isTeammateId, validClassroom, validTeammateQuote, TEAMMATE_IMAGES_MAX, TEAMMATE_LIMITS, TEAMMATE_STORED_ANSWER_MAX,
  type LessonMessage, type TeammateClassroom, type TeammateDiscussionArchive, type TeammateQuote, type TeammateSpeaker } from "./teammates.ts";
import { pairOf, validTeammateRoster, type TeammateRoster } from "./teammateRoster.ts";
import { validTeacher, type TeacherBotProfile } from "./botProfiles.ts";
import type { RoundEvent, RoundState } from "./teammateRound.ts";
import type { Locale } from "./i18n.ts";

/** One teammate round the server runs to the end (docs/MULTIPLAYER_PLAN.md, B): everything the round needs is frozen in
 * here when it is submitted, each turn's result is appended, and the browser merges the results back into its own copy
 * of the conversation and the roster. Stored privately per account; deleted once merged, or by the cleanup after a day. */

export const ROUND_JOB_VERSION = 1;
/** A serialised round stays well inside one storage object. */
export const ROUND_JOB_MAX_BYTES = 2_000_000;
/** Merged or not, a round object is removed this long after it was last updated. */
export const ROUND_JOB_TTL_MS = 24 * 60 * 60_000;
/** A round can grow by a public @, a private ask and its relay, and a teacher call; this bounds a malformed one. */
export const ROUND_MAX_TURNS = 12;

export type RoundJobStatus = "running" | "done" | "failed" | "stopped";
/** One turn: recorded with its reply task (`jobId`) before the task is submitted, so a retried step reconnects to the
 * same task instead of starting (and billing) another. `state` is the raw state block (parsed with parseMateState when
 * merged); `text` the stored reply. */
export type RoundTurn = {
  speaker: TeammateSpeaker; replyMessageId: string; generationKey: string; jobId: string; at: string;
  outcome: "running" | "spoke" | "passed" | "failed";
  text?: string; state?: string; sentTo?: TeammateSpeaker; replyFrom?: TeammateSpeaker;
};
/** A private ask made during the round (turn `turn`), for the two participants' own conversation: the asker's message
 * (`askMessageId`) and the answer (`replyMessageId`). */
export type RoundPrivateAsk = { turn: number; from: TeammateSpeaker; to: TeammateSpeaker; question: string; at: string;
  askMessageId: string; replyMessageId: string; generationKey: string; jobId: string;
  outcome: "running" | "answered" | "failed"; answer?: string; state?: string };

export type RoundJobEvent = (RoundEvent | { kind: "teacherJoined"; who?: undefined }) & { after: string };
export type TeammateRoundJob = {
  version: typeof ROUND_JOB_VERSION;
  id: string; sessionId: string; subject: string; locale: Locale;
  status: RoundJobStatus; createdAt: string; updatedAt: string;
  /** Cut in after the currently admitted task; never submit the remaining old discussion. */
  stopAfterActive?: boolean;
  /** The learner message the round answers (already in `room`), and the request inputs shared by every turn. */
  userMessageId: string; question: string; problem: string; lesson: LessonMessage[]; quote?: TeammateQuote;
  images?: number; archive?: TeammateDiscussionArchive;
  /** The conversation as submitted (no pending reply), the roster and teacher the requests are built from. */
  room: TeammateClassroom; roster: TeammateRoster; teacher: TeacherBotProfile; groupId?: string; groupsAllowed: boolean;
  names: Record<string, string>;
  /** Private conversations a speaker may ask in, by participant pair (`pairTarget`), as submitted. */
  pairs?: Record<string, TeammateClassroom>;
  round: RoundState;
  turns: RoundTurn[];
  privateAsks: RoundPrivateAsk[];
  /** Live events, each after a message id (as in the chat's own event list). */
  events: RoundJobEvent[];
  /** A failure code for the learner-facing message (never provider text). */
  error?: string;
};

const object = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === "object" && !Array.isArray(v));
const keys = (v: Record<string, unknown>, allowed: readonly string[]) => Object.keys(v).every(key => allowed.includes(key));
const id = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(v);
const date = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const speaker = (v: unknown): v is TeammateSpeaker => v === "teacher" || isTeammateId(v);
const count = (v: unknown, max: number) => Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) <= max;
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const speakers = (v: unknown, max = ROUND_MAX_TURNS) => Array.isArray(v) && v.length <= max && v.every(speaker);

export function validRoundState(v: unknown): v is RoundState {
  if (!object(v) || !keys(v, ["mode", "ids", "selected", "index", "named", "followUp", "spoke", "passed", "answers", "asked", "askedTeacherPrivately", "askedBy", "online", "webUses"])) return false;
  const answers = v.answers;
  return ["message", "peers", "resume"].includes(String(v.mode)) && speakers(v.ids) && speakers(v.selected) && speakers(v.named, ROUND_MAX_TURNS * 2) && (v.followUp === undefined || speakers(v.followUp)) && speakers(v.passed)
    && count(v.index, ROUND_MAX_TURNS) && count(v.spoke, ROUND_MAX_TURNS) && count(v.webUses, ROUND_MAX_TURNS)
    && typeof v.asked === "boolean" && typeof v.askedTeacherPrivately === "boolean" && typeof v.online === "boolean"
    && (v.askedBy === undefined || speaker(v.askedBy))
    && object(answers) && Object.entries(answers).every(([at, answer]) => /^\d{1,2}$/.test(at) && object(answer) && keys(answer, ["id", "text"])
      && speaker(answer.id) && text(answer.text, TEAMMATE_STORED_ANSWER_MAX));
}
function validTurn(v: unknown): v is RoundTurn {
  return object(v) && keys(v, ["speaker", "replyMessageId", "generationKey", "jobId", "at", "outcome", "text", "state", "sentTo", "replyFrom"])
    && speaker(v.speaker) && id(v.replyMessageId) && id(v.generationKey) && uuid(v.jobId) && date(v.at) && ["running", "spoke", "passed", "failed"].includes(String(v.outcome))
    && (v.outcome === "spoke" ? text(v.text, TEAMMATE_STORED_ANSWER_MAX) && String(v.text).trim().length > 0 : v.text === undefined)
    && (v.state === undefined || text(v.state, 4000))
    && [v.sentTo, v.replyFrom].every(other => other === undefined || speaker(other) && other !== v.speaker);
}
function validPrivateAsk(v: unknown): v is RoundPrivateAsk {
  return object(v) && keys(v, ["turn", "from", "to", "question", "at", "askMessageId", "replyMessageId", "generationKey", "jobId", "outcome", "answer", "state"])
    && count(v.turn, ROUND_MAX_TURNS) && speaker(v.from) && speaker(v.to) && v.from !== v.to
    && id(v.askMessageId) && id(v.replyMessageId) && id(v.generationKey) && uuid(v.jobId) && ["running", "answered", "failed"].includes(String(v.outcome))
    && text(v.question, TEAMMATE_LIMITS.question) && String(v.question).trim().length > 0
    && (v.outcome === "answered" ? text(v.answer, TEAMMATE_STORED_ANSWER_MAX) && String(v.answer).trim().length > 0 : v.answer === undefined)
    && (v.state === undefined || text(v.state, 4000)) && date(v.at);
}
const validLesson = (v: unknown) => Array.isArray(v) && v.length <= 400 && v.every(object);

export function validRoundJob(v: unknown): v is TeammateRoundJob {
  if (!object(v) || !keys(v, ["version", "id", "sessionId", "subject", "locale", "status", "createdAt", "updatedAt", "userMessageId", "question", "problem", "lesson", "quote",
    "images", "archive", "room", "roster", "teacher", "groupId", "groupsAllowed", "names", "pairs", "round", "turns", "privateAsks", "events", "error", "stopAfterActive"])) return false;
  const room = v.room as TeammateClassroom;
  return v.version === ROUND_JOB_VERSION && id(v.id) && id(v.sessionId) && text(v.subject, 80) && (v.locale === "zh" || v.locale === "en") && ["running", "done", "failed", "stopped"].includes(String(v.status))
    && (v.stopAfterActive === undefined || typeof v.stopAfterActive === "boolean")
    && date(v.createdAt) && date(v.updatedAt) && id(v.userMessageId) && text(v.question, TEAMMATE_LIMITS.question) && text(v.problem, TEAMMATE_LIMITS.context)
    && validLesson(v.lesson) && (v.quote === undefined || validTeammateQuote(v.quote))
    && (v.images === undefined || count(v.images, TEAMMATE_IMAGES_MAX) && Number(v.images) > 0)
    && (v.archive === undefined || object(v.archive) && keys(v.archive, ["text", "covered", "untilId"]) && text(v.archive.text, TEAMMATE_LIMITS.context) && count(v.archive.covered, 100_000) && id(v.archive.untilId))
    && validClassroom(room) && !room.pending && room.messages.some(message => message.id === v.userMessageId && message.role === "user")
    && validTeammateRoster(v.roster) && validTeacher(v.teacher) && (v.groupId === undefined || id(v.groupId)) && typeof v.groupsAllowed === "boolean"
    && object(v.names) && Object.keys(v.names).length <= 64 && Object.entries(v.names).every(([key, name]) => speaker(key) && text(name, 80))
    && (v.pairs === undefined || object(v.pairs) && Object.keys(v.pairs).length <= 16 && Object.entries(v.pairs).every(([key, pair]) => key.startsWith("dm:") && Boolean(pairOf(key)) && validClassroom(pair) && !pair.pending))
    && validRoundState(v.round) && Array.isArray(v.turns) && v.turns.length <= ROUND_MAX_TURNS && v.turns.every(validTurn)
    && Array.isArray(v.privateAsks) && v.privateAsks.length <= 2 && v.privateAsks.every(validPrivateAsk)
    && Array.isArray(v.events) && v.events.length <= ROUND_MAX_TURNS && v.events.every(event => object(event) && keys(event, ["kind", "who", "after"]) && id(event.after)
      && (event.kind === "askedTeacher" ? speaker(event.who) : event.kind === "teacherJoined" && event.who === undefined))
    // Only the latest turn and the latest private ask can still be running.
    && (v.turns as RoundTurn[]).slice(0, -1).every(turn => turn.outcome !== "running")
    && (v.privateAsks as RoundPrivateAsk[]).slice(0, -1).every(ask => ask.outcome !== "running")
    && (v.error === undefined || id(v.error));
}
/** Parses a stored or submitted round, refusing anything malformed or oversized. */
export function parseRoundJob(json: string): TeammateRoundJob | null {
  if (json.length > ROUND_JOB_MAX_BYTES) return null;
  try { const value: unknown = JSON.parse(json); return validRoundJob(value) ? value : null; } catch { return null; }
}
export const roundJobExpired = (job: Pick<TeammateRoundJob, "updatedAt">, now: number) => now - Date.parse(job.updatedAt) > ROUND_JOB_TTL_MS;
