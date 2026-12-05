import test from "node:test";
import assert from "node:assert/strict";
import { addRosterMember, applyRosterState, emptyRoster, memberAptitude, memberProfile, newMateId, randomAptitude, removeRosterMember, updateRosterMember, validTeammateRoster, type TeammateMember } from "../shared/teammateRoster.ts";
import { TEAMMATE_APTITUDES } from "../shared/teammateIds.ts";
import { emptyClassroom, isTeammateId, teammateInput, validClassroom, validTeammateIdentity } from "../shared/teammates.ts";
import { isMemoryCompanionId } from "../shared/learningMemory.ts";
import { mentionedTeammates, teammateRound } from "../shared/teammateMentions.ts";
import { teammatePrompt } from "../cloudflare/api/teammates/prompt.ts";

test("a roster starts empty, holds at most five named teammates, and never reuses a member id", () => {
  let roster = emptyRoster();
  assert.ok(validTeammateRoster(roster));
  for (const name of ["阿杰", "Mia", "小雨", "Ben", "Kai"]) roster = addRosterMember(roster, ` ${name} `);
  assert.equal(roster.members.length, 5);
  assert.deepEqual(roster.members.map(member => member.name), ["阿杰", "Mia", "小雨", "Ben", "Kai"]);
  assert.ok(roster.members.every(member => /^mate-[0-9a-f]{8}$/.test(member.id)));
  assert.equal(new Set(roster.members.map(member => member.id)).size, 5);
  assert.throws(() => addRosterMember(roster, "Sixth"), /invalid_teammate_roster/);
  assert.throws(() => addRosterMember(emptyRoster(), "  "), /invalid_teammate_roster/);
  assert.ok(validTeammateRoster(roster));
  const renamed = updateRosterMember(roster, { ...roster.members[1], name: "Mia Chen", personality: "Asks for one reason at a time." });
  assert.equal(renamed.members[1].name, "Mia Chen");
  assert.throws(() => updateRosterMember(roster, { ...roster.members[1], name: "" }), /invalid_teammate_roster/);
  const removed = removeRosterMember(renamed, renamed.members[0].id);
  assert.equal(removed.members.length, 4);
  assert.equal(validTeammateRoster({ ...roster, members: [...roster.members, roster.members[0]] }), false, "Duplicates and a sixth member are rejected");
  assert.equal(validTeammateRoster({ version: 1, members: [{ ...roster.members[0], id: "lin" }] }), false, "Roster members always use added-teammate ids");
  let calls = 0;
  const id = newMateId(["mate-00000000"], () => new Uint8Array(calls++ ? [1, 2, 3, 4] : [0, 0, 0, 0]));
  assert.equal(id, "mate-01020304", "A colliding random id is drawn again");
});

test("only added-teammate ids are teammate ids; the old built-in ids are gone", () => {
  for (const id of ["mate-0a1b2c3d"]) {
    assert.ok(isTeammateId(id));
    assert.ok(validTeammateIdentity({ version: 1, id }));
    assert.ok(isMemoryCompanionId(id));
  }
  for (const id of ["lin", "qiao", "an", "mate-XYZ", "mate-0a1b2c3d4", "bob", ""]) {
    assert.equal(isTeammateId(id), false);
    assert.equal(validTeammateIdentity({ version: 1, id }), false);
  }
  const room = { ...emptyClassroom(), calls: 1, messages: [
    { id: "msg-u", role: "user" as const, text: "hi", at: "2026-10-16T00:00:00Z" },
    { id: "msg-a", role: "assistant" as const, text: "hello", at: "2026-10-16T00:00:01Z", speaker: "mate-0a1b2c3d" as const },
  ] };
  assert.ok(validClassroom(room));
});

test("added teammates are addressed by their own name, longest name first, and 'all' means the included teammates", () => {
  const names = { "mate-0a1b2c3d": "Ann", "mate-11111111": "阿杰" };
  assert.deepEqual(mentionedTeammates("@Ann can you check?", names).ids, ["mate-0a1b2c3d"], "@Ann is not read as @An");
  assert.deepEqual(mentionedTeammates("@阿杰 帮我看看", names).ids, ["mate-11111111"]);
  const included = ["mate-0a1b2c3d", "mate-11111111"] as const;
  assert.deepEqual(teammateRound("help", "all", included, names), [...included]);
  assert.deepEqual(teammateRound("@所有人 看看", "mate-11111111", included, names), [...included]);
  assert.deepEqual(mentionedTeammates("@小林 hi", names).ids, [], "Old built-in names address nobody");
  assert.deepEqual(mentionedTeammates("@小乔，看看", { "mate-22222222": "小乔" }).ids, ["mate-22222222"], "A reused default name addresses the learner's teammate");
});

test("the server prompt plays an added teammate from its profile and the teacher by its teaching style", () => {
  const added = teammatePrompt({ version: 1, id: "mate-0a1b2c3d" });
  assert.match(added, /AI classmate the learner created/);
  assert.doesNotMatch(added, /You are Lin/);
  assert.match(teammatePrompt({ version: 1, id: "teacher" }), /teachingStyle/);
  assert.doesNotMatch(teammatePrompt({ version: 1, id: "teacher" }), /AI classmate the learner created/);
});

