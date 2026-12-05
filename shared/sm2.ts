export const MASTERED_INTERVAL_DAYS = 60;

/** Shared SM-2 update for quality 0–5; caller owns validation and persistence. */
export function sm2Update(entry: { easiness: number; repetition: number; interval: number }, quality: number) {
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
