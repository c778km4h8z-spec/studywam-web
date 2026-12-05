import test from "node:test";
import assert from "node:assert/strict";
import { MATE_STATE_LIMITS, applyMateState, parseMateState, splitMateState, validMateState } from "../shared/mateState.ts";
import { addRosterGroup, addRosterMember, applyRosterState, emptyRoster, forgetRosterMemory, memberProfile, removeRosterGroup, removeRosterMember,
  updateRosterGroup, validTeammateRoster } from "../shared/teammateRoster.ts";

test("the state block is hidden from the visible reply, also while it streams in", () => {
  const reply = 'Wait, why do we subtract 2 on both sides? Can you explain it to me?\n<mate-state>{"level":"unsure about balancing","remember":["Prefers concrete numbers"]}</mate-state>';
  const split = splitMateState(reply);
  assert.equal(split.text, "Wait, why do we subtract 2 on both sides? Can you explain it to me?");
  assert.deepEqual(parseMateState(split.json)?.remember, ["Prefers concrete numbers"]);
  for (const partial of ["Can you explain?\n<mate", "Can you explain?\n<mate-state>{\"lev"]) {
    assert.equal(splitMateState(partial).text, "Can you explain?", `streaming: ${partial}`);
  }
  assert.equal(splitMateState("x < 3 and y <m").text, "x < 3 and y", "A trailing fragment that may become the tag is held back");
  assert.equal(splitMateState("x < 3 so y > 1").text, "x < 3 so y > 1", "Ordinary math is untouched");
});

test("only typed, clipped fields from the block are used; a broken block changes nothing", () => {
  assert.equal(parseMateState("not json"), null);
  assert.equal(parseMateState("[1,2]"), null);
  assert.equal(parseMateState("x".repeat(5000)), null);
  const update = parseMateState(JSON.stringify({ level: "a".repeat(500), learner: 7, notes: " fast  learner ", remember: ["one", "", 3, "two", "three"], extra: "ignored" }))!;
  assert.equal(update.level!.length, MATE_STATE_LIMITS.level);
  assert.equal(update.learner, undefined);
  assert.equal(update.notes, "fast learner");
  assert.deepEqual(update.remember, ["one", "two"], "At most two memories per reply");
  let state = applyMateState(undefined, null);
  assert.deepEqual(state, { level: "", learner: "", memory: [] });
  for (let n = 0; n < 15; n++) state = applyMateState(state, { remember: [`memory ${n}`] });
  assert.equal(state.memory.length, MATE_STATE_LIMITS.memory, "Long-term memory keeps the newest twelve");
  assert.equal(state.memory[0], "memory 3");
  state = applyMateState(state, { focus: "Biology, cell division", level: "can explain balancing", remember: ["memory 14"] });
  assert.equal(state.focus, "Biology, cell division", "What we learn together is kept");
  assert.equal(applyMateState(state, { remember: [] }).focus, "Biology, cell division", "A reply without focus keeps it");
  assert.equal(state.level, "can explain balancing");
  assert.equal(state.memory.filter(item => item === "memory 14").length, 1, "No duplicates");
  assert.ok(validMateState(state));
});

test("groups take any teammates, with or without the teacher, and follow removals", () => {
  let roster = emptyRoster();
  for (const name of ["A", "B", "C", "D"]) roster = addRosterMember(roster, name);
  const [a, b, c, d] = roster.members.map(member => member.id);
  roster = addRosterGroup(roster, "ABC", [a, b, c], false);
  roster = addRosterGroup(roster, "BCD", [b, c, d], true);
  roster = addRosterGroup(roster, "ACD", [a, c, d], false);
  roster = addRosterGroup(roster, "Just A and the teacher", [a], true);
  assert.ok(validTeammateRoster(roster));
  assert.equal(roster.groups!.length, 4);
  assert.throws(() => addRosterGroup(roster, "Alone", [a], false), /invalid_teammate_group/, "A group needs two participants");
  assert.throws(() => addRosterGroup(roster, "Ghost", ["mate-99999999"], true), /invalid_teammate_group/);
  assert.throws(() => addRosterGroup(roster, "  ", [a, b], false), /invalid_teammate_group/);
  const renamed = updateRosterGroup(roster, roster.groups![0].id, { name: "AB", members: [a, b], teacher: true });
  assert.deepEqual(renamed.groups![0], { ...roster.groups![0], name: "AB", members: [a, b], teacher: true });
  const withoutA = removeRosterMember(roster, a);
  assert.deepEqual(withoutA.groups!.map(group => group.name), ["ABC", "BCD", "ACD"], "A group left with nobody but the teacher goes too");
  assert.deepEqual(withoutA.groups![0].members, [b, c]);
  assert.equal(removeRosterGroup(roster, roster.groups![1].id).groups!.length, 3);
});

test("reply state writes back: a teammate its own level and memories, the teacher only the group's notes (its memories are the learning memory)", () => {
  let roster = emptyRoster();
  for (const name of ["A", "B"]) roster = addRosterMember(roster, name);
  const [a, b] = roster.members.map(member => member.id);
  roster = addRosterGroup(roster, "AB", [a, b], true);
  const group = roster.groups![0].id;
  roster = applyRosterState(roster, a, { level: "just started fractions", learner: "solid on addition", remember: ["Learner likes diagrams"] });
  roster = applyRosterState(roster, "teacher", { notes: "Group is ready for unlike denominators", remember: ["Learner mixes up numerator and denominator"] }, group);
  assert.deepEqual(roster.members[0].state, { level: "just started fractions", learner: "solid on addition", memory: ["Learner likes diagrams"] });
  assert.equal(roster.members[1].state, undefined);
  assert.equal(roster.groups![0].notes, "Group is ready for unlike denominators");
  assert.equal(roster.teacherMemory, undefined, "the teacher's remember goes to the learning memory, not the roster (#42)");
  assert.ok(validTeammateRoster(roster));
  assert.deepEqual(Object.keys(memberProfile(roster.members[0])).includes("state"), false, "Profiles sent to classrooms never carry the state");
  roster = forgetRosterMemory(roster, a, 0);
  assert.deepEqual(roster.members[0].state!.memory, []);
});
