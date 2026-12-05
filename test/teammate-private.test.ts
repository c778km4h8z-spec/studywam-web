import { indexedDB } from "fake-indexeddb";
import test from "node:test";
import assert from "node:assert/strict";
import { parseMateState } from "../shared/mateState.ts";
import { emptyClassroom, teammateInput, validClassroom, type TeammateClassroom, type TeammateMessage } from "../shared/teammates.ts";
import { pairOf, pairTarget } from "../shared/teammateRoster.ts";
import { beginContribution } from "../src/teammates/classroomRuntime.ts";
import { ensureTeammateConversation, rosterTargets, teammateConversationId } from "../src/teammates/teammateConversation.ts";
import { teammatePrompt } from "../cloudflare/api/teammates/prompt.ts";

const A = "mate-0000a001" as const, B = "mate-0000a002" as const;
const at = "2026-10-17T00:00:00.000Z";
const room = (messages: TeammateMessage[]): TeammateClassroom => ({ ...emptyClassroom(), messages });

test("a state block may ask one other participant something; nothing else is accepted", () => {
  assert.deepEqual(parseMateState(`{"ask":{"to":"teacher","text":"Is my diagram right?"}}`)?.ask, { to: "teacher", text: "Is my diagram right?" });
  assert.equal(parseMateState(`{"ask":{"to":"${B}","text":"${"x".repeat(400)}"}}`)?.ask?.text.length, 300, "Clipped");
  for (const bad of [`{"ask":{"to":"learner","text":"hi"}}`, `{"ask":{"to":"teacher","text":"  "}}`, `{"ask":"teacher"}`, `{"dm":{"to":"teacher","text":"old"}}`])
    assert.equal(parseMateState(bad)?.ask, undefined, bad);
});

test("each pair has one private conversation, whichever side asks, and it goes when either side leaves the roster", async () => {
  assert.equal(pairTarget(B, A), pairTarget(A, B));
  assert.deepEqual(pairOf(pairTarget("teacher", A)), [A, "teacher"].sort());
  for (const bad of ["dm:mate-0000a001~mate-0000a001", "dm:learner~teacher", "mate-0000a001"]) assert.equal(pairOf(bad), null, bad);
  const roster = { members: [{ id: A }, { id: B }] as { id: `mate-${string}` }[] };
  const targets = rosterTargets(roster);
  for (const pair of [pairTarget(A, B), pairTarget(A, "teacher"), pairTarget(B, "teacher")]) assert.ok(targets.includes(pair), pair);
  assert.equal(rosterTargets({ members: [{ id: A }] }).includes(pairTarget(A, B)), false, "Removing B drops A↔B, so sync deletes it");
  assert.notEqual(await teammateConversationId(pairTarget(A, B)), await teammateConversationId(A));
});

test("in a private conversation the asking side's message says who wrote it, and nothing private leaks into the chats", async () => {
  Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
  const ownerId = "private-owner";
  const { sessionId, room: pairRoom } = await ensureTeammateConversation(ownerId, pairTarget(A, "teacher"), "A ↔ teacher");
  const asked = await beginContribution({ ownerId, sessionId }, pairRoom, "teacher", "Is my diagram of the cycle right?", "", [], undefined, undefined, false,
    { askedPrivatelyBy: A }, { from: A });
  const question = asked.messages.at(-1)!;
  assert.deepEqual({ role: question.role, from: question.from, authored: question.authored }, { role: "user", from: A, authored: false });
  assert.equal(validClassroom(asked), true);
  const input = JSON.parse(asked.pending!.input);
  assert.equal(input.askedPrivatelyBy, A);
  assert.equal(input.question, "Is my diagram of the cycle right?");
  const later = JSON.parse(teammateInput("", [], asked, "And the arrows?", undefined, "teacher", { askedPrivatelyBy: A }));
  assert.deepEqual(later.discussion.at(-1), { role: "user", speaker: A, text: "Is my diagram of the cycle right?" }, "Earlier questions in the pair say who asked");
  for (const bad of [{ id: "x", role: "assistant", speaker: A, from: A, text: "t", at }, { id: "y", role: "user", from: "learner", text: "t", at },
    { id: "z", role: "user", from: A, text: "t", at, images: 1 }]) assert.equal(validClassroom(room([bad as TeammateMessage])), false, JSON.stringify(bad));
  assert.equal(validClassroom(room([{ id: "w", role: "assistant", speaker: A, to: "teacher", text: "old private", at } as unknown as TeammateMessage])), false,
    "The earlier in-chat private messages no longer exist");
  const answered = JSON.parse(teammateInput("", [], room([{ id: "q", role: "user", text: "Ask Kai", at }]), "Ask Kai", undefined, A,
    { answerFrom: { id: B, text: "It is mitosis" }, askTargets: [B, "teacher"] }));
  assert.deepEqual(answered.answerFrom, { id: B, text: "It is mitosis" }); assert.deepEqual(answered.askTargets, [B, "teacher"]);
});

