/** A learner's quiet list (docs/MULTIPLAYER_FOLLOWUP_CODEX.md, T4): which of their AIs speak only when @-named. Pure steps over the list. */
export const isQuiet = (quiet: readonly string[], id: string) => quiet.includes(id);
export const toggleQuiet = (quiet: readonly string[], id: string): string[] => quiet.includes(id) ? quiet.filter(item => item !== id) : [...quiet, id];
/** Every one of `mateIds` is quiet (false when there are none). */
export const allQuiet = (quiet: readonly string[], mateIds: readonly string[]) => mateIds.length > 0 && mateIds.every(id => quiet.includes(id));
/** All of `mateIds` quiet, or none of them; anything else in the list (the host's "teacher") stays as it is. */
export const setAllQuiet = (quiet: readonly string[], mateIds: readonly string[], on: boolean): string[] =>
  on ? [...quiet, ...mateIds.filter(id => !quiet.includes(id))] : quiet.filter(id => !mateIds.includes(id));
