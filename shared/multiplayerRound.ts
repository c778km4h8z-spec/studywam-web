import { teammateInput, TEAMMATE_LIMITS, type TeammateClassroom, type TeammateMessage, type TeammateRequestExtra, type TeammateSpeaker } from "./teammates.ts";
import { addressedByName, mentionedTeammates } from "./teammateMentions.ts";
import { memberProfile } from "./teammateRoster.ts";
import { sinceTeacher } from "./teacherCall.ts";
import { afterReply, endTurn, followUpSpeakers, withFollowUp, learnerNamed, mayPassAt, namedSpeakers, recordPass, recordState, roundDone, startRound, turnFlags, type RoundSpeaker, type RoundState } from "./teammateRound.ts";
import { readReply, type ReplyResponse } from "./teammateRoundSteps.ts";
import type { TeacherBotProfile } from "./botProfiles.ts";
import type { RoomTeammate } from "./multiplayer.ts";
import type { RoomMessage } from "./multiplayerProtocol.ts";
import type { TeammateId } from "./teammateIds.ts";

/** AI turns in a multiplayer room (docs/MULTIPLAYER_PLAN.md, batch 4), as pure steps over the room's state. The same
 * round rules as a teammates chat (shared/teammateRound.ts): who answers, who may stay silent, a public @, the teacher
 * asked in. What is different: each AI belongs to one of the learners and answers on that learner's account (their
 * plan, their credits), only the host's teacher is in the room, there are no private asks, and each AI carries its
 * owner's learning memories in (rooms are among friends: user decision 2026-10-19). Only the host's teacher has memory
 * tools, so it can remember what it learns about the host there (docs/TEACHER_HISTORY_PLAN.md H1); teammates have none. */

/** AI turns after one learner message: at most this many teammates by default (more only by @-naming them). */
export const ROOM_ROUND_DEFAULT_SPEAKERS = 3;

export type RoomMemberCast = { userId: string; nickname: string; role: "host" | "member"; teammates: readonly RoomTeammate[] };
/** Everyone in the room as the AI turns need them: the members (in joining order, the host first), their teammates,
 * and the host's teacher. Kept by the room's object, refreshed whenever a member opens the room. */
export type RoomCast = { title: string; hostId: string; teacher: TeacherBotProfile; members: readonly RoomMemberCast[] };
type RoomAi = { id: RoundSpeaker; name: string; ownerId: string; ownerName: string; teammate?: RoomTeammate };

/** Every teammate in the room, in members' order; a teammate id already taken by an earlier member is left out. */
export function roomAis(cast: RoomCast): RoomAi[] {
  const seen = new Set<string>(), ais: RoomAi[] = [];
  for (const member of cast.members) for (const teammate of member.teammates) {
    if (seen.has(teammate.id)) continue;
    seen.add(teammate.id);
    ais.push({ id: teammate.id, name: teammate.name, ownerId: member.userId, ownerName: member.nickname, teammate });
  }
  return ais;
}
const host = (cast: RoomCast) => cast.members.find(member => member.userId === cast.hostId);
/** Whose account an AI answers on: its owner's; the teacher's is the host's. */
export function aiOwner(cast: RoomCast, speaker: string): { userId: string; nickname: string } | undefined {
  if (speaker === "teacher") { const owner = host(cast); return owner ? { userId: owner.userId, nickname: owner.nickname } : undefined; }
  const ai = roomAis(cast).find(item => item.id === speaker);
  return ai ? { userId: ai.ownerId, nickname: ai.ownerName } : undefined;
}
const names = (cast: RoomCast) => Object.fromEntries(roomAis(cast).map(ai => [ai.id, ai.name])) as Partial<Record<TeammateId, string>>;
const nameOf = (cast: RoomCast) => (id: string) => id === "teacher" ? cast.teacher.name : roomAis(cast).find(ai => ai.id === id)?.name || id;

const NAME_GOES_ON = /^(?:[a-z0-9_\-/\\]|\.[a-z0-9_-])/i;
const ADDRESS_BEFORE = /[a-z0-9_./]/i;
/** Which people in the room the text @-names (their nicknames), in the order first named. The same rule as
 * mentionedTeammates: the longest fitting name wins ("@Ann" is not "@An"), and an "@" inside a word is no address. */
