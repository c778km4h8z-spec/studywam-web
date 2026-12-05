import { storedTeacherChoicesFrom, type StoredTeacherChoices, type TeacherChoices } from "../../shared/teacherTools.ts";

/** Which teacher message a tapped option belongs to, and its place in the card. */
export type TeacherChoicePick = { messageId: string; index: number };

/** The choices to store on a finished teacher reply: the card from this turn's `choices` event, nothing chosen yet. */
export function choicesForReply(choices: TeacherChoices | null | undefined): { choices?: StoredTeacherChoices } {
  const stored = choices ? storedTeacherChoicesFrom(choices) : null;
  return stored ? { choices: stored } : {};
}

/**
 * Writes the learner's pick onto the teacher message that offered it (F19 R3). A message without stored choices, an index outside the
 * card, or a card that already has a pick is left as it is (a pick is never changed afterwards).
 */
export function withTeacherChoiceChosen<T>(messages: readonly T[], pick: TeacherChoicePick | null | undefined): T[] {
  if (!pick?.messageId) return messages.slice();
  return messages.map(message => {
    const candidate = message as { id?: unknown; role?: unknown; choices?: unknown };
    if (candidate?.id !== pick.messageId || candidate.role !== "assistant") return message;
    const stored = storedTeacherChoicesFrom(candidate.choices);
    if (!stored || stored.chosen !== undefined || !Number.isInteger(pick.index) || pick.index < 0 || pick.index >= stored.options.length) return message;
    return { ...message, choices: { ...stored, chosen: pick.index } } as T;
  });
}
