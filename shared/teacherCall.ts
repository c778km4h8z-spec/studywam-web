type Message = { role: string; speaker?: string };

/** The teacher is not asked in again while it spoke within this many recent messages. */
export const TEACHER_COOLDOWN = 6;

/** How many messages ago the teacher last spoke in this chat; undefined when it has not. */
export function sinceTeacher(messages: readonly Message[]): number | undefined {
  for (let at = messages.length - 1; at >= 0; at--) {
    if (messages[at].role === "assistant" && messages[at].speaker === "teacher") return messages.length - 1 - at;
  }
  return undefined;
}

/** A teammate's request for the teacher is granted at most once per round, and not while the teacher spoke recently.
 * The learner's own @teacher is never limited. */
export function teacherMayJoin(messages: readonly Message[], round: readonly string[]): boolean {
  if (round.includes("teacher")) return false;
  const since = sinceTeacher(messages);
  return since === undefined || since >= TEACHER_COOLDOWN;
}