export function mentionedMembers(text: string, members: readonly { userId: string; nickname: string }[]): string[] {
  const found: string[] = [];
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at > 0 && ADDRESS_BEFORE.test(text[at - 1])) continue;
    const rest = text.slice(at + 1);
    const hit = members.filter(member => member.nickname.trim() && rest.slice(0, member.nickname.length).toLowerCase() === member.nickname.toLowerCase()
      && !NAME_GOES_ON.test(rest.slice(member.nickname.length))).sort((a, b) => b.nickname.length - a.nickname.length)[0];
    if (hit && !found.includes(hit.userId)) found.push(hit.userId);
  }
  for (const member of members) if (!found.includes(member.userId) && addressedByName(text, member.nickname)) found.push(member.userId);
  return found;
}

/** Who is kept out of the default turns: `quiet` AIs (members chose that they only speak when @-named; "teacher" is the host's
 * teacher, whom teammates then cannot call in either) and AIs whose owner is not `online` (undefined: everyone is). */
export type RoomRoundScope = { quiet?: ReadonlySet<string>; online?: ReadonlySet<string> };
/** Keep a learner's addressed exchange through their unaddressed questions. Other learners and AI replies cannot
 * redirect it; the learner's next explicit address either replaces the targets or ends the exchange. */
function earlierRoomTargets(cast: RoomCast, userId: string, history: readonly RoomMessage[], ids: readonly RoundSpeaker[], aiNames: Partial<Record<TeammateId, string>>): RoundSpeaker[] {
  for (let index = history.length - 1; index >= 0; index--) {
    const item = history[index];
    if (item.kind !== "human" || item.userId !== userId) continue;
    const named = followUpSpeakers(item.text, ids, aiNames, cast.teacher.name);
    if (named.length) return named.filter(id => !!aiOwner(cast, id));
    if (mentionedTeammates(item.text, aiNames).all || mentionedMembers(item.text, cast.members).length) return [];
  }
  return [];
}
/** Who answers a learner's message: whoever it @-names (the teacher too; if only people are named, nobody; a quiet or offline owner's AI
 * still answers when named); otherwise the sender's own teammates first, then the others in turn after the last AI that spoke,
 * up to a few, each free to stay silent. Quiet teammates and those of members who are offline are not in the default turns. */
export function planRoomRound(cast: RoomCast, message: { userId: string; text: string; seq?: number }, history: readonly RoomMessage[], scope: RoomRoundScope = {}): RoundState | null {
  // Without seq, callers supply only messages preceding the trigger.
  history = message.seq === undefined ? history : history.filter(item => item.seq < message.seq!);
  const ais = roomAis(cast), ids = ais.map(ai => ai.id), aiNames = names(cast);
  const named = namedSpeakers(message.text, ids, aiNames, cast.teacher.name);
  const all = mentionedTeammates(message.text, aiNames).all;
  const humanNamed = mentionedMembers(message.text, cast.members);
  const followUp = !named.length && !all && !humanNamed.length
    ? earlierRoomTargets(cast, message.userId, history, ids, aiNames) : [];
  let selected: RoundSpeaker[];
  if (named.length) selected = named;
  // Only other people were @-named (and no @all): the message is for them, no AI answers.
  else if (!mentionedTeammates(message.text, names(cast)).all && mentionedMembers(message.text, cast.members.filter(member => member.userId !== message.userId)).length) return null;
  else {
    const present = ais.filter(ai => !scope.quiet?.has(ai.id) && (!scope.online || scope.online.has(ai.ownerId) || ai.ownerId === message.userId));
    const own = present.filter(ai => ai.ownerId === message.userId).map(ai => ai.id), others = present.filter(ai => ai.ownerId !== message.userId).map(ai => ai.id);
    const lastAi = [...history].reverse().find(item => item.kind === "ai" && others.includes(item.speaker as RoundSpeaker));
    const at = lastAi && lastAi.kind === "ai" ? others.indexOf(lastAi.speaker as RoundSpeaker) : -1;
    selected = withFollowUp([...own, ...others.slice(at + 1), ...others.slice(0, at + 1)], followUp).slice(0, ROOM_ROUND_DEFAULT_SPEAKERS);
  }
  if (!selected.length) return null;
  return startRound({ mode: "message", ids, selected, named, followUp, online: false });
}

