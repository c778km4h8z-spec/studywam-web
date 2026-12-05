import type { TeammateId } from "./teammateIds.ts";
import type { MateStateUpdate } from "./mateState.ts";
import { addressedByName, mentionedTeammates } from "./teammateMentions.ts";
import { teammateNames } from "./copy/teammateNames.ts";
import { teacherMayJoin } from "./teacherCall.ts";

/** Who speaks in a round, how it grows and when it ends, as plain data: the browser runs it today and the server will
 * run the same steps (docs/MULTIPLAYER_PLAN.md), so the state is serialisable and every step is a pure function. */

export type RoundSpeaker = TeammateId | "teacher";
/** "message": the learner wrote; "peers": the teammates discuss among themselves; "resume": a reply cut off earlier. */
export type RoundMode = "message" | "peers" | "resume";
type Message = { id?: string; role: string; speaker?: string; sentTo?: string };

export type RoundState = {
  mode: RoundMode;
  /** Everyone who can answer in this chat, in speaking order (the teacher last when it is a member). */
  ids: RoundSpeaker[];
  selected: RoundSpeaker[];
  index: number;
  /** Addressed by name (or asked in): must answer, may not stay silent. */
  named: RoundSpeaker[];
  /** @-named in the learner's previous message while this one names nobody: they go first and may stay silent. Absent in older stored rounds. */
  followUp?: RoundSpeaker[];
  spoke: number;
  passed: RoundSpeaker[];
  /** A speaker who asked someone privately speaks again with the answer: turn index -> whose answer and what it said. */
  answers: Record<number, { id: RoundSpeaker; text: string }>;
  /** Going to ask someone: once per round. */
  asked: boolean;
  askedTeacherPrivately: boolean;
  /** The teammate who asked the teacher in (granted once per round). */
  askedBy?: RoundSpeaker;
  online: boolean;
  webUses: number;
};
export type RoundEvent = { kind: "askedTeacher"; who: RoundSpeaker };

/** However many speak, a round uses at most this many searches and page reads in total. */
export const ROUND_WEB_USES = 3;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Who the text `@`-addresses (or calls by name with a comma, see `addressedByName`) among those here; the teacher answers an @teacher in any chat. */
export function namedSpeakers(text: string, ids: readonly RoundSpeaker[], names: Partial<Record<TeammateId, string>>, teacherName?: string): RoundSpeaker[] {
  const mates = ids.filter((id): id is TeammateId => id !== "teacher");
  const mentioned = mentionedTeammates(text, names);
  if (mentioned.all) return [];
  const teacherWords = [teacherName, teammateNames.zh.teacher, teammateNames.en.teacher].filter((word): word is string => Boolean(word?.trim())).map(escapeRegExp);
  const teacherHit = new RegExp(`(^|[^a-z0-9_./])@(${teacherWords.join("|")})`, "i").test(text);
  const called = (word?: string) => !!word && addressedByName(text, word);
  const teacherCalled = teacherHit || [teacherName, teammateNames.zh.teacher, teammateNames.en.teacher].some(called);
  return [...mates.filter(id => mentioned.ids.includes(id) || called(names[id])), ...(teacherCalled ? ["teacher" as const] : [])];
}
/** Who answers, in order: everyone `@`-addressed, else the chosen target, else everyone. */
export function planSpeakers(text: string, target: RoundSpeaker | "all", ids: readonly RoundSpeaker[], names: Partial<Record<TeammateId, string>>, teacherName?: string): RoundSpeaker[] {
  if (mentionedTeammates(text, names).all) return [...ids];
  const named = namedSpeakers(text, ids, names, teacherName);
  if (named.length) return named;
  return target === "all" ? [...ids] : ids.includes(target) ? [target] : [];
}

/** Who the learner's previous message @-named, for this message that names nobody: they speak first (see `withFollowUp`).
 * Empty when the previous message @-named everyone or nobody. The teacher counts even when it is not a member. */
export function followUpSpeakers(previousText: string | undefined, ids: readonly RoundSpeaker[], names: Partial<Record<TeammateId, string>>, teacherName?: string): RoundSpeaker[] {
  if (!previousText) return [];
  return namedSpeakers(previousText, ids.includes("teacher") ? ids : [...ids, "teacher"], names, teacherName);
}
/** Puts the follow-up speakers first; the rest keep their order. Only for a message that @-names nobody. */
export function withFollowUp(selected: readonly RoundSpeaker[], followUp: readonly RoundSpeaker[]): RoundSpeaker[] {
  return [...followUp, ...selected.filter(id => !followUp.includes(id))];
}

