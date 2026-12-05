/**
 * Ported from c778km4h8z-spec/answer-paper-mcp (MIT).
 * Ink model / white eraser: Bin-H-17/passpaper (MIT), https://github.com/Bin-H-17/passpaper
 * PNG handoff inspiration: surfndev/petroglyphs-mcp (MIT), https://github.com/surfndev/petroglyphs-mcp
 * Page-image inspiration: openninoor/noteful-mcp (MIT), https://github.com/openninoor/noteful-mcp
 * No MCP service or grading bridge is included.
 */
/**
 * Handwriting stroke list.
 *
 * Shape adapted from PassPaper (MIT), which stores each mark as points plus
 * width and an eraser flag, and paints eraser marks in white:
 * https://github.com/Bin-H-17/passpaper
 *
 * The page-image idea (the agent reads handwriting from a PNG of the page)
 * is the one used by noteful-mcp. This pad does not read or write Noteful files.
 */

export const PEN_WIDTH = 3;
export const ERASER_WIDTH = 28;

/** PassPaper caps the snapshot's long edge at 1568px. */
export const EXPORT_MAX_EDGE = 1568;

export const LIMITS = {
  maxStrokes: 400,
  maxPoints: 8_000,
  maxImageChars: 6_000_000,
  maxEdge: 4_096,
} as const;

export type InkPoint = {
  x: number;
  y: number;
};

export type InkStroke = {
  points: InkPoint[];
  width: number;
  eraser: boolean;
};
