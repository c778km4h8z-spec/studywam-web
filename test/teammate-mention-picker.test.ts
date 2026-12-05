import test from "node:test";
import assert from "node:assert/strict";
import { insertMention, mentionOptions, mentionQuery } from "../src/teammates/mentionQuery.ts";
import { mentionedTeammates } from "../shared/teammateMentions.ts";

test("typing @ opens the picker; a space, an e-mail or a path does not", () => {
  assert.deepEqual(mentionQuery("@", 1), { start: 0, query: "" });
  assert.deepEqual(mentionQuery("你看 @An", 6), { start: 3, query: "An" });
  assert.deepEqual(mentionQuery("问一下@老", 5), { start: 3, query: "老" });
  assert.equal(mentionQuery("@Annie 你好", 9), null);
  assert.equal(mentionQuery("me@mail.com", 3), null);
  assert.equal(mentionQuery("no at sign", 4), null);
});

test("options filter by the start of the name, any case", () => {
  const people = [{ id: "a", name: "Annie" }, { id: "t", name: "Thomas" }, { id: "teacher", name: "老师" }];
  assert.deepEqual(mentionOptions(people, "").map(p => p.id), ["a", "t", "teacher"]);
  assert.deepEqual(mentionOptions(people, "an").map(p => p.id), ["a"]);
  assert.deepEqual(mentionOptions(people, "老").map(p => p.id), ["teacher"]);
});

test("picking a name writes @Name and a space, which then addresses that teammate", () => {
  const picked = insertMention("你看 @an后面", 3, 6, "Annie");
  assert.deepEqual(picked, { text: "你看 @Annie 后面", caret: 10 });
  assert.deepEqual(insertMention("@", 0, 1, "Thomas"), { text: "@Thomas ", caret: 8 });
  assert.deepEqual(mentionedTeammates(picked.text, { "mate-1": "Annie" } as never).ids, ["mate-1"]);
});
