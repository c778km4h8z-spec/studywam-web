import test from "node:test";
import assert from "node:assert/strict";
import { addRosterGroup, addRosterMember, emptyRoster, salvageTeammateRoster, validTeammateRoster } from "../shared/teammateRoster.ts";

const roster = () => {
  let value = emptyRoster();
  for (const name of ["A", "B", "C"]) value = addRosterMember(value, name);
  return addRosterGroup(value, "G", value.members.map(member => member.id), false);
};

test("one invalid teammate no longer empties the roster: the valid ones and their groups are kept", () => {
  const value = roster() as any;
  const [a, b] = value.members;
  value.members[2] = { ...value.members[2], futureField: "from a newer app" };
  value.groups = [{ ...value.groups[0], members: [a.id, b.id] }, { ...value.groups[0], id: "grp-0000beef", members: [value.members[2].id, a.id] }];
  assert.equal(validTeammateRoster(value), false);
  const kept = salvageTeammateRoster(value);
  assert.deepEqual(kept.members.map(member => member.id), [a.id, b.id]);
  assert.equal(kept.groups?.length, 1, "a group whose member was dropped is dropped, the other stays");
  assert.ok(validTeammateRoster(kept));
});

test("unparseable or empty input salvages to an empty valid roster", () => {
  for (const input of [null, "x", [], { members: "nope" }]) assert.ok(validTeammateRoster(salvageTeammateRoster(input)));
});
