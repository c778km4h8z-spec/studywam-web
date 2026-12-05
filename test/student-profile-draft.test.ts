import test from "node:test";
import assert from "node:assert/strict";
import { profileChanges, profileDraft } from "../src/studentPlan/profileDraft.ts";

test("profile editing sends only changed fields, preserving AI ownership of unrelated fields", () => {
  const initial = profileDraft(null);
  assert.deepEqual(profileChanges(initial, { ...initial, goal: "Practice" }), { goal: "Practice" });
  assert.deepEqual(profileChanges(initial, initial), {});
  assert.deepEqual(profileChanges(initial, { ...initial, portraitDisabled: true }), { portraitDisabled: true });
  assert.deepEqual(profileChanges({ ...initial, portraitDisabled: true }, initial), { portraitDisabled: false });
});