test("prompts: asking is a public @ in a group and a private exchange the learner can read in a private chat; asking the teacher stays rare", () => {
  const classmate = teammatePrompt({ version: 1, id: A }), teacher = teammatePrompt({ version: 1, id: "teacher" });
  assert.match(classmate, /ASKING SOMEONE ELSE/); assert.match(classmate, /In a group the person asked answers right after you, in front of everyone/);
  assert.match(classmate, /When answerFrom is set/); assert.match(classmate, /When askedPrivatelyBy is set/);
  assert.match(classmate, /asking the teacher follows the same rule as askTeacher/);
  assert.match(teacher, /ASKING AND BEING ASKED/);
  for (const prompt of [classmate, teacher]) assert.doesNotMatch(prompt, /PRIVATE MESSAGES|"dm"|privateFrom/);
});

test("the learner's chat keeps who was messaged and whose answer is passed on, on the replies themselves", () => {
  const reply = (extra: Record<string, unknown>) => room([{ id: "r", role: "assistant", speaker: A, text: "I'll ask", at, ...extra } as TeammateMessage]);
  assert.equal(validClassroom(reply({ sentTo: "teacher" })), true);
  assert.equal(validClassroom(reply({ replyFrom: B })), true);
  for (const bad of [{ sentTo: A }, { replyFrom: "learner" }, { sentTo: "mate-x" }])
    assert.equal(validClassroom(reply(bad)), false, JSON.stringify(bad));
  assert.equal(validClassroom(room([{ id: "u", role: "user", text: "hi", at, sentTo: "teacher" } as unknown as TeammateMessage])), false, "Only replies carry it");
});

test("a private conversation shows the time where an exchange starts: today, yesterday, or the date", async () => {
  const { messageTime, startsExchange } = await import("../src/teammates/messageTime.ts");
  const now = new Date(2026, 9, 17, 15, 0);
  assert.match(messageTime(new Date(2026, 9, 17, 12, 40).toISOString(), now), /^今天 12:40$|^Today 12:40$/);
  assert.match(messageTime(new Date(2026, 9, 16, 9, 1).toISOString(), now), /^(昨天|Yesterday) 09:01$/);
  assert.doesNotMatch(messageTime(new Date(2026, 9, 10, 9, 1).toISOString(), now), /今天|昨天|Today|Yesterday/);
  assert.equal(startsExchange(at), true);
  assert.equal(startsExchange("2026-10-17T00:20:00.000Z", at), false);
  assert.equal(startsExchange("2026-10-17T00:31:00.000Z", at), true);
});

test("an ask cut off in a private conversation can be cleared, after which the pair can be asked again", async () => {
  Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
  const { stopContribution } = await import("../src/teammates/classroomRuntime.ts");
  const ownerId = "stuck-owner";
  const { sessionId, room: pairRoom } = await ensureTeammateConversation(ownerId, pairTarget(A, "teacher"), "A ↔ teacher");
  const asked = await beginContribution({ ownerId, sessionId }, pairRoom, "teacher", "First question", "", [], undefined, undefined, false, { askedPrivatelyBy: A }, { from: A });
  assert.ok(asked.pending, "Left pending, as when the page is closed mid-ask");
  await assert.rejects(beginContribution({ ownerId, sessionId }, asked, "teacher", "Second", "", [], undefined, undefined, false, {}, { from: A }), "Blocked while pending");
  const cleared = await stopContribution({ ownerId, sessionId }, asked, "", undefined, () => true);
  assert.equal(cleared.pending, undefined);
  const again = await beginContribution({ ownerId, sessionId }, cleared, "teacher", "Second", "", [], undefined, undefined, false, {}, { from: A });
  assert.ok(again.pending); assert.equal(again.messages.filter(message => message.role === "user").length, 2, "The first question stays in the record");
});

test("a relay resumed after a reload still names whose answer it passes on", async () => {
  const { relayedFrom } = await import("../src/teammates/classroomRuntime.ts");
  const input = teammateInput("", [], room([{ id: "q", role: "user", text: "Ask Kai", at }]), "Ask Kai", undefined, A, { answerFrom: { id: B, text: "It is mitosis" } });
  assert.deepEqual(relayedFrom(input), { replyFrom: B });
  for (const bad of ["not json", JSON.stringify({ answerFrom: { id: "learner" } }), JSON.stringify({})]) assert.deepEqual(relayedFrom(bad), {}, bad);
});