/** What stands for a message's pictures in the request's text (data for the AI, never shown to anyone). */
export const pictureMark = (count: number) => `[picture ×${count}]`;
/** Pictures of the message being answered: `sent` go along as image blocks, `unseen` could not be read or sent. */
export type RoomPictures = { sent?: number; unseen?: number };
/** The question of a turn: the learner's text, or a mark for the pictures when they sent no text; with pictures this AI
 * cannot see, a line saying so. Within the question's size limit. */
function askedWithPictures(text: string, { sent = 0, unseen = 0 }: RoomPictures): string {
  const note = unseen ? `\n\n[This message came with ${unseen} picture${unseen === 1 ? "" : "s"} that you cannot see.]` : "";
  const base = text.trim() || (sent + unseen ? pictureMark(sent + unseen) : "");
  return base.slice(0, TEAMMATE_LIMITS.question - note.length) + note;
}

/** The room's messages as a conversation for the request: learners are p1, p2... (in members' order), AIs keep their ids. */
function discussion(cast: RoomCast, messages: readonly RoomMessage[]) {
  const learners = cast.members.map((member, index) => ({ id: `p${index + 1}`, name: member.nickname, userId: member.userId }));
  const key = (userId: string) => learners.find(learner => learner.userId === userId)?.id;
  const room: TeammateClassroom = { version: 1, epoch: "room", revision: 0, calls: 0, messages: messages.map((message): TeammateMessage =>
    message.kind === "ai" ? { id: message.id, role: "assistant", speaker: message.speaker as TeammateSpeaker, text: message.text, at: message.at }
      // A person's message keeps who wrote it (their learner id), as a private chat's asking side does.
      : { id: message.id, role: "user", text: [message.text, message.images?.length ? pictureMark(message.images.length) : ""].filter(Boolean).join(" "), at: message.at, ...(key(message.userId) ? { from: key(message.userId) as TeammateSpeaker } : {}) }) };
  return { room, learners: learners.map(({ id, name }) => ({ id, name })) };
}

/** The frozen request of the round's current turn. `messages` is the room up to now; `question` the learner message the
 * round answers. */
export function roomTurnInput(cast: RoomCast, round: RoundState, messages: readonly RoomMessage[], text: string, pictures: RoomPictures = {}): string {
  const question = askedWithPictures(text, pictures);
  const speaker = round.selected[round.index];
  const owner = aiOwner(cast, speaker);
  if (!owner) throw new Error("room_speaker_gone");
  // Move the window in batches so its prefix stays stable between boundaries; then drop whole messages to fit.
  let start = Math.max(0, Math.floor((messages.length - 40) / 20) * 20);
  const size = (message: RoomMessage) => message.text.length + (message.kind === "human" && message.images?.length ? 16 : 0);
  let characters = messages.slice(start).reduce((total, message) => total + size(message), 0);
  while (characters > 16_000 && start < messages.length) characters -= size(messages[start++]);
  const { room, learners } = discussion(cast, messages.slice(start)), ais = roomAis(cast);
  const mine = ais.filter(ai => ai.ownerId === owner.userId && ai.teammate);
  const others = ais.filter(ai => ai.ownerId !== owner.userId || speaker === "teacher").map(ai => ({ id: ai.id, name: ai.name, owner: ai.ownerName, gender: ai.teammate!.gender }));
  const multiplayer = { topic: cast.title, owner: owner.nickname, learners, earlierMessagesOmitted: start,
    others: speaker === "teacher" ? others : others.filter(ai => !mine.some(own => own.id === ai.id)) };
  const { askedBy, ...flags } = turnFlags(round);
  const askTargets = [...ais.map(ai => ai.id), "teacher"].filter(id => id !== speaker);
  let extra: TeammateRequestExtra;
  if (speaker === "teacher") {
    extra = { profile: cast.teacher, participants: [], askTargets, calledIn: true, askedBy: askedBy || "learner", multiplayer, ...flags, ...(pictures.sent ? { images: pictures.sent } : {}) };
  } else {
    const teammate = mine.find(ai => ai.id === speaker)!.teammate!;
    const { aptitude, gender, ...profile } = teammate;
    // Only this owner's own teammates are participants (a free account keeps one): the rest of the room is `multiplayer`.
    extra = { profile: memberProfile({ ...profile, aptitude, gender }), aptitude, gender,
      participants: mine.map(ai => ({ id: ai.id, name: ai.name, aptitude: ai.teammate!.aptitude, gender: ai.teammate!.gender })),
      askTargets, teacherOnCall: true, sinceTeacher: sinceTeacher(room.messages), multiplayer, ...flags, ...(pictures.sent ? { images: pictures.sent } : {}) };
  }
  return teammateInput("", [], room, question, undefined, speaker, extra);
}
/** The reply task's body: as the browser's teammate turn. Teammates get no memory tools in a shared room; the host's
 * teacher keeps them (it answers on the host's account and may only record things about the host). `images`: image blocks
 * ({ type: "image", source: { type: "base64", media_type, data } }) of the message being answered. */
