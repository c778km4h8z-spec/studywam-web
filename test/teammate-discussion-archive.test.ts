import test from "node:test";
import assert from "node:assert/strict";
import { emptyClassroom, teammateInput, type TeammateClassroom, type TeammateMessage } from "../shared/teammates.ts";
import { DISCUSSION_ARCHIVE_TRIGGER_CHARS, DISCUSSION_RECENT_KEEP_MESSAGES, archiveInput, planDiscussionArchive } from "../src/teammates/discussionArchive.ts";

const A = "mate-0000a001", B = "mate-0000a002";
const message = (index: number, length = 400): TeammateMessage => index % 3 === 0
  ? { id: `m${index}`, role: "user", text: `learner ${index} ` + "x".repeat(length), at: "2026-10-18T00:00:00.000Z" }
  : { id: `m${index}`, role: "assistant", speaker: index % 3 === 1 ? A : B, text: `mate ${index} ` + "y".repeat(length), at: "2026-10-18T00:00:00.000Z" };
const room = (count: number, length?: number): TeammateClassroom => ({ ...emptyClassroom(), messages: Array.from({ length: count }, (_, index) => message(index, length)) });
const commonPrefix = (a: string, b: string) => { let index = 0; while (index < a.length && a[index] === b[index]) index++; return index; };

test("归档按批：没到阈值不归档；到了就一次归档最旧的一批，留下最近的原文", () => {
  assert.equal(planDiscussionArchive(room(40).messages, null), null);
  const messages = room(200).messages;
  const plan = planDiscussionArchive(messages, null)!;
  assert.equal(plan.from, 0);
  assert.ok(messages.length - plan.to >= DISCUSSION_RECENT_KEEP_MESSAGES);
  const archive = { text: "summary", covered: plan.to, untilId: messages[plan.to - 1].id };
  assert.equal(planDiscussionArchive(messages, archive), null, "Right after a batch nothing more to archive");
  const grown = [...messages, ...Array.from({ length: 10 }, (_, index) => message(200 + index))];
  assert.equal(planDiscussionArchive(grown, archive), null, "A few more turns do not trigger another batch");
  const muchMore = [...messages, ...Array.from({ length: 200 }, (_, index) => message(200 + index))];
  assert.equal(planDiscussionArchive(muchMore, archive)!.from, archive.covered, "The next batch starts where the last stopped");
  assert.ok(DISCUSSION_ARCHIVE_TRIGGER_CHARS > 0);
});

test("请求里共享部分在前：归档摘要和讨论在角色资料之前；不同队友同一轮的请求开头相同", () => {
  const current = room(200);
  const plan = planDiscussionArchive(current.messages, null)!;
  const archive = { text: "earlier: A explained the chain rule", covered: plan.to, untilId: current.messages[plan.to - 1].id };
  const participants = [{ id: A, name: "Ann" }, { id: B, name: "Ben" }];
  const forA = teammateInput("problem", [], current, "next?", undefined, A, { archive, participants, profile: { id: A, version: 1 } as never, state: { level: 1 } as never });
  const forB = teammateInput("problem", [], current, "next?", undefined, B, { archive, participants, profile: { id: B, version: 1 } as never, state: { level: 2 } as never });
  const parsed = JSON.parse(forA);
  assert.deepEqual(Object.keys(parsed).slice(0, 5), ["participants", "originalProblem", "lesson", "archivedDiscussion", "archivedDiscussionMessages"]);
  assert.equal(parsed.discussion.length, current.messages.length - plan.to);
  assert.ok(Object.keys(parsed).indexOf("botProfile") > Object.keys(parsed).indexOf("discussion"));
  assert.ok(commonPrefix(forA, forB) / forA.length > 0.9, "Two speakers in the same round share the start of the request");
  const stale = { ...archive, untilId: "other" };
  assert.equal(JSON.parse(teammateInput("problem", [], current, "next?", undefined, A, { archive: stale })).archivedDiscussion, undefined, "An archive that no longer matches is not used");
});

test("200 条的群聊：同一角色连续两轮请求，开头相同的比例明显提高，请求变小", () => {
  const before = { prefix: [] as number[], size: [] as number[] }, after = { prefix: [] as number[], size: [] as number[] };
  let archive: { text: string; covered: number; untilId: string } | undefined;
  let previousBefore = "", previousAfter = "";
  for (let count = 170; count <= 230; count += 3) {
    const current = room(count, 2_600);
    const plan = planDiscussionArchive(current.messages, archive ?? null);
    if (plan) archive = { text: `summary up to ${plan.to}`, covered: plan.to, untilId: current.messages[plan.to - 1].id };
    const oldInput = teammateInput("problem", [], current, "next?", undefined, A);
    const newInput = teammateInput("problem", [], current, "next?", undefined, A, archive ? { archive } : {});
    if (previousBefore) {
      before.prefix.push(commonPrefix(previousBefore, oldInput) / oldInput.length);
      after.prefix.push(commonPrefix(previousAfter, newInput) / newInput.length);
    }
    before.size.push(oldInput.length); after.size.push(newInput.length);
    previousBefore = oldInput; previousAfter = newInput;
  }
  const mean = (values: number[]) => values.reduce((total, value) => total + value, 0) / values.length;
  assert.ok(mean(after.prefix) > mean(before.prefix) + 0.3, `prefix ${mean(before.prefix).toFixed(2)} -> ${mean(after.prefix).toFixed(2)}`);
  assert.ok(mean(after.size) < mean(before.size) / 3, `size ${Math.round(mean(before.size))} -> ${Math.round(mean(after.size))}`);
});

test("送去归档的内容带上说话人名字", () => {
  const { items, consumed } = archiveInput(room(6).messages, "", id => (id === A ? "Ann" : "Ben"));
  assert.equal(consumed, 6);
  assert.equal(items[1].speaker, "Ann");
  assert.equal(items[0].speaker, undefined, "The learner is the default user speaker");
});
