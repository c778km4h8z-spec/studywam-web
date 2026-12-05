import { INLINE_RENAME_MAX_LENGTH, normalizeInlineRenameValue } from "../ui/inlineRename.ts";
import { wrongBookCopy } from "../copy/wrongBook.ts";
import { storedProblemText } from "../study/questionLabel.ts";

export const WRONG_BOOK_TITLE_MAX_LENGTH = INLINE_RENAME_MAX_LENGTH;

export function normalizeWrongBookTitle(value: unknown) {
  return normalizeInlineRenameValue(value, WRONG_BOOK_TITLE_MAX_LENGTH);
}

export function fallbackWrongBookTitle(problem: unknown) {
  const normalized = String(problem ?? "").replace(/\s+/g, " ").trim();
  if (!normalized) return wrongBookCopy.untitled;
  const characters = Array.from(normalized);
  if (characters.length <= WRONG_BOOK_TITLE_MAX_LENGTH) return characters.join("");
  return `${characters.slice(0, WRONG_BOOK_TITLE_MAX_LENGTH - 1).join("")}…`;
}

export function wrongBookTitleFor(entry: { title?: unknown; problem?: unknown } | null | undefined) {
  return normalizeWrongBookTitle(entry?.title) || fallbackWrongBookTitle(storedProblemText(entry?.problem));
}

export function wrongBookProblemNeedsPreview(entry: { title?: unknown; problem?: unknown } | null | undefined) {
  const problem = storedProblemText(entry?.problem);
  return Boolean(problem) && normalizeWrongBookTitle(problem) !== wrongBookTitleFor(entry);
}
