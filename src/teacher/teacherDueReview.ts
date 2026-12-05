/** The blank teacher page says today's review count only when the learner can start it and nothing else is on screen. */
export function showTeacherDueReview(input: {
  count: number;
  canReview: boolean;
  redo: boolean;
  reviewing: boolean;
  restoring: boolean;
}): boolean {
  return input.canReview && input.count > 0 && !input.redo && !input.reviewing && !input.restoring;
}

/**
 * “摊在桌上的”：老师已经在页面上说了今天要复习（上面的 showTeacherDueReview 为真）时，
 * 桌上不再放第二张复习卡；没有到期复习或复习被锁时，桌面照旧。
 */
export function deskLayout(input: { hasLastStopped: boolean; dueCount: number; teacherPromptShown: boolean }): { desk: boolean; reviewNote: boolean } {
  const reviewNote = !input.teacherPromptShown;
  return { desk: input.hasLastStopped || (reviewNote && input.dueCount > 0), reviewNote };
}
