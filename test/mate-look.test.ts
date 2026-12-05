import test from "node:test";
import assert from "node:assert/strict";
import { HAIR_BY_GENDER, MATE_LOOK_CHOICES, TEACHER_LOOK, mateLook } from "../src/teammates/mateLook.ts";

test("a teammate's face follows from its id: stable, varied, within the drawn parts; the teacher's is fixed", () => {
  assert.deepEqual(mateLook("mate-0a1b2c3d"), mateLook("mate-0a1b2c3d"), "The same on every device and every render");
  assert.deepEqual(mateLook("teacher"), TEACHER_LOOK);
  const ids = Array.from({ length: 200 }, (_, n) => `mate-${n.toString(16).padStart(8, "0")}`);
  const boys = ids.map(id => mateLook(id, "male")), girls = ids.map(id => mateLook(id, "female"));
  assert.ok(boys.every(look => (HAIR_BY_GENDER.male as readonly number[]).includes(look.hair)), "Boys get boys' hair styles");
  assert.ok(girls.every(look => (HAIR_BY_GENDER.female as readonly number[]).includes(look.hair)), "Girls get girls' hair styles");
  assert.deepEqual({ ...boys[7], hair: 0 }, { ...girls[7], hair: 0 }, "Gender changes only the hair");
  const looks = [...boys, ...girls];
  for (const look of looks) for (const [part, count] of Object.entries(MATE_LOOK_CHOICES)) {
    const value = look[part as keyof typeof look];
    assert.ok(Number.isInteger(value) && value >= 0 && value < count, `${part} ${value}`);
  }
  for (const part of Object.keys(MATE_LOOK_CHOICES)) assert.equal(new Set(looks.map(look => look[part as keyof typeof look])).size, MATE_LOOK_CHOICES[part as keyof typeof MATE_LOOK_CHOICES], `Every ${part} occurs`);
  assert.ok(new Set(boys.map(look => JSON.stringify(look))).size > 120, "Neighbouring ids rarely look alike");
});
