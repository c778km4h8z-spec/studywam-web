import { TEAMMATE_LIMITS, emptyClassroom, teammateInput, type LessonMessage, type TeammateClassroom, type TeammateQuote, type TeammateRequestExtra, type TeammateSpeaker } from "./teammates.ts";
import { memberAptitude, memberGender, memberProfile, type TeammateRoster } from "./teammateRoster.ts";
import { sinceTeacher } from "./teacherCall.ts";
import type { TeacherBotProfile } from "./botProfiles.ts";
import type { TeammateMessage } from "./teammates.ts";

/** What each speaker's request carries and how a turn opens in the room, as pure functions: the browser builds the
 * requests today and the server will build the same ones when it runs a round (docs/MULTIPLAYER_PLAN.md, B2). */

export type SpeakerContext = {
  roster: TeammateRoster;
  /** Everyone who can answer in this chat, in speaking order. */
  ids: readonly TeammateSpeaker[];
  /** Free accounts cannot talk in a group: their teammate can only go and ask the teacher. */
  groupsAllowed: boolean;
  teacher: TeacherBotProfile;
  groupId?: string;
  name: (id: string) => string;
};

/** The speaker's persona and the state it keeps (from the latest roster), who is here and whom it may go and ask. */
export function speakerExtra(context: SpeakerContext, speaker: TeammateSpeaker, messages: readonly TeammateMessage[], askedBy?: string): TeammateRequestExtra {
  const { roster, ids, name } = context, group = ids.length > 1, calledIn = speaker === "teacher" && !ids.includes("teacher");
  const participants = [...ids, ...(calledIn ? ["teacher" as const] : [])]
    .map(id => { const member = roster.members.find(item => item.id === id);
      return id === "teacher" ? { id, name: name(id) } : { id, name: name(id), aptitude: memberAptitude(member), gender: memberGender(member ?? { id }) }; });
  // Who the speaker may go and ask: in a group the others here (and the teacher, on call); in a private chat anyone.
  const askTargets = (group ? [...ids, ...(ids.includes("teacher") ? [] : ["teacher"])] : ["teacher", ...(context.groupsAllowed ? roster.members.map(member => member.id) : [])])
    .filter(id => id !== speaker);
  // The teacher's memory is the learning memory now (read on the server), not the roster's old teacherMemory.
  if (speaker === "teacher") return { profile: context.teacher, participants, askTargets,
    groupNotes: roster.groups?.find(item => item.id === context.groupId)?.notes, ...(calledIn ? { calledIn, askedBy: askedBy || "learner" } : {}) };
  const member = roster.members.find(item => item.id === speaker);
  return { profile: member ? memberProfile(member) : undefined, aptitude: memberAptitude(member), gender: memberGender(member ?? { id: speaker }), state: member?.state, participants, askTargets,
    teacherOnCall: true, sinceTeacher: sinceTeacher(messages) };
}

/** Asking privately: the one asked answers in the two participants' own conversation. */
export function privateAskExtra(roster: TeammateRoster, teacher: TeacherBotProfile, from: TeammateSpeaker, to: TeammateSpeaker, name: (id: string) => string): TeammateRequestExtra {
  const member = roster.members.find(item => item.id === to), participants = [from, to].map(id => ({ id, name: name(id) }));
  return to === "teacher"
    ? { profile: teacher, participants, askedPrivatelyBy: from }
    : { profile: member ? memberProfile(member) : undefined, aptitude: memberAptitude(member), gender: memberGender(member ?? { id: to }), state: member?.state, participants, askedPrivatelyBy: from };
}

/** Why a turn cannot open: a reply is already pending, the message is empty or too long, or the message it answers is gone. */
export class TurnError extends Error {
  readonly code: "pending" | "tooLong" | "changed";
  constructor(code: TurnError["code"]) { super(`teammate_turn_${code}`); this.code = code; }
}
export type TurnInput = {
  actorId: string; speaker: TeammateSpeaker; question: string;
  /** The problem and the lesson stored with the session win over the ones passed (the page's copy may be stale). */
  problem: string; lesson: readonly LessonMessage[]; quote?: TeammateQuote;
  /** Answer an existing learner message instead of adding one (later speakers of a round, a peer round). */
  reuseUserMessageId?: string;
  authored?: boolean; extra?: TeammateRequestExtra;
  /** A new learner message: its id chosen ahead (its pictures are stored under it first) and how many pictures it has.
   * from: in a private conversation, the participant asking (the message is theirs, not the learner's). */
  learner?: { messageId?: string; images?: number; from?: TeammateSpeaker };
  newId: () => string; now: string;
};
/** Opens a turn: adds the learner's message (unless it answers an existing one) and the pending reply with its frozen request. */
export function beginTurn(current: TeammateClassroom | null, session: { problem?: unknown; messages?: unknown }, input: TurnInput): TeammateClassroom {
  const state = current || emptyClassroom(), learner = input.learner || {}, question = input.question.trim();
  if (state.pending) throw new TurnError("pending");
  if (!question || input.question.length > TEAMMATE_LIMITS.question) throw new TurnError("tooLong");
  const sourceLesson = Array.isArray(session.messages) ? session.messages as LessonMessage[] : input.lesson;
  const request = teammateInput(String(session.problem || input.problem), sourceLesson, state, question, input.quote, input.speaker, input.extra);
  const reuse = input.reuseUserMessageId;
  const userMessageId = reuse || learner.messageId || input.newId();
  if (reuse && !state.messages.some(m => m.id === reuse && m.role === "user")) throw new TurnError("changed");
  const replyMessageId = input.newId(), at = input.now;
  return { ...state, revision: state.revision + 1, calls: state.calls + 1,
    messages: reuse ? state.messages : [...state.messages, { id: userMessageId, role: "user", text: question, at, ...(input.authored === false ? { authored: false } : {}), ...(input.quote ? { quote: input.quote } : {}), ...(learner.images ? { images: learner.images } : {}), ...(learner.from ? { from: learner.from } : {}) }],
    pending: { actorId: input.actorId, speaker: input.speaker, userMessageId, replyMessageId, generationKey: `teammate:${state.epoch}:${replyMessageId}`, input: request, at } };
}
