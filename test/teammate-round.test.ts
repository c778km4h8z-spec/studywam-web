import test from "node:test";
import assert from "node:assert/strict";
import {
  afterReply, endTurn, followUpSpeakers, withFollowUp, mayGoOnline, mayPassAt, namedSpeakers, planSpeakers, privateAnswered, privateRecipient, recordPass, recordState,
  resumedAs, resumedTurn, roundDone, roundLength, searched, startRound, teacherJoinsUninvited, turnFlags, ROUND_WEB_USES, type RoundSpeaker, type RoundState,
} from "../shared/teammateRound.ts";
import type { MateStateUpdate } from "../shared/mateState.ts";

const a = "mate-a" as const, b = "mate-b" as const, c = "mate-c" as const;
const names = { [a]: "Annie", [b]: "Ben", [c]: "Cleo" };
const update = (extra: Partial<MateStateUpdate> = {}): MateStateUpdate => ({ remember: [], ...extra });
const reply = (speaker: string, sentTo?: string) => ({ id: `r-${speaker}`, role: "assistant", speaker, ...(sentTo ? { sentTo } : {}) });
const no = () => false;
/** Runs one turn the way TeammateChat does, without a private ask. */
function turn(state: RoundState, speaker: RoundSpeaker, stateUpdate: MateStateUpdate | null, messages: { role: string; speaker?: string }[], passed = false) {
  if (passed) state = recordPass(state, speaker);
  state = recordState(state, speaker, stateUpdate);
  const replied = afterReply(state, { speaker, update: stateUpdate, messages, resumedRelay: false, requested: no });
  const ended = endTurn(replied.state, messages);
  return { state: ended.state, events: [...replied.events, ...ended.events], privateAsk: replied.privateAsk };
}

test("planSpeakers: @-named first, @all and plain text mean everyone, the teacher by name in any chat", () => {
  const ids = [a, b, "teacher"] as const;
  assert.deepEqual(planSpeakers("hello", "all", ids, names, "Ms Li"), [a, b, "teacher"]);
  assert.deepEqual(planSpeakers("@Ben what do you think", "all", ids, names, "Ms Li"), [b]);
  assert.deepEqual(planSpeakers("@all go", "all", ids, names, "Ms Li"), [a, b, "teacher"]);
  assert.deepEqual(planSpeakers("@Ms Li please", "all", [a, b], names, "Ms Li"), ["teacher"], "The teacher answers an @ even where it is not a member");
  assert.deepEqual(namedSpeakers("mail@Ben.com", [a, b], names), [], "An email address is not a mention");
});

test("namedSpeakers: a name followed by a comma after a start, sentence end or interjection is a call, like @", () => {
  const ids = [a, b, "teacher"] as const, named = (text: string, mates: Record<string, string> = names) => namedSpeakers(text, ids, mates, "Ms Li");
  assert.deepEqual(named("Annie，我们来复习"), [a], "start of the message");
  assert.deepEqual(named("  annie, hi"), [a], "case-insensitive");
  assert.deepEqual(named("我也下周考p3。Annie，我和你单独复习吧"), [a]);
  assert.deepEqual(named("好难！ Annie：你来"), [a]);
  assert.deepEqual(named("我不懂……Annie，我和你单独复习吧"), [a]);
  assert.deepEqual(named("好烦~Annie，来"), [a]);
  assert.deepEqual(named("先做这个\nBen, 你呢"), [b], "after a line break");
  assert.deepEqual(named("嗯，Annie，你觉得呢"), [a]);
  assert.deepEqual(named("好的 Annie，那就这样"), [a]);
  assert.deepEqual(named("那 Ben，你说"), [b]);
  assert.deepEqual(named("我觉得 Annie 说得对"), []);
  assert.deepEqual(named("和 Annie 一起复习"), []);
  assert.deepEqual(named("Annie 你怎么看"), []);
  assert.deepEqual(named("我觉得是 Annie，不是 Ben"), [], "mid-sentence subject or object");
  assert.deepEqual(named("Annie，Ben，你们俩来"), [a, b], "a name after a comma is a call too");
  assert.deepEqual(named("Annie，hi", { [a]: "Ann", [b]: "Annie" }), [b], "the longest name; Ann is not Annie");
  assert.deepEqual(named("Ms Li，请看"), ["teacher"]);
  assert.deepEqual(named("好的，老师，请看"), ["teacher"]);
  assert.deepEqual(named("Teacher, please"), ["teacher"]);
  assert.deepEqual(named("Annie，@Ben 你看"), [a, b], "mixed with @");
  assert.deepEqual(named("`Annie，`"), [], "code is no call");
  assert.deepEqual(planSpeakers("Annie，我们开始", "all", ids, names, "Ms Li"), [a]);
  assert.deepEqual(followUpSpeakers("Annie，我也考p3", [a, b], names, "Ms Li"), [a]);
});

