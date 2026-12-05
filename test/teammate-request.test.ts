import test from "node:test";
import assert from "node:assert/strict";
import { beginTurn, privateAskExtra, speakerExtra, TurnError, type SpeakerContext } from "../shared/teammateRequest.ts";
import { parseRoundJob, roundJobExpired, validRoundJob, ROUND_JOB_MAX_BYTES, ROUND_JOB_TTL_MS, type TeammateRoundJob } from "../shared/teammateRoundJob.ts";
import { startRound, afterReply, endTurn } from "../shared/teammateRound.ts";
import { emptyClassroom, teammateInput, type TeammateClassroom } from "../shared/teammates.ts";
import { pairTarget, type TeammateRoster } from "../shared/teammateRoster.ts";
import type { TeacherBotProfile } from "../shared/botProfiles.ts";

const a = "mate-0000000a" as const, b = "mate-0000000b" as const;
const member = (id: typeof a | typeof b, name: string, aptitude: "struggling" | "middle" | "top", gender: "female" | "male") => ({ id, role: "classmate" as const, name,
  personality: "curious", speakingStyle: "", baseline: "", strengths: "", weaknesses: "", learningPace: "", aptitude, gender });
const roster: TeammateRoster = { version: 1, members: [{ ...member(a, "Annie", "struggling", "female"), state: { focus: "fractions", level: "unsure", learner: "", memory: ["likes drawings"] } }, member(b, "Ben", "top", "male")],
  groups: [{ id: "grp-0000000c", name: "Study", members: [a, b], teacher: true, notes: "Ben rushes" }] };
const teacher: TeacherBotProfile = { id: "teacher", role: "teacher", name: "Ms Li", personality: "", speakingStyle: "", teachingStyle: "" };
const names: Record<string, string> = { [a]: "Annie", [b]: "Ben", teacher: "Ms Li" };
const name = (id: string) => names[id] || id;
const context = (ids: SpeakerContext["ids"], extra: Partial<SpeakerContext> = {}): SpeakerContext => ({ roster, ids, groupsAllowed: true, teacher, name, ...extra });
const at = "2026-10-18T08:00:00.000Z";
const J1 = "00000000-0000-4000-8000-000000000001", J2 = "00000000-0000-4000-8000-000000000002";

test("speakerExtra: a teammate in a group gets its persona, state, everyone here and whom it may ask", () => {
  const extra = speakerExtra(context([a, b]), a, [{ id: "t", role: "assistant", speaker: "teacher", text: "x", at }, { id: "u", role: "user", text: "y", at }]);
  assert.equal(extra.profile?.name, "Annie");
  assert.deepEqual(extra.state, roster.members[0].state);
  assert.equal(extra.aptitude, "struggling");
  assert.equal(extra.gender, "female");
  assert.deepEqual(extra.participants, [{ id: a, name: "Annie", aptitude: "struggling", gender: "female" }, { id: b, name: "Ben", aptitude: "top", gender: "male" }]);
  assert.deepEqual(extra.askTargets, [b, "teacher"]);
  assert.equal(extra.teacherOnCall, true);
  assert.equal(extra.sinceTeacher, 1);
});

test("speakerExtra: the teacher as a member reads the group's notes; called in, it says who asked", () => {
  const member = speakerExtra(context([a, b, "teacher"], { groupId: "grp-0000000c" }), "teacher", []);
  assert.equal(member.profile, teacher);
  assert.equal(member.groupNotes, "Ben rushes");
  assert.deepEqual(member.askTargets, [a, b]);
  assert.equal(member.calledIn, undefined);
  const called = speakerExtra(context([a, b]), "teacher", [], a);
  assert.equal(called.calledIn, true);
  assert.equal(called.askedBy, a);
  assert.deepEqual(called.participants?.map(item => item.id), [a, b, "teacher"]);
  assert.equal(speakerExtra(context([a]), "teacher", []).askedBy, "learner");
});

test("speakerExtra: in a private chat anyone may be asked, a free account only the teacher", () => {
  assert.deepEqual(speakerExtra(context([a]), a, []).askTargets, ["teacher", b]);
  assert.deepEqual(speakerExtra(context([a], { groupsAllowed: false }), a, []).askTargets, ["teacher"]);
  assert.equal(speakerExtra(context([a]), a, []).sinceTeacher, undefined);
});

test("privateAskExtra: the one asked knows who asks; the teacher keeps its own profile", () => {
  const mate = privateAskExtra(roster, teacher, a, b, name);
  assert.equal(mate.profile?.name, "Ben");
  assert.equal(mate.askedPrivatelyBy, a);
  assert.deepEqual(mate.participants, [{ id: a, name: "Annie" }, { id: b, name: "Ben" }]);
  const toTeacher = privateAskExtra(roster, teacher, a, "teacher", name);
  assert.equal(toTeacher.profile, teacher);
  assert.equal(toTeacher.state, undefined);
});