test("a new teammate gets a random learning level, top, middle or struggling, which the learner can change", () => {
  const seen = new Set<string>();
  for (const byte of [0, 1, 2, 3, 254]) seen.add(randomAptitude(() => byte));
  assert.deepEqual([...seen].sort(), ["middle", "struggling", "top"]);
  const draws = [255, 255, 2];
  assert.equal(randomAptitude(() => draws.shift()!), "struggling", "Byte 255 is drawn again so the three stay equally likely");
  let roster = addRosterMember(emptyRoster(), "Mia", "top");
  assert.equal(roster.members[0].aptitude, "top");
  assert.ok(TEAMMATE_APTITUDES.includes(addRosterMember(emptyRoster(), "Ben").members[0].aptitude!), "Without a choice it is drawn at random");
  roster = updateRosterMember(roster, { ...roster.members[0], aptitude: "struggling" });
  assert.equal(roster.members[0].aptitude, "struggling");
  assert.throws(() => updateRosterMember(roster, { ...roster.members[0], aptitude: "genius" as never }), /invalid_teammate_roster/);
  const { aptitude: _aptitude, ...older } = roster.members[0];
  assert.ok(validTeammateRoster({ ...roster, members: [older] }), "Older members without a level stay valid");
  assert.equal(memberAptitude(older as TeammateMember), "middle");
  assert.equal("aptitude" in memberProfile(roster.members[0]), false, "The persona sent as botProfile does not carry it");
});

