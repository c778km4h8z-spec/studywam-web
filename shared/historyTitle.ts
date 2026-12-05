import { stripNodeEvaluationText } from "./nodeEvaluationText.ts";

/** Existing history title rules, shared with the teaching answer boundary. */
export const HISTORY_TITLE_MAX_WIDTH = 20;
export const HISTORY_TITLE_MAX_LENGTH = HISTORY_TITLE_MAX_WIDTH;

const WIDE_CHARACTER = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u;
const characterWidth = (character: string) => (WIDE_CHARACTER.test(character) ? 2 : 1);

export function takeHistoryTitleWidth(characters: string[], maxWidth: number): { text: string; truncated: boolean } {
  let width = 0;
  for (let index = 0; index < characters.length; index += 1) {
    width += characterWidth(characters[index]);
    if (width > maxWidth) {
      const text = characters.slice(0, index).join("");
      const cut = /[A-Za-z]$/.test(text) && /[A-Za-z]/.test(characters[index]) ? text.lastIndexOf(" ") : -1;
      return { text: cut > 0 ? text.slice(0, cut) : text, truncated: true };
    }
  }
  return { text: characters.join(""), truncated: false };
}

export interface ParsedHistoryTitle { text: string; title: string }

export function normalizeHistoryTitle(value: unknown): string {
  const normalized = String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\s*[<「『"“‘]+/, "")
    .replace(/[>」』"”’]+\s*$/, "")
    .replace(/[。.!！?？]+$/, "")
    .trim();
  return takeHistoryTitleWidth(Array.from(normalized), HISTORY_TITLE_MAX_WIDTH).text.trim();
}

/** Keep the legacy title parser, including the guard for unfinished metadata. */
export function parseGeneratedHistoryTitle(value: unknown): ParsedHistoryTitle {
  const text = String(value || "");
  const pattern = /(?:^|\n)\s*(?:\*\*)?(?:标题|[Tt]itle)\s*[：:]\s*(.+?)(?:\*\*)?\s*$/;
  const match = text.match(pattern);
  if (!match) return { text, title: "" };
  if (stripNodeEvaluationText(text).match(pattern)?.[1] !== match[1]) return { text, title: "" };
  const title = normalizeHistoryTitle(match[1]);
  if (!title) return { text, title: "" };
  const visibleText = text.slice(0, match.index).trimEnd();
  return { text: visibleText || text, title };
}