test("The request says who speaks: a you field with the speaker's id and name, for teammates and the teacher, before the speaker's own profile", () => {
  const room = emptyClassroom();
  const mate = JSON.parse(teammateInput("", [], room, "Annie，我也考p3", undefined, b, speakerExtra(context([a, b]), b, [])));
  assert.deepEqual(mate.you, { id: b, name: "Ben" });
  assert.equal(mate.botProfile.name, "Ben");
  const keys = Object.keys(mate);
  assert.ok(keys.indexOf("you") > keys.indexOf("discussion") && keys.indexOf("you") < keys.indexOf("botProfile") && keys.indexOf("you") < keys.indexOf("question"));
  const teach = JSON.parse(teammateInput("", [], room, "Ms Li，请看", undefined, "teacher", speakerExtra(context([a, b, "teacher"]), "teacher", [])));
  assert.deepEqual(teach.you, { id: "teacher", name: "Ms Li" });
});

test("beginTurn: adds the learner message and a pending reply whose request is frozen", () => {
  let n = 0;
  const newId = () => `msg-${++n}`;
  const room = emptyClassroom();
  const extra = speakerExtra(context([a, b]), a, []);
  const next = beginTurn(room, {}, { actorId: "owner", speaker: a, question: "  why 3? ", problem: "1+2", lesson: [], extra, learner: { images: 2 }, newId, now: at });
  assert.deepEqual(next.messages, [{ id: "msg-1", role: "user", text: "why 3?", at, images: 2 }]);
  assert.equal(next.revision, 1);
  assert.equal(next.calls, 1);
  assert.deepEqual(next.pending, { actorId: "owner", speaker: a, userMessageId: "msg-1", replyMessageId: "msg-2", generationKey: `teammate:${room.epoch}:msg-2`,
    input: teammateInput("1+2", [], room, "why 3?", undefined, a, extra), at });
  const stored = beginTurn(room, { problem: "2+2", messages: [{ role: "assistant", text: "lesson" }] }, { actorId: "owner", speaker: a, question: "q", problem: "1+2", lesson: [], newId, now: at });
  assert.equal(stored.pending!.input, teammateInput("2+2", [{ role: "assistant", text: "lesson" }], room, "q", undefined, a), "The session's own problem and lesson win");
  const answered: TeammateClassroom = { ...next, pending: undefined };
  const again = beginTurn(answered, {}, { actorId: "owner", speaker: b, question: "why 3?", problem: "", lesson: [], reuseUserMessageId: "msg-1", newId, now: at });
  assert.equal(again.messages.length, 1, "A later speaker answers the same message");
  assert.equal(again.pending!.userMessageId, "msg-1");
  const asked = beginTurn(null, {}, { actorId: "owner", speaker: b, question: "how?", problem: "", lesson: [], authored: false, learner: { from: a }, newId, now: at });
  assert.deepEqual(asked.messages[0], { id: asked.messages[0].id, role: "user", text: "how?", at, authored: false, from: a });
});

test("beginTurn: refuses with a code while a reply is pending, for an empty or long message, or a vanished message", () => {
  const newId = () => "msg-x";
  const base = { actorId: "owner", speaker: a, problem: "", lesson: [], newId, now: at } as const;
  const pending = beginTurn(null, {}, { ...base, question: "q" });
  assert.throws(() => beginTurn(pending, {}, { ...base, question: "q" }), (error: unknown) => error instanceof TurnError && error.code === "pending");
  assert.throws(() => beginTurn(null, {}, { ...base, question: "   " }), (error: unknown) => error instanceof TurnError && error.code === "tooLong");
  assert.throws(() => beginTurn(null, {}, { ...base, question: "x".repeat(2001) }), (error: unknown) => error instanceof TurnError && error.code === "tooLong");
  assert.throws(() => beginTurn(null, {}, { ...base, question: "q", reuseUserMessageId: "msg-gone" }), (error: unknown) => error instanceof TurnError && error.code === "changed");
});

function job(change: (job: TeammateRoundJob) => void = () => {}): TeammateRoundJob {
  const room: TeammateClassroom = { ...emptyClassroom(), messages: [{ id: "msg-u", role: "user", text: "why 3?", at }] };
  const value: TeammateRoundJob = { version: 1, id: "round-1", sessionId: "mates-0123456789abcdef0123456789abcdef", subject: "math", locale: "zh", status: "running",
    createdAt: at, updatedAt: at, userMessageId: "msg-u", question: "why 3?", problem: "1+2", lesson: [], room, roster, teacher, groupsAllowed: true, names,
    round: startRound({ mode: "message", ids: [a, b], selected: [a, b], online: false }), turns: [], privateAsks: [], events: [] };
  change(value);
  return value;
}