/** The learner asked for this person by name (or for the teacher), so going to ask them is not the speaker's own idea. */
export function learnerNamed(text: string, id: RoundSpeaker, nameOf: (id: string) => string): boolean {
  const words = id === "teacher" ? [nameOf("teacher"), teammateNames.zh.teacher, teammateNames.en.teacher] : [nameOf(id)];
  return words.some(word => Boolean(word?.trim()) && text.toLowerCase().includes(word!.toLowerCase()));
}

export function startRound(setup: { mode: RoundMode; ids: readonly RoundSpeaker[]; selected: readonly RoundSpeaker[]; named?: readonly RoundSpeaker[]; followUp?: readonly RoundSpeaker[]; online: boolean }): RoundState {
  return { mode: setup.mode, ids: [...setup.ids], selected: [...setup.selected], index: 0, named: setup.mode === "message" ? [...setup.named || []] : [],
    followUp: setup.mode === "message" ? [...setup.followUp || []] : [],
    spoke: 0, passed: [], answers: {}, asked: false, askedTeacherPrivately: false, online: setup.online, webUses: 0 };
}
const group = (state: RoundState) => state.ids.length > 1;
/** How many turns the round has now; a resumed round has its one cut-off reply even before it is known whose it is. */
export const roundLength = (state: RoundState) => state.mode === "resume" ? Math.max(1, state.selected.length) : state.selected.length;
export const roundDone = (state: RoundState) => state.index >= roundLength(state);
/** A resumed reply is turn 0: it is observed, not begun again. */
export const resumedTurn = (state: RoundState) => state.mode === "resume" && state.index === 0;

/** In a group round nobody is obliged to speak (D3): whoever was addressed by name, a teacher asked in, and the last
 * speaker of a round where nobody has spoken yet must answer. */
export function mayPassAt(state: RoundState, index = state.index): boolean {
  const speaker = state.selected[index];
  if (state.mode === "resume" || state.selected.length < 2 || state.named.includes(speaker)) return false;
  // Asked again by the earlier @: may stay silent (even in a chat of one, and as the teacher called in), unless nobody else has spoken by the last turn.
  if (state.followUp?.includes(speaker)) return !(index === state.selected.length - 1 && state.spoke === 0);
  if (!group(state)) return false;
  if (speaker === "teacher" && (state.askedBy || !state.ids.includes("teacher"))) return false;
  return !(index === state.selected.length - 1 && state.spoke === 0);
}
/** What the current turn's request carries besides the speaker's persona. */
export function turnFlags(state: RoundState): { askedBy?: RoundSpeaker; answerFrom?: { id: RoundSpeaker; text: string }; mayPass?: true; peerTurn?: true; followUp?: true } {
  const answer = state.answers[state.index];
  return { ...(state.askedBy ? { askedBy: state.askedBy } : {}), ...(answer ? { answerFrom: answer } : {}),
    ...(state.mode === "peers" ? { peerTurn: true as const } : {}), ...(mayPassAt(state) ? { mayPass: true as const } : {}),
    ...(state.followUp?.includes(state.selected[state.index]) ? { followUp: true as const } : {}) };
}
/** The learner asked the teacher into a chat it is not a member of: it "joins" (a teammate's request has its own event). */
export const teacherJoinsUninvited = (state: RoundState) => state.selected[state.index] === "teacher" && !state.ids.includes("teacher") && !state.askedBy;
export const mayGoOnline = (state: RoundState) => state.online && state.webUses < ROUND_WEB_USES;
export const searched = (state: RoundState): RoundState => ({ ...state, webUses: state.webUses + 1 });
/** A resumed round learns whose reply it resumed only when it observes it. */
export const resumedAs = (state: RoundState, speaker: RoundSpeaker): RoundState => state.selected.length ? state : { ...state, selected: [speaker] };

/** In a private chat, going to ask someone is decided before the reply is stored, so the reply carries it (sentTo).
 * `requested`: the learner named that person; `known`: a teammate on the roster (or the teacher). */