export function roomTaskBody(speaker: string, input: string, jobId: string, images: readonly unknown[] = []): Record<string, unknown> {
  // With pictures: the text block, then the image blocks of the message being answered (the server counts the latest user message's).
  const content = images.length ? [{ type: "text", text: input }, ...images] : input;
  return { subject: "general", mode: "chat", messages: [{ role: "user", content }], modelKey: "default", thinking: false,
    ...(speaker === "teacher" ? {} : { memoryTools: false }), teammate: { version: 1, id: speaker }, durable: true, recoveryProtocol: 1, jobId };
}

export type RoomTurnResult =
  | { kind: "spoke"; text: string; state: string | null }
  | { kind: "passed"; state: string | null }
  /** The owner's account refused (credits, plan) or the reply failed: the round goes on without this AI. */
  | { kind: "skipped"; reason: "ai_quota" | "ai_failed" };
const QUOTA = new Set(["token_usage_exhausted", "quota_exhausted", "usage_limit_reached", "feature_locked", "entitlement_missing", "payment_required"]);

/** The finished task of the current turn, and the round after it. */
export function finishRoomTurn(cast: RoomCast, round: RoundState, messagesAfter: readonly RoomMessage[], question: string, input: string,
  response: ReplyResponse, teacherQuiet = false): { result: RoomTurnResult; round: RoundState } {
  const speaker = round.selected[round.index], read = readReply(response, input), name = nameOf(cast);
  // The host keeps the teacher for @-names: a teammate asking the teacher in (a request or a public @) does nothing then.
  if (teacherQuiet && read.ok && read.update && (read.update.askTeacher || read.update.ask?.to === "teacher")) {
    const { askTeacher, ask, ...rest } = read.update;
    read.update = { ...rest, ...(ask && ask.to !== "teacher" ? { ask } : {}) } as typeof read.update;
  }
  const requested = (to: RoundSpeaker) => learnerNamed(question, to, name);
  let next = round, result: RoomTurnResult;
  if (!read.ok) result = { kind: "skipped", reason: QUOTA.has(read.reason) || response.statusCode === 402 ? "ai_quota" : "ai_failed" };
  else if (!read.answer) {
    if (read.update?.pass && mayPassAt(round)) { next = recordPass(next, speaker); result = { kind: "passed", state: read.stateJson }; }
    else result = { kind: "skipped", reason: "ai_failed" };
  } else result = { kind: "spoke", text: read.answer, state: read.stateJson };
  if (read.ok) next = recordState(next, speaker, read.update);
  // A skipped AI said nothing: the round counts it as silent, so the last speaker still has to answer if nobody did.
  if (result.kind === "skipped") next = recordPass(next, speaker);
  const after = discussion(cast, messagesAfter).room.messages;
  const replied = afterReply(next, { speaker, update: read.ok ? read.update : null, messages: after, resumedRelay: false, requested });
  const ended = endTurn(replied.state, after);
  return { result, round: ended.state };
}
export { roundDone };