test("the request carries the speaker's own level and every teammate's level; the prompt adapts how often to get stuck", () => {
  const input = JSON.parse(teammateInput("", [], emptyClassroom(), "hi", undefined, "mate-0000a001", {
    aptitude: "struggling", participants: [{ id: "mate-0000a001", name: "Ann", aptitude: "struggling" }, { id: "mate-0000a002", name: "Ben", aptitude: "top" }, { id: "teacher", name: "Teacher" }] }));
  assert.equal(input.ownAptitude, "struggling");
  assert.deepEqual(input.participants.map((item: { aptitude?: string }) => item.aptitude), ["struggling", "top", undefined]);
  assert.equal(JSON.parse(teammateInput("", [], emptyClassroom(), "hi", undefined, "teacher", { aptitude: "top" })).ownAptitude, undefined, "The teacher has no level");
  const prompt = teammatePrompt({ version: 1, id: "mate-0000a001" });
  assert.match(prompt, /ownAptitude/);
  assert.match(prompt, /Do not raise a confusion on a fixed schedule/);
  assert.match(prompt, /stuck, unsure or discouraged, ask less/);
  assert.match(prompt, /never give a wrong answer on purpose/);
  assert.match(prompt, /Never quiz or test them in a teacher's voice/);
  assert.match(prompt, /do not explain it again/);
  assert.match(prompt, /suggest asking the teacher/);
});

test("keep discussing: every teammate speaks once, starting after the last one, without the teacher or a new learner message", async () => {
  const { peerRound, latestLearnerMessage } = await import("../shared/peerRound.ts");
  const [a, b, c] = ["mate-0000a001", "mate-0000a002", "mate-0000a003"] as const;
  const message = (id: string, role: string, speaker?: string) => ({ id, role, speaker, text: id });
  assert.deepEqual(peerRound([a, b, c], []), [a, b, c]);
  assert.deepEqual(peerRound([a, b, c], [message("u", "user"), message("1", "assistant", a), message("2", "assistant", b)]), [c, a, b]);
  assert.deepEqual(peerRound([a, b, c], [message("u", "user"), message("1", "assistant", c), message("2", "assistant", "teacher")]), [a, b, c], "The teacher's reply is skipped");
  assert.deepEqual(peerRound([a, c], [message("1", "assistant", b)]), [a, c], "A removed teammate does not shift the order");
  assert.equal(latestLearnerMessage([message("u1", "user"), message("1", "assistant", a), message("u2", "user"), message("2", "assistant", b)])?.id, "u2");
  const input = JSON.parse(teammateInput("", [], emptyClassroom(), "hi", undefined, a, { peerTurn: true }));
  assert.equal(input.peerTurn, true);
  assert.equal(JSON.parse(teammateInput("", [], emptyClassroom(), "hi", undefined, "teacher", { peerTurn: true })).peerTurn, undefined);
  assert.equal(JSON.parse(teammateInput("", [], emptyClassroom(), "hi", undefined, a)).peerTurn, undefined);
  const prompt = teammatePrompt({ version: 1, id: a });
  assert.match(prompt, /When peerTurn is true/);
  assert.match(prompt, /wrong on purpose never/);
  assert.match(prompt, /ask them to judge who is right/);
});

test("a teammate is a boy or a girl: chosen or random at creation and fixed after that, stable for older data, and sent with each request", async () => {
  const { memberGender, randomGender } = await import("../shared/teammateRoster.ts");
  assert.deepEqual([randomGender(() => 0), randomGender(() => 1), randomGender(() => 2)], ["male", "female", "male"]);
  let roster = addRosterMember(emptyRoster(), "Mia", "top", "female");
  assert.equal(roster.members[0].gender, "female");
  assert.ok(["male", "female"].includes(addRosterMember(emptyRoster(), "Ben").members[0].gender!), "Random when not chosen");
  roster = updateRosterMember(roster, { ...roster.members[0], gender: "male", personality: "calm" });
  assert.deepEqual([roster.members[0].gender, roster.members[0].personality], ["female", "calm"], "An update never changes the gender");
  assert.equal(updateRosterMember(roster, { ...roster.members[0], gender: "other" as never }).members[0].gender, "female");
  const { gender: _gender, ...older } = roster.members[0];
  assert.ok(validTeammateRoster({ ...roster, members: [older] }), "Older members without a gender stay valid");
  assert.equal(memberGender(older), memberGender(older), "…and get the same gender every time");
  const kept = updateRosterMember({ ...roster, members: [older] }, { ...older, gender: memberGender(older) === "male" ? "female" : "male" });
  assert.equal(kept.members[0].gender, memberGender(older), "Older data keeps its derived gender, now stored");
  assert.equal("gender" in memberProfile(roster.members[0]), false);
  const input = JSON.parse(teammateInput("", [], emptyClassroom(), "hi", undefined, "mate-0000a001", { gender: "female",
    participants: [{ id: "mate-0000a001", name: "Mia", gender: "female" }, { id: "mate-0000a002", name: "Ben", gender: "male" }] }));
  assert.equal(input.ownGender, "female");
  assert.deepEqual(input.participants.map((item: { gender?: string }) => item.gender), ["female", "male"]);
  assert.equal(JSON.parse(teammateInput("", [], emptyClassroom(), "hi", undefined, "teacher", { gender: "male" })).ownGender, undefined);
  const prompt = teammatePrompt({ version: 1, id: "mate-0000a001" });
  assert.match(prompt, /ownGender/);
  assert.match(prompt, /never affects ability/);
  assert.match(prompt, /never romantic or flirtatious/);
  assert.match(prompt, /fixed for good/);
});

test("the classmate prompt is concrete: chat voice, banned tutor phrases, one move per turn, and what to do in each situation", () => {
  const prompt = teammatePrompt({ version: 1, id: "mate-0000a001" });
  for (const rule of [/never more than about 120 words/, /Most messages end without a question/, /never end with a question just to keep the chat going/, /Never say that you are here/, /Never put a vague feeling in place of a real doubt/, /usually at most one of you asks anything/, /No headings, bullet lists/, /"Great question!"/,
    /do not announce that it is wrong and do not correct it/, /The learner corrects you/, /frustrated, tired or down on themselves/,
    /Never give a full solution or the final answer/, /settle on a believable temperament/, /stay recognisably the same person/]) assert.match(prompt, rule);
  const teacher = teammatePrompt({ version: 1, id: "teacher" });
  for (const rule of [/One idea per message/, /ask one precise question before explaining/, /point to the exact step/, /Praise only something specific/, /never bluff/])
    assert.match(teacher, rule);
  assert.doesNotMatch(teacher, /Never give a full solution or the final answer/, "The teacher may solve after the learner has tried");
});

test("remember: false keeps a teammate from adding memories but still updates its level, reading and focus", () => {
  let roster = addRosterMember(emptyRoster(), "A");
  const id = roster.members[0].id;
  roster = applyRosterState(roster, id, { level: "knows fractions", learner: "fine", remember: ["Likes diagrams"] });
  const quiet = applyRosterState(roster, id, { focus: "geometry", level: "knows angles", learner: "better", remember: ["Prefers numbers"] }, undefined, { remember: false });
  assert.deepEqual(quiet.members[0].state, { focus: "geometry", level: "knows angles", learner: "better", memory: ["Likes diagrams"] });
  const normal = applyRosterState(roster, id, { remember: ["Prefers numbers"] }, undefined, { remember: true });
  assert.deepEqual(normal.members[0].state?.memory, ["Likes diagrams", "Prefers numbers"]);
  assert.deepEqual(applyRosterState(roster, id, { remember: ["Prefers numbers"] }).members[0].state?.memory, normal.members[0].state?.memory, "default is to remember");
});

test("the prompt asks for no new memories when remember is false", () => {
  const mate = { version: 1 as const, id: "mate-0000a001" as const }, teach = { version: 1 as const, id: "teacher" as const };
  assert.match(teammatePrompt(mate), /"remember" \(array\)/);
  const quiet = teammatePrompt(mate, { memory: true, remember: false });
  assert.doesNotMatch(quiet, /"remember" \(array\)/); assert.doesNotMatch(quiet, /0\u20132 short items/);
  assert.match(quiet, /never include "remember"/); assert.match(quiet, /memory_search looks up/);
  const teacher = teammatePrompt(teach, { memory: true, remember: false });
  assert.match(teacher, /can only read it/); assert.doesNotMatch(teacher, /note lasting facts/);
  assert.match(teammatePrompt(teach, { memory: true }), /note lasting facts/);
});
