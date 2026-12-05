const TRANSCRIPT_PATTERN = /<题目原文(?:\s+图形="(有|无)")?>([\s\S]*?)<\/题目原文>\s*/;

/** Legacy transcription metadata; absence conservatively keeps image evidence. */
export function parseProblemTranscript(text: unknown): { text: string; transcript: string; hasFigure: boolean } {
  const raw = String(text || "");
  const match = raw.match(TRANSCRIPT_PATTERN);
  if (!match) return { text: raw, transcript: "", hasFigure: true };
  return {
    text: raw.replace(TRANSCRIPT_PATTERN, "").trimStart(),
    transcript: (match[2] || "").trim(),
    hasFigure: match[1] !== "无",
  };
}