test("mayPassAt: named speakers, a lone speaker, resumes and the last silent turn must answer", () => {
  const group = startRound({ mode: "message", ids: [a, b, c], selected: [a, b, c], named: [b], online: false });
  assert.equal(mayPassAt(group, 0), true);
  assert.equal(mayPassAt(group, 1), false, "Named by the learner");
  assert.equal(mayPassAt(group, 2), false, "Last speaker while nobody has spoken");
  assert.equal(mayPassAt({ ...group, spoke: 1 }, 2), true);
  assert.equal(mayPassAt(startRound({ mode: "message", ids: [a, b], selected: [a], online: false }), 0), false, "A single speaker");
  assert.equal(mayPassAt(startRound({ mode: "message", ids: [a], selected: [a], online: false }), 0), false, "A private chat");
  assert.equal(mayPassAt(startRound({ mode: "resume", ids: [a, b], selected: [], online: false }), 0), false);
  const withTeacher = startRound({ mode: "message", ids: [a, b, "teacher"], selected: [a, b, "teacher"], online: false });
  assert.equal(mayPassAt({ ...withTeacher, spoke: 1 }, 2), true, "A teacher member may stay quiet");
  assert.equal(mayPassAt({ ...withTeacher, spoke: 1, askedBy: a }, 2), false, "A teacher asked in must answer");
  assert.deepEqual(turnFlags({ ...group, index: 0 }), { mayPass: true });
  assert.deepEqual(turnFlags(startRound({ mode: "peers", ids: [a, b], selected: [a, b], online: false })), { peerTurn: true, mayPass: true });
});

test("A public ask in a group puts the one asked next and makes it answer, once per round", () => {
  let state = startRound({ mode: "message", ids: [a, b, c], selected: [a, b, c], online: false });
  ({ state } = turn(state, a, update({ ask: { to: c, text: "why?" } }), [reply(a)]));
  assert.deepEqual(state.selected, [a, b, c], "Already speaking later this round: nothing changes");
  assert.equal(state.asked, false);
  ({ state } = turn(state, b, update({ ask: { to: a, text: "and you?" } }), [reply(a), reply(b)]));
  assert.deepEqual(state.selected, [a, b, a, c]);
  assert.equal(state.asked, true);
  assert.equal(mayPassAt(state, 2), false, "Asked by name");
  ({ state } = turn(state, a, update({ ask: { to: b, text: "again?" } }), [reply(a), reply(b), reply(a)]));
  assert.deepEqual(state.selected, [a, b, a, c], "One ask per round");
  assert.equal(state.index, 3);
  assert.equal(roundDone(endTurn(state, []).state), true);
});

test("A teammate asking the teacher in: once, at the end of the round, not while it spoke recently", () => {
  let state = startRound({ mode: "message", ids: [a, b], selected: [a, b], online: false });
  let events;
  ({ state, events } = turn(state, a, update({ askTeacher: true }), [reply(a)]));
  assert.deepEqual(state.selected, [a, b, "teacher"]);
  assert.deepEqual(events, [{ kind: "askedTeacher", who: a }]);
  assert.equal(state.askedBy, a);
  assert.equal(teacherJoinsUninvited({ ...state, index: 2 }), false, "Asked in by a teammate, not uninvited");
  assert.deepEqual(turnFlags({ ...state, index: 2 }), { askedBy: a });
  ({ state } = turn(state, b, update({ askTeacher: true }), [reply(a), reply(b)]));
  assert.deepEqual(state.selected, [a, b, "teacher"], "Granted once");
  const recent = [reply("teacher"), reply(a)];
  ({ state } = turn(startRound({ mode: "message", ids: [a, b], selected: [a, b], online: false }), a, update({ askTeacher: true }), recent));
  assert.deepEqual(state.selected, [a, b], "The teacher spoke within the cooldown");
  const named = startRound({ mode: "message", ids: [a, b], selected: ["teacher"], named: ["teacher"], online: false });
  assert.equal(teacherJoinsUninvited(named), true, "The learner's own @teacher joins the chat");
});

