/**
 * Adapted from Fei2411/DS-Bot v0.2.4 src/client/fold.js (Apache-2.0).
 * StudyWAM keeps the original message and folds only its rendered body. Unlike
 * the upstream Markdown repair, a preview never manufactures closing syntax.
 */
export type MessageFoldLimit = Readonly<{ chars: number; lines: number }>;
export const MESSAGE_FOLD_AT: MessageFoldLimit = { chars: 1500, lines: 25 };
export const MESSAGE_FOLD_HUGE: MessageFoldLimit = { chars: 20_000, lines: Infinity };
const PREVIEW_LINES = 10;
const PREVIEW_CHARS = 600;

function exceedsLines(text: string, max: number): boolean {
  if (!Number.isFinite(max)) return false;
  let lines = 1;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) {
    if (++lines > max) return true;
  }
  return false;
}

/** Back up before a complete grapheme: flags, combining marks and ZWJ emoji count as one. */
function graphemeBoundary(text: string, end: number): number {
  // Older WebViews without Segmenter keep the full body rather than risk splitting emoji.
  if (typeof Intl.Segmenter !== "function") return 0;
  let previous = 0;
  for (const segment of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
    if (segment.index === end) return end;
    if (segment.index > end) return previous;
    previous = segment.index;
  }
  return text.length;
}

function closingAt(text: string, marker: string, from: number): number {
  for (let at = text.indexOf(marker, from); at !== -1; at = text.indexOf(marker, at + 1)) {
    let slashes = 0;
    for (let before = at - 1; before >= 0 && text[before] === "\\"; before--) slashes++;
    if (slashes % 2 === 0) return at;
  }
  return -1;
}

/** A cut inside a code, math or diagram atom moves before that atom, never into it. */
function syntaxBoundary(text: string, end: number): number {
  let at = 0;
  while (at < end) {
    let stop = at;
    const rest = text.slice(at);
    const fence = (at === 0 || text[at - 1] === "\n") ? /^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)/.exec(rest) : null;
    if (fence) {
      const marker = fence[1];
      const close = new RegExp(`^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}[ \\t]*(?:\\r?\\n|$)`, "gm");
      close.lastIndex = at + fence[0].length;
      const match = close.exec(text);
      stop = match ? match.index + match[0].length : text.length;
    } else if (rest.startsWith("<diagram>")) {
      const close = text.indexOf("</diagram>", at + 9);
      stop = close < 0 ? text.length : close + 10;
    } else if (text[at] === "`") {
      const marker = /^`+/.exec(rest)![0];
      const close = text.indexOf(marker, at + marker.length);
      stop = close < 0 ? text.length : close + marker.length;
    } else {
      // Include multiply escaped delimiters accepted by the existing math renderer.
      const math = /^(\\+)([([])/.exec(rest);
      if (math) {
        const marker = math[1] + (math[2] === "(" ? ")" : "]");
        const close = text.indexOf(marker, at + math[0].length);
        stop = close < 0 ? text.length : close + marker.length;
      } else if (text[at] === "\\") {
        at += 2;
        continue;
      } else if (text[at] === "$") {
        const marker = rest.startsWith("$$") ? "$$" : "$";
        const close = closingAt(text, marker, at + marker.length);
        stop = close < 0 ? text.length : close + marker.length;
      }
    }
    if (stop > end) return at;
    at = stop > at ? stop : at + 1;
  }
  return end;
}

/** Exact source prefix, or null when short, blank, or without a useful safe cut. */
export function messageFoldPreview(text: string, limit: MessageFoldLimit = MESSAGE_FOLD_AT): string | null {
  if ((text.length <= limit.chars && !exceedsLines(text, limit.lines)) || !text.trim()) return null;
  // Blank opening lines do not consume the ten visible preview lines. Keep their
  // original offsets so stored diagram positions still point at the same text.
  const leading = /^(?:[^\S\n]*\n)+/.exec(text)?.[0].length ?? 0;
  const body = text.slice(leading);
  let head = body.split("\n", PREVIEW_LINES).join("\n");
  if (head.length > PREVIEW_CHARS) {
    const lineEnd = head.lastIndexOf("\n", PREVIEW_CHARS);
    head = head.slice(0, lineEnd > 0 ? lineEnd : PREVIEW_CHARS);
  }
  const end = graphemeBoundary(text, syntaxBoundary(text, leading + head.length));
  const preview = text.slice(0, end);
  return preview.trim() && end < text.length ? preview : null;
}