export function privateRecipient(state: RoundState, input: { speaker: RoundSpeaker; update: MateStateUpdate | null; before: readonly Message[];
  resumedRelay: boolean; requested: (to: RoundSpeaker) => boolean; known: (to: RoundSpeaker) => boolean }): RoundSpeaker | undefined {
  const ask = input.update?.ask;
  if (input.resumedRelay || state.asked || group(state) || !ask || ask.to === input.speaker) return undefined;
  const to = ask.to as RoundSpeaker;
  const teacherOk = to !== "teacher" || input.requested(to) || (!state.askedBy && teacherMayJoin(input.before, state.selected));
  return teacherOk && (to === "teacher" || input.known(to)) ? to : undefined;
}
/** The reply's state block was applied: a teammate may have asked the teacher in. */
export function recordState(state: RoundState, speaker: RoundSpeaker, update: MateStateUpdate | null): RoundState {
  return update?.askTeacher && speaker !== "teacher" && !state.askedBy ? { ...state, askedBy: speaker } : state;
}
export const recordPass = (state: RoundState, speaker: RoundSpeaker): RoundState => ({ ...state, passed: [...state.passed, speaker] });

/** After the turn's reply is stored. Going to ask someone (DeepSeek-Bot's message_bot): in a group it is a public @, so
 * the one asked speaks next here; in a private chat it goes into the two participants' own conversation and the
 * speaker comes back with the answer (the caller runs `privateAsk`, then `privateAnswered`). One per round; the teacher
 * only within the ask-the-teacher limits unless the learner named it. */
export function afterReply(state: RoundState, input: { speaker: RoundSpeaker; update: MateStateUpdate | null; messages: readonly Message[];
  resumedRelay: boolean; requested: (to: RoundSpeaker) => boolean }): { state: RoundState; events: RoundEvent[]; privateAsk?: { from: RoundSpeaker; to: RoundSpeaker; text: string } } {
  let next: RoundState = { ...state, spoke: state.passed.includes(state.selected[state.index]) ? state.spoke : state.spoke + 1 };
  const events: RoundEvent[] = [];
  const ask = input.update?.ask, speaker = input.speaker;
  if (next.mode !== "resume" && !next.asked && ask && ask.to !== speaker) {
    const to = ask.to as RoundSpeaker;
    const teacherOk = to !== "teacher" || input.requested(to) || (!next.askedBy && teacherMayJoin(input.messages.slice(0, -1), next.selected));
    if (group(next) && teacherOk && (to === "teacher" || next.ids.includes(to)) && !next.selected.slice(next.index + 1).includes(to)) {
      const selected = [...next.selected]; selected.splice(next.index + 1, 0, to);
      next = { ...next, asked: true, selected, named: [...next.named, to] };
      if (to === "teacher") { next = { ...next, askedBy: speaker }; if (!next.ids.includes("teacher")) events.push({ kind: "askedTeacher", who: speaker }); }
    }
  }
  const last = input.messages.at(-1);
  const to = last?.speaker === speaker ? last.sentTo as RoundSpeaker | undefined : undefined;
  if (!input.resumedRelay && !next.asked && !group(next) && to && ask) {
    next = { ...next, asked: true, askedTeacherPrivately: next.askedTeacherPrivately || to === "teacher" };
    return { state: next, events, privateAsk: { from: speaker, to, text: ask.text } };
  }
  return { state: next, events };
}
/** The one asked privately answered: the speaker who asked speaks again right after, passing it on. */
export function privateAnswered(state: RoundState, from: RoundSpeaker, to: RoundSpeaker, answer: string | null): RoundState {
  if (!answer) return state;
  const selected = [...state.selected]; selected.splice(state.index + 1, 0, from);
  return { ...state, selected, answers: { ...state.answers, [state.index + 1]: { id: to, text: answer } }, named: [...state.named, from] };
}
/** Ends the turn: a teammate's request for the teacher brings it in at the end of the round (a teacher already
 * consulted privately this round is not also called in publicly for the same question). */
export function endTurn(state: RoundState, messages: readonly Message[]): { state: RoundState; events: RoundEvent[] } {
  if (state.mode !== "resume" && state.askedBy && !state.askedTeacherPrivately && !state.selected.includes("teacher") && teacherMayJoin(messages.slice(0, -1), state.selected)) {
    return { state: { ...state, selected: [...state.selected, "teacher"], index: state.index + 1 }, events: [{ kind: "askedTeacher", who: state.askedBy }] };
  }
  return { state: { ...state, index: state.index + 1 }, events: [] };
}
