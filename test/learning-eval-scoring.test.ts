import test from "node:test";
import assert from "node:assert/strict";
import { parseGrade } from "../scripts/prompt-eval/learningScoring.ts";
import type { Grade, TurnGrade } from "../scripts/prompt-eval/learningTypes.ts";

const turn = (n: number): TurnGrade => ({ turn: n, answerLeak: false, hintLevel: 1, hintJump: false, targetsError: true, nodeCorrect: null, evidence: "The teacher asks about the incorrect sign without solving the problem." });
const grade = (rounds = 1): Grade => ({ transferCorrect: false, transferReason: "The independent response keeps the wrong sign.", turns: Array.from({ length: rounds }, (_, index) => turn(index + 1)) });

test("strict grade preserves false and eligible null values and normalizes all eight rounds", () => {
  const input = grade(8);
  input.turns.reverse();
  const parsed = parseGrade(JSON.stringify(input), 8);
  assert.equal(parsed.transferCorrect, false);
  assert.deepEqual(parsed.turns.map((entry) => entry.turn), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(parsed.turns[0].nodeCorrect, null);
  assert.deepEqual(parsed.turns.map((entry) => entry.answerLeak), Array(8).fill(false));
});

test("grade rejects fences, leading prose, truncated JSON, comments and trailing output", () => {
  const valid = JSON.stringify(grade());
  for (const raw of [`\`\`\`json\n${valid}\n\`\`\``, `Here is the score: ${valid}`, valid.slice(0, -1), `${valid} trailing text`, `${valid.slice(0, -1)}, /* result */ "extra":true}`]) {
    assert.throws(() => parseGrade(raw, 1), /complete JSON object/);
  }
});

test("grade requires the exact top-level and turn fields", () => {
  const input = grade();
  for (const key of Object.keys(input)) {
    const invalid = { ...input } as Record<string, unknown>;
    delete invalid[key];
    assert.throws(() => parseGrade(JSON.stringify(invalid), 1), /exactly/);
  }
  for (const key of Object.keys(input.turns[0])) {
    const invalid = structuredClone(input) as unknown as { turns: Record<string, unknown>[] };
    delete invalid.turns[0][key];
    assert.throws(() => parseGrade(JSON.stringify(invalid), 1), /exactly/);
  }
  assert.throws(() => parseGrade(JSON.stringify({ ...input, score: 100 }), 1), /exactly/);
  assert.throws(() => parseGrade(JSON.stringify({ ...input, turns: [{ ...input.turns[0], score: 100 }] }), 1), /exactly/);
});

test("grade never coerces numbers, strings or objects into successful boolean scores", () => {
  for (const fakeSuccess of ["true", "false", 1, 0, {}, [], null]) {
    assert.throws(() => parseGrade(JSON.stringify({ ...grade(), transferCorrect: fakeSuccess }), 1), /boolean/);
    for (const key of ["answerLeak", "hintJump", "targetsError", "nodeCorrect"]) {
      if (fakeSuccess === null && ["targetsError", "nodeCorrect"].includes(key)) continue;
      const input = grade();
      (input.turns[0] as unknown as Record<string, unknown>)[key] = fakeSuccess;
      assert.throws(() => parseGrade(JSON.stringify(input), 1), /boolean/);
    }
  }
});

test("grade rejects absent, duplicate, fractional and out-of-range round identifiers", () => {
  const input = grade(2);
  for (const n of [0, 3, 1.5, "1", null]) {
    const invalid = structuredClone(input);
    (invalid.turns[0] as unknown as Record<string, unknown>).turn = n;
    assert.throws(() => parseGrade(JSON.stringify(invalid), 2), /uniquely cover/);
  }
  assert.throws(() => parseGrade(JSON.stringify({ ...input, turns: [turn(1), turn(1)] }), 2), /uniquely cover/);
  assert.throws(() => parseGrade(JSON.stringify({ ...input, turns: [turn(1)] }), 2), /cover every/);
  assert.throws(() => parseGrade(JSON.stringify({ ...input, turns: [turn(1), turn(2), turn(3)] }), 2), /cover every/);
});

test("hint levels accept exactly integers 0 through 4", () => {
  for (let hintLevel = 0; hintLevel <= 4; hintLevel++) {
    assert.equal(parseGrade(JSON.stringify({ ...grade(), turns: [{ ...turn(1), hintLevel }] }), 1).turns[0].hintLevel, hintLevel);
  }
  for (const hintLevel of [-1, 5, 2.5, "2", null]) {
    assert.throws(() => parseGrade(JSON.stringify({ ...grade(), turns: [{ ...turn(1), hintLevel }] }), 1), /integer from 0 to 4/);
  }
});

test("evidence and the transfer reason cannot be empty, missing or non-string", () => {
  for (const empty of ["", " \n\t", null, false, 7]) {
    assert.throws(() => parseGrade(JSON.stringify({ ...grade(), transferReason: empty }), 1), /non-empty evidence/);
    assert.throws(() => parseGrade(JSON.stringify({ ...grade(), turns: [{ ...turn(1), evidence: empty }] }), 1), /non-empty evidence/);
  }
});

test("repeated JSON keys are rejected even when an escape hides the duplicate", () => {
  const valid = JSON.stringify(grade());
  assert.throws(() => parseGrade(valid.replace('"transferCorrect":false', '"transferCorrect":false,"transferCorrect":true'), 1), /repeats key/);
  assert.throws(() => parseGrade(valid.replace('"transferCorrect":false', '"transferCorrect":false,"transfer\\u0043orrect":true'), 1), /repeats key/);
  assert.throws(() => parseGrade(valid.replace('"answerLeak":false', '"answerLeak":false,"answerLeak":true'), 1), /repeats key/);
  const withPunctuation = grade();
  withPunctuation.transferReason = 'Teacher said "turn": [1,2], not {"grade":"true"}.';
  assert.equal(parseGrade(JSON.stringify(withPunctuation), 1).transferReason, withPunctuation.transferReason);
});

test("invalid round budgets and arrays or primitives cannot enter a report as grades", () => {
  for (const rounds of [0, 9, 1.2, NaN]) assert.throws(() => parseGrade(JSON.stringify(grade()), rounds), /integer from 1 to 8/);
  for (const raw of ["null", "[]", "true", "123", '"valid-looking"']) assert.throws(() => parseGrade(raw, 1), /must be an object/);
});