test("A public ask for the teacher is the teammate's request: it comes next and the round does not add it again", () => {
  let state = startRound({ mode: "message", ids: [a, b], selected: [a, b], online: false });
  let events;
  ({ state, events } = turn(state, a, update({ ask: { to: "teacher", text: "is this right?" } }), [reply(a)]));
  assert.deepEqual(state.selected, [a, "teacher", b]);
  assert.equal(state.askedBy, a);
  assert.deepEqual(events, [{ kind: "askedTeacher", who: a }]);
  const blocked = afterReply(startRound({ mode: "message", ids: [a, b], selected: [a, b], online: false }),
    { speaker: a, update: update({ ask: { to: "teacher", text: "?" } }), messages: [reply("teacher"), reply(a)], resumedRelay: false, requested: no });
  assert.deepEqual(blocked.state.selected, [a, b], "Cooldown");
  const requested = afterReply(startRound({ mode: "message", ids: [a, b], selected: [a, b], online: false }),
    { speaker: a, update: update({ ask: { to: "teacher", text: "?" } }), messages: [reply("teacher"), reply(a)], resumedRelay: false, requested: to => to === "teacher" });
  assert.deepEqual(requested.state.selected, [a, "teacher", b], "The learner named the teacher: no cooldown");
});

test("A private ask: decided before the reply is stored, then the speaker passes the answer on", () => {
  let state = startRound({ mode: "message", ids: [a], selected: [a], online: false });
  const ask = update({ ask: { to: b, text: "how did you get 3?" } });
  const known = (to: RoundSpeaker) => to === b;
  assert.equal(privateRecipient(state, { speaker: a, update: ask, before: [], resumedRelay: false, requested: no, known }), b);
  assert.equal(privateRecipient(state, { speaker: a, update: ask, before: [], resumedRelay: false, requested: no, known: no }), undefined, "Not on the roster");
  assert.equal(privateRecipient(state, { speaker: a, update: ask, before: [], resumedRelay: true, requested: no, known }), undefined, "A resumed relay");
  const teacherAsk = update({ ask: { to: "teacher", text: "?" } });
  assert.equal(privateRecipient(state, { speaker: a, update: teacherAsk, before: [reply("teacher")], resumedRelay: false, requested: no, known }), undefined, "Cooldown");
  assert.equal(privateRecipient(state, { speaker: a, update: teacherAsk, before: [reply("teacher")], resumedRelay: false, requested: () => true, known }), "teacher");
  const replied = afterReply(state, { speaker: a, update: ask, messages: [reply(a, b)], resumedRelay: false, requested: no });
  assert.deepEqual(replied.privateAsk, { from: a, to: b, text: "how did you get 3?" });
  state = privateAnswered(replied.state, a, b, "I added both sides");
  assert.deepEqual(state.selected, [a, a]);
  const next = endTurn(state, [reply(a, b)]).state;
  assert.deepEqual(turnFlags(next), { answerFrom: { id: b, text: "I added both sides" } });
  assert.deepEqual(privateAnswered(replied.state, a, b, null).selected, [a], "No answer: nobody relays");
  const teacher = afterReply(startRound({ mode: "message", ids: [a], selected: [a], online: false }),
    { speaker: a, update: update({ askTeacher: true, ask: { to: "teacher", text: "?" } }), messages: [reply(a, "teacher")], resumedRelay: false, requested: no });
  const withAsk = recordState(teacher.state, a, update({ askTeacher: true }));
  assert.deepEqual(endTurn(withAsk, [reply(a, "teacher")]).state.selected, [a], "Consulted privately: not also called in publicly");
});

test("Resume: one turn until its speaker is known, no asks grow it, a private answer adds the relay", () => {
  let state = startRound({ mode: "resume", ids: [a, b], selected: [], named: [a], online: false });
  assert.deepEqual(state.named, [], "A resume names nobody");
  assert.equal(roundLength(state), 1);
  assert.equal(resumedTurn(state), true);
  state = resumedAs(state, b);
  assert.deepEqual(state.selected, [b]);
  const replied = afterReply(state, { speaker: b, update: update({ ask: { to: a, text: "?" } }), messages: [reply(b)], resumedRelay: false, requested: no });
  assert.deepEqual(replied.state.selected, [b], "No public ask on a resume");
  assert.equal(roundDone(endTurn(recordState(replied.state, b, update({ askTeacher: true })), [reply(b)]).state), true, "No teacher call on a resume");
  const solo = resumedAs(startRound({ mode: "resume", ids: [a], selected: [], online: false }), a);
  const privateAsk = afterReply(solo, { speaker: a, update: update({ ask: { to: b, text: "?" } }), messages: [reply(a, b)], resumedRelay: false, requested: no });
  const relayed = endTurn(privateAnswered(privateAsk.state, a, b, "yes"), []).state;
  assert.equal(resumedTurn(relayed), false, "The relay is a normal next turn (audit E3)");
  assert.equal(roundDone(relayed), false);
});

