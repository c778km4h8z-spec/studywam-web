/** The "@name" being typed just before the caret: where its "@" is and what follows it so far. An "@" right after a letter,
 * digit, "_", "." or "/" is part of a word (an e-mail, a path), as in shared/teammateMentions.ts. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0 || (at > 0 && /[a-z0-9_./]/i.test(before[at - 1]))) return null;
  const query = before.slice(at + 1);
  // A space or a line break ends the name being typed (names themselves have no spaces at their start).
  if (/\s/.test(query) || query.length > 24) return null;
  return { start: at, query };
}

/** Who the "@" can name, filtered by what has been typed: the start of the name, case-insensitive. */
export function mentionOptions<T extends { name: string }>(options: readonly T[], query: string): T[] {
  const typed = query.toLowerCase();
  return options.filter(option => option.name.trim() && option.name.toLowerCase().startsWith(typed));
}

/** Replaces the typed "@que" with "@Name " and says where the caret goes. */
export function insertMention(text: string, start: number, caret: number, name: string): { text: string; caret: number } {
  const inserted = `@${name} `;
  return { text: text.slice(0, start) + inserted + text.slice(caret).replace(/^ /, ""), caret: start + inserted.length };
}
