/** 模型在第一轮回复里写的「科目：数学」行（HISTORY_SUBJECT_INSTRUCTION 要求的格式）。 */
export type GeneratedSubject = "math" | "chemistry" | "physics" | "biology" | "general";

export interface ParsedGeneratedSubject {
  subject: GeneratedSubject | null;
  /** 去掉科目行后的正文；没有认出科目时与输入完全相同。 */
  text: string;
}

const SUBJECT_BY_LABEL: Readonly<Record<string, GeneratedSubject>> = Object.freeze({
  "数学": "math",
  "化学": "chemistry",
  "物理": "physics",
  "生物": "biology",
  "其他": "general",
});

const SUBJECT_LINE = /^\s*(?:\*\*)?科目\s*[：:]\s*(.+?)(?:\*\*)?\s*$/;
const TITLE_LINE = /^\s*(?:\*\*)?(?:标题|[Tt]itle)\s*[：:]\s*(.+?)(?:\*\*)?\s*$/;

/**
 * 只认两种位置：最后一行，或紧挨在最后一行「标题：」之前的那一行（中间只隔空行也算）。
 * 正文中间的「科目：」、值不在五个之内的行都不认，正文原样返回。
 */
export function parseGeneratedSubject(value: unknown): ParsedGeneratedSubject {
  const text = String(value || "");
  const lines: { start: number; end: number; content: string }[] = [];
  let start = 0;
  for (const content of text.split("\n")) {
    lines.push({ start, end: start + content.length, content: content.replace(/\r$/, "") });
    start += content.length + 1;
  }
  let last = lines.length - 1;
  while (last >= 0 && !lines[last].content.trim()) last -= 1;
  if (last < 0) return { subject: null, text };
  let index = last;
  if (TITLE_LINE.test(lines[last].content)) {
    index = last - 1;
    while (index >= 0 && !lines[index].content.trim()) index -= 1;
    if (index < 0) return { subject: null, text };
  }
  const match = lines[index].content.match(SUBJECT_LINE);
  if (!match) return { subject: null, text };
  const subject = SUBJECT_BY_LABEL[match[1].trim().replace(/[。.]+$/, "").trim()];
  if (!subject) return { subject: null, text };
  const line = lines[index];
  const rest = text.slice(0, line.start) + text.slice(Math.min(line.end + 1, text.length));
  return { subject, text: index === last ? rest.trimEnd() : rest };
}