test("A round object is valid as submitted and as it grows, and survives a JSON round trip", () => {
  assert.equal(validRoundJob(job()), true);
  const grown = job(value => {
    const replied = afterReply(value.round, { speaker: a, update: { remember: [], askTeacher: true }, messages: [], resumedRelay: false, requested: () => false });
    value.round = endTurn({ ...replied.state, askedBy: a }, []).state;
    value.turns = [{ speaker: a, replyMessageId: "msg-r1", generationKey: "teammate:e:msg-r1", jobId: J1, at, outcome: "spoke", text: "Because 1+2=3", state: "{\"askTeacher\":true}" },
      { speaker: b, replyMessageId: "msg-r2", generationKey: "teammate:e:msg-r2", jobId: J2, at, outcome: "passed" }];
    value.events = [{ kind: "askedTeacher", who: a, after: "msg-r1" }];
    value.pairs = { [pairTarget(a, b)]: emptyClassroom() };
    value.privateAsks = [{ turn: 0, from: a, to: b, question: "how?", at, askMessageId: "msg-q", replyMessageId: "msg-a", generationKey: "teammate:e:msg-a", jobId: J1, outcome: "answered", answer: "like this" }];
    value.archive = { text: "earlier", covered: 40, untilId: "msg-0" };
    value.images = 2;
  });
  assert.equal(validRoundJob(grown), true);
  assert.deepEqual(parseRoundJob(JSON.stringify(grown)), grown);
});

test("A round object is refused when malformed, oversized or inconsistent", () => {
  const bad: [string, (value: TeammateRoundJob) => void][] = [
    ["unknown field", value => { (value as never as Record<string, unknown>).token = "x"; }],
    ["room with a pending reply", value => { value.room = beginTurn(value.room, {}, { actorId: "o", speaker: a, question: "q", problem: "", lesson: [], newId: () => "msg-p", now: at }); }],
    ["answered message missing", value => { value.userMessageId = "msg-gone"; }],
    ["bad speaker", value => { value.round.selected = ["mate-zz" as never]; }],
    ["too many turns", value => { value.turns = Array.from({ length: 13 }, (_, i) => ({ speaker: a, replyMessageId: `msg-${i}`, generationKey: `k-${i}`, jobId: J1, at, outcome: "passed" as const })); }],
    ["empty spoken reply", value => { value.turns = [{ speaker: a, replyMessageId: "msg-r", generationKey: "k", jobId: J1, at, outcome: "spoke", text: " " }]; }],
    ["passed with text", value => { value.turns = [{ speaker: a, replyMessageId: "msg-r", generationKey: "k", jobId: J1, at, outcome: "passed", text: "x" }]; }],
    ["message to self", value => { value.turns = [{ speaker: a, replyMessageId: "msg-r", generationKey: "k", jobId: J1, at, outcome: "spoke", text: "x", sentTo: a }]; }],
    ["bad pair key", value => { value.pairs = { "dm:mate-0000000a~mate-0000000a": emptyClassroom() }; }],
    ["an earlier turn still running", value => { value.turns = [{ speaker: a, replyMessageId: "msg-1", generationKey: "k1", jobId: J1, at, outcome: "running" }, { speaker: b, replyMessageId: "msg-2", generationKey: "k2", jobId: J2, at, outcome: "running" }]; }],
    ["task id not a uuid", value => { value.turns = [{ speaker: a, replyMessageId: "msg-1", generationKey: "k1", jobId: "job-1", at, outcome: "running" }]; }],
    ["bad locale", value => { (value as { locale: string }).locale = "fr"; }],
    ["bad status", value => { (value as { status: string }).status = "paused"; }],
    ["provider text as error", value => { value.error = "Upstream said: rate limited"; }],
    ["too many pictures", value => { value.images = 5; }],
  ];
  for (const [label, change] of bad) assert.equal(validRoundJob(job(change)), false, label);
  assert.equal(parseRoundJob("{"), null);
  assert.equal(parseRoundJob(" ".repeat(ROUND_JOB_MAX_BYTES + 1)), null);
});

test("A round object expires a day after its last update", () => {
  const updated = Date.parse(at);
  assert.equal(roundJobExpired({ updatedAt: at }, updated + ROUND_JOB_TTL_MS), false);
  assert.equal(roundJobExpired({ updatedAt: at }, updated + ROUND_JOB_TTL_MS + 1), true);
});

test("teammateInput: followUp is written into the request only when set", () => {
  const room = emptyClassroom();
  const withFlag = JSON.parse(teammateInput("1+2", [], room, "and then?", undefined, "teacher", { followUp: true, mayPass: true }));
  assert.equal(withFlag.followUp, true);
  assert.equal(JSON.parse(teammateInput("1+2", [], room, "and then?", undefined, "teacher", {})).followUp, undefined);
});
