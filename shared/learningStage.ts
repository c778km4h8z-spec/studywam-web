// A presentation preference, never an age-verification or authorization signal.
// 显示名在 src/copy/account.ts（accountCopy.stages）。
export const LEARNING_STAGES = [
  { key: "primary" },
  { key: "middle" },
  { key: "high" },
  { key: "university" },
] as const;
export type LearningStage = typeof LEARNING_STAGES[number]["key"];

export function normalizeLearningStage(value: unknown): LearningStage | null {
  return LEARNING_STAGES.some((stage) => stage.key === value) ? value as LearningStage : null;
}

export function hasLearningStageChoice(value: unknown): boolean {
  return value === "unspecified" || normalizeLearningStage(value) !== null;
}
