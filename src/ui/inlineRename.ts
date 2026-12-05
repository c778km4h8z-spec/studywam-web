export const INLINE_RENAME_MAX_LENGTH = 24;

export function normalizeInlineRenameValue(value: unknown, maxLength = INLINE_RENAME_MAX_LENGTH) {
  return Array.from(String(value ?? "").replace(/\s+/g, " ").trim())
    .slice(0, maxLength)
    .join("");
}