test("Passing, speaking count and the round's web budget", () => {
  let state = startRound({ mode: "message", ids: [a, b, c], selected: [a, b, c], online: true });
  ({ state } = turn(state, a, update({ pass: true }), [], true));
  assert.equal(state.spoke, 0);
  assert.deepEqual(state.passed, [a]);
  assert.equal(mayPassAt(state, 1), true);
  assert.equal(mayPassAt({ ...state, spoke: 1 }, 2), true);
  ({ state } = turn(state, b, update({ pass: true }), [], true));
  assert.equal(mayPassAt(state, 2), false, "Somebody has to answer");
  for (let used = 0; used < ROUND_WEB_USES; used++) { assert.equal(mayGoOnline(state), true); state = searched(state); }
  assert.equal(mayGoOnline(state), false);
  assert.equal(mayGoOnline(startRound({ mode: "message", ids: [a], selected: [a], online: false })), false);
});

test("The round state survives a JSON round trip (the server stores it between turns)", () => {
  let state = startRound({ mode: "message", ids: [a, b], selected: [a, b], named: [a], online: true });
  ({ state } = turn(recordPass(state, a), a, update({ askTeacher: true }), [reply(a)]));
  state = privateAnswered(state, b, "teacher", "x");
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state);
});

test("followUpSpeakers: who the previous message @-named, including a teacher who is not a member", () => {
  const ids = [a, b, c] as const;
  assert.deepEqual(followUpSpeakers("@Cleo @Annie why", ids, names, "Ms Li"), [a, c], "Roster order");
  assert.deepEqual(followUpSpeakers("@all go", ids, names, "Ms Li"), []);
  assert.deepEqual(followUpSpeakers("no mention", ids, names, "Ms Li"), []);
  assert.deepEqual(followUpSpeakers(undefined, ids, names, "Ms Li"), []);
  assert.deepEqual(followUpSpeakers("@Ms Li please", ids, names, "Ms Li"), ["teacher"], "Not a member of this chat");
  assert.deepEqual(followUpSpeakers("@Ms Li and @Ben", [a, b, "teacher"], names, "Ms Li"), [b, "teacher"]);
});

test("withFollowUp: they go first, the others keep their order without duplicates", () => {
  assert.deepEqual(withFollowUp([a, b, c], [c]), [c, a, b]);
  assert.deepEqual(withFollowUp([a, b, "teacher"], ["teacher", b]), ["teacher", b, a]);
  assert.deepEqual(withFollowUp([a, b], ["teacher"]), ["teacher", a, b], "A teacher called in joins the round");
  assert.deepEqual(withFollowUp([a, b], []), [a, b]);
});

test("follow-up speakers may stay silent and carry followUp; the last silent turn still must answer", () => {
  const state = startRound({ mode: "message", ids: [a, b, c], selected: withFollowUp([a, b, c], [c]), followUp: [c], online: false });
  assert.deepEqual(state.selected, [c, a, b]);
  assert.equal(mayPassAt(state, 0), true);
  assert.equal(turnFlags(state).followUp, true);
  assert.equal(turnFlags(state).mayPass, true);
  assert.equal(turnFlags({ ...state, index: 1 }).followUp, undefined, "Others are not marked");
  assert.equal(mayPassAt(state, 2), false, "Last speaker while nobody has spoken");
  assert.equal(mayPassAt({ ...state, spoke: 1 }, 2), true);
  const named = startRound({ mode: "message", ids: [a, b], selected: [a, b], named: [a], followUp: [a], online: false });
  assert.equal(mayPassAt(named, 0), false, "Named by the learner now: must answer");
  assert.equal(mayPassAt(startRound({ mode: "message", ids: [a], selected: [a], followUp: [a], online: false }), 0), false, "A single speaker");
  assert.equal(startRound({ mode: "peers", ids: [a, b], selected: [a, b], followUp: [a], online: false }).followUp?.length, 0, "Only for the learner's message");
});

test("the teacher called in by a follow-up may stay silent too", () => {
  const state = startRound({ mode: "message", ids: [a, b], selected: withFollowUp([a, b], ["teacher"]), followUp: ["teacher"], online: false });
  assert.equal(mayPassAt(state, 0), true);
  assert.equal(turnFlags(state).followUp, true);
  assert.equal(mayPassAt(startRound({ mode: "message", ids: [a, b], selected: ["teacher", a, b], named: ["teacher"], followUp: ["teacher"], online: false }), 0), false);
});
