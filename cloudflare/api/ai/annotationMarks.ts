/**
 * D1-2：老师在学生作业上批改（docs/POLISH_2026-10-31_PLAN.md §6、§6.1）。
 * 协议在 shared/annotationMarks.ts；这里只有两件事：
 * 1. 写进老师提示词的规则（英文；固定策略，放在学生数据之前，不破坏前缀缓存）。
 * 2. 回复写完后用学生原文校验一遍，被丢弃的条目只记日志，不改模型原文——页面渲染时会再校验一次。
 *
 * 用户 2026-11-01：「不要每次都把学生原话批改了，有时候不必要，有时候需要」→ 规则第一句就是默认不批。
 * 开关 STUDY_ANNOTATION_MARKS_ENABLED（只认 "1"，默认关）。关着时模型不会写批改；
 * 页面无论开关如何都会去掉批改代码块（D1-3），所以先开服务端也不会把 JSON 露给学生。
 */
import { parseMarkedReply, MAX_INSERT_CHARS, MAX_MARKS, MAX_QUOTE_CHARS, MARKS_FENCE } from "../../../shared/annotationMarks.ts";
import { teacherToolsApplyToMode } from "../../../shared/teacherTools.ts";

const FENCE = "```";

export const ANNOTATION_MARKS_RULES = [
  "## Marking the learner's work (internal page format: never mention it, never explain it)",
  "Most turns get no marks. Mark only when the learner's latest message contains their own working, answer or explanation AND there is something specific worth pointing out: a wrong step, a missing step, or a key step done right that is worth reinforcing.",
  "Never mark: small talk, a question, a short reply such as \"ok\", \"got it\" or \"I don't know\", a newly pasted problem, or a message with only images. If the work is fully correct and nothing needs emphasis, do not mark; just keep teaching.",
  "When you mark:",
  `- Begin the reply with exactly one fenced block, before any other text (right after the node-evaluation line if you write one), then a blank line:`,
  `${FENCE}${MARKS_FENCE}`,
  `{"marks":[{"id":1,"kind":"cross","verdict":"wrong","main":true,"quote":"<exact words from the learner>"}]}`,
  FENCE,
  `- At most ${MAX_MARKS} marks. At most one has "main": true: the single most important point. Give it id 1 and explain it most fully.`,
  `- "quote": copy a short stretch (at most ${MAX_QUOTE_CHARS} characters) character for character from the learner's latest message. It must occur only once there. Never quote an image, an earlier message or your own words.`,
  "- \"kind\" and \"verdict\": cross = wrong; tick = right; circle = wrong or right (a key word or number); underline = wrong or right (a phrase); wavy = wrong (imprecise, worth rethinking); caret = missing (something left out).",
  `- caret also needs "insert" (what to add, at most ${MAX_INSERT_CHARS} characters) and "at": "start" or "end" (insert before or after the quote).`,
  "- \"chained\": true for an error that only follows from an earlier marked error.",
  "- After the block, write the reply as paragraphs separated by a blank line. A paragraph about a mark begins with [[mark:N]] and talks about that mark only. Cover every mark once, in id order. Other paragraphs start normally.",
  "- Marks support your teaching; they do not replace it. Do not use a mark or an insert to hand over the final answer when the learner should still work it out. All other rules still apply.",
  "Responses to a mark: a learner message may begin with [[fix:N]] (the learner's rewrite of mark N from your last marked reply) or [[dispute:N]] (the learner disagrees with mark N, maybe with a reason). Re-check that point honestly. Then begin your reply with the fenced block holding \"resolve\" (\"marks\" may be an empty list):",
  `${FENCE}${MARKS_FENCE}`,
  `{"marks":[],"resolve":[{"of":1,"result":"fixed"}]}`,
  FENCE,
  "- For [[fix:N]]: \"fixed\" if the rewrite is now right (say so briefly), otherwise \"stands\" and give one more hint, not the answer.",
  "- For [[dispute:N]]: \"retracted\" if your mark was wrong (admit it plainly and correct yourself), otherwise \"stands\" and explain why, kindly.",
].join("\n");

export const annotationMarksEnabled = (env: { STUDY_ANNOTATION_MARKS_ENABLED?: unknown } | null | undefined): boolean =>
  env?.STUDY_ANNOTATION_MARKS_ENABLED === "1";

/** 只给独自辅导的老师（含队友页里的老师）在做题与聊天的正常回合用；同学、讲题页、识题、批量找错都不批。 */
export function annotationMarksApply({ enabled, teammate, teacherTurn, phase, mode }: {
  enabled: boolean; teammate: boolean; teacherTurn: boolean; phase: unknown; mode: unknown;
}): boolean {
  return enabled && (!teammate || teacherTurn) && phase === "default" && teacherToolsApplyToMode(mode);
}

type Block = { type?: unknown; text?: unknown };
const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? (content as Block[]).filter(b => b?.type === "text" && typeof b.text === "string").map(b => b.text as string).join("") : "";

/** 学生最新那条消息的文字（批改的引文只能来自这一条）。 */
export function latestLearnerText(messages: unknown): string {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as { role?: unknown; content?: unknown };
    if (message?.role === "user") return textOf(message.content);
  }
  return "";
}

export type MarksAudit = { marks: number; rejected: string[]; malformed: boolean } | null;

/** 回复写完后的校验：没有批改返回 null；有问题时记一条日志（只有原因和数量，不记学生原文）。 */
export function auditAnnotationMarks(replyText: unknown, messages: unknown, log: (event: string, detail: unknown) => void = console.info): MarksAudit {
  const text = textOf(replyText);
  if (!text.trimStart().startsWith(FENCE + MARKS_FENCE) && !/\n```study-marks/.test(text.slice(0, 400))) return null;
  const parsed = parseMarkedReply(text.replace(/^<node-evaluation>[\s\S]*?<\/node-evaluation>\s*/, ""), latestLearnerText(messages));
  const audit = { marks: parsed.marks.length, rejected: parsed.rejected.map(r => r.reason), malformed: parsed.malformed };
  if (audit.malformed || audit.rejected.length) log("annotation_marks_rejected", audit);
  return audit;
}
