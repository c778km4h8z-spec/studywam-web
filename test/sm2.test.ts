import test from "node:test";
import assert from "node:assert/strict";
import { sm2Update, MASTERED_INTERVAL_DAYS } from "../src/study/sm2.ts";

// Unmodified reference from remote 41ff503 App.tsx, retained only as a migration oracle.
function referenceSm2Update(entry: { easiness: number; repetition: number; interval: number }, quality: number) {
  let { easiness, repetition, interval } = entry;
  if (quality >= 3) {
    if (repetition === 0) interval = 1;
    else if (repetition === 1) interval = 6;
    else interval = Math.round(interval * easiness);
    repetition += 1;
  } else {
    repetition = 0;
    interval = 1;
  }
  easiness = easiness + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02));
  if (easiness < 1.3) easiness = 1.3;
  return { easiness, repetition, interval };
}

test("SM-2 matches the pre-extraction implementation for 288 progress/quality combinations", () => {
  for (const quality of [0,1,2,3,4,5]) for (const repetition of [0,1,2,5])
    for (const interval of [1,6,15]) for (const easiness of [1.3,1.4,2.5,2.8]) {
      const entry = { repetition, interval, easiness };
      assert.deepEqual(sm2Update(entry,quality), referenceSm2Update(entry,quality));
      assert.ok(sm2Update(entry,quality).easiness >= 1.3);
      assert.deepEqual(entry,{ repetition, interval, easiness });
    }
});
test("SM-2 uses the previous repetition and ease for intervals", () => {
  assert.equal(MASTERED_INTERVAL_DAYS,60);
  assert.deepEqual(sm2Update({ repetition:5, interval:15, easiness:1.3 },0),{repetition:0,interval:1,easiness:1.3});
  assert.equal(sm2Update({ repetition:0, interval:15, easiness:2.5 },3).interval,1);
  assert.equal(sm2Update({ repetition:1, interval:15, easiness:2.5 },4).interval,6);
  assert.equal(sm2Update({ repetition:2, interval:15, easiness:2.5 },5).interval,38);
});
