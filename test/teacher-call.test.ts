import test from "node:test";
import assert from "node:assert/strict";
import { parseMateState } from "../shared/mateState.ts";
import { emptyClassroom, teammateInput } from "../shared/teammates.ts";
import { sinceTeacher, teacherMayJoin, TEACHER_COOLDOWN } from "../shared/teacherCall.ts";
import { teammatePrompt } from "../cloudflare/api/teammates/prompt.ts";

test("a teammate asks the teacher in only with an explicit true in its state block", () => {
  assert.equal(parseMateState('{"askTeacher":true}')?.askTeacher, true);
  for (const value of ['{"askTeacher":"yes"}', '{"askTeacher":1}', '{"askTeacher":false}', "{}"]) assert.equal(parseMateState(value)?.askTeacher, undefined, value);
});

test("the teacher joins once per round and not while it spoke recently; the learner's own @teacher is never limited", () => {
  const msg = (role: string, speaker?: string) => ({ role, speaker });
  assert.equal(sinceTeacher([msg("user"), msg("assistant", "mate-0000a001")]), undefined);
  const recent = [msg("user"), msg("assistant", "teacher"), msg("user"), msg("assistant", "mate-0000a001")];
  assert.equal(sinceTeacher(recent), 2);
  assert.equal(teacherMayJoin(recent, ["mate-0000a001"]), false, "The teacher just spoke");
  const later = [...recent, ...Array.from({ length: TEACHER_COOLDOWN - 2 }, () => msg("assistant", "mate-0000a002"))];
  assert.equal(sinceTeacher(later), TEACHER_COOLDOWN);
  assert.equal(teacherMayJoin(later, ["mate-0000a001"]), true);
  assert.equal(teacherMayJoin([], ["mate-0000a001", "teacher"]), false, "Already in this round");
});

test("requests tell teammates the teacher is on call, and tell the teacher it was asked in and by whom", () => {
  const mate = JSON.parse(teammateInput("", [], emptyClassroom(), "Hi", undefined, "mate-0000a001", { teacherOnCall: true, sinceTeacher: 3 }));
  assert.deepEqual([mate.teacherOnCall, mate.sinceTeacher], [true, 3]);
  assert.equal(JSON.parse(teammateInput("", [], emptyClassroom(), "Hi", undefined, "mate-0000a001", { teacherOnCall: true })).sinceTeacher, undefined);
  const teacher = JSON.parse(teammateInput("", [], emptyClassroom(), "Hi", undefined, "teacher", { calledIn: true, askedBy: "mate-0000a001", teacherOnCall: true }));
  assert.deepEqual([teacher.calledIn, teacher.askedBy, teacher.teacherOnCall], [true, "mate-0000a001", undefined]);
  assert.equal(JSON.parse(teammateInput("", [], emptyClassroom(), "Hi", undefined, "teacher", { calledIn: true })).askedBy, "learner");
  const classmate = teammatePrompt({ version: 1, id: "mate-0000a001" });
  assert.match(classmate, /Most chats never need it/);
  assert.match(classmate, /"askTeacher" \(true only when asking the teacher in/);
  assert.match(teammatePrompt({ version: 1, id: "teacher" }), /When calledIn is true/);
});

test("group rounds: a speaker may stay silent only when its request allows it, and the live round shows who skipped", async () => {
  const { liveStates } = await import("../src/teammates/liveRound.ts");
  assert.equal(parseMateState('{"pass":true}')?.pass, true);
  for (const value of ['{"pass":"yes"}', '{"pass":1}', "{}"]) assert.equal(parseMateState(value)?.pass, undefined, value);
  assert.equal(JSON.parse(teammateInput("", [], emptyClassroom(), "Hi", undefined, "mate-0000a001", { mayPass: true })).mayPass, true);
  assert.equal(JSON.parse(teammateInput("", [], emptyClassroom(), "Hi", undefined, "teacher", { mayPass: true })).mayPass, true, "The teacher may also stay silent in a group");
  assert.equal(JSON.parse(teammateInput("", [], emptyClassroom(), "Hi", undefined, "mate-0000a001")).mayPass, undefined);
  for (const id of ["mate-0000a001", "teacher"] as const) {
    const prompt = teammatePrompt({ version: 1, id });
    assert.match(prompt, /When mayPass is true/); assert.match(prompt, /"pass": true/); assert.match(prompt, /When mayPass is absent you must reply/);
  }
  const order = ["mate-0000a001", "mate-0000a002", "mate-0000a003"];
  assert.deepEqual(liveStates({ order, active: 2, previewing: false, pictures: false, passed: ["mate-0000a001"] }).map(item => item.state), ["passed", "done", "thinking"]);
});
