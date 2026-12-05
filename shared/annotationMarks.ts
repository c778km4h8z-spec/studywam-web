/**
 * 老师批改（D1）的回复协议：老师在回复开头写一段 `study-marks` 代码块列出这一轮的批改，
 * 正文每一段以 `[[mark:N]]` 开头，对应纸上第 N 处。页面据此「讲到哪一段才画哪一处」。
 *
 * 为什么不用工具调用：工具调用要多一次模型往返；代码块随正文流式到达，且在正文之前，
 * 所以整轮批改在第一个字出现前就已知，落位可以一次排好，边讲边画时不跳动。
 *
 * 规则（docs/POLISH_2026-10-31_PLAN.md §6）：
 * - 一轮最多 4 处，最多 1 处「最要紧」（main）。
 * - 颜色不由模型决定，由 verdict 推出：wrong / missing → 红（zhu），right → 蓝（pen）。
 * - 每处必须能在学生原文里唯一定位（同 locateQuote）；定位不到的那一处丢弃，其余照常。
 * - 代码块整体格式坏了 → 这一轮没有批改，正文照常显示（不整轮失败）。
 */
import { locateQuote } from "./explainFeedbackParse.ts";

export const MARKS_FENCE = "study-marks";
export const MAX_MARKS = 4;
export const MAX_QUOTE_CHARS = 60;
export const MAX_INSERT_CHARS = 20;

export const MARK_KINDS = ["cross", "tick", "circle", "underline", "wavy", "caret"] as const;
export type MarkKind = typeof MARK_KINDS[number];
export const MARK_VERDICTS = ["wrong", "missing", "right"] as const;
export type MarkVerdict = typeof MARK_VERDICTS[number];
export type MarkTone = "zhu" | "pen";
/** 记进学习记录的方式：卡点 + 复习 / 进步 / 不记（连带错不重复记卡点）。 */
export type MarkEffect = "stuck" | "progress" | "none";

export type StudentMark = {
  id: number;
  kind: MarkKind;
  verdict: MarkVerdict;
  tone: MarkTone;
  main: boolean;
  /** 学生原文里被批的那段（插入符时是插入点旁边的那段）。 */
  quote: string;
  /** 在学生原文里的 UTF-16 起止偏移，end 不含。 */
  start: number;
  end: number;
  /** 插入符：插在 quote 之前还是之后。 */
  at?: "start" | "end";
  /** 插入符：补写的字。 */
  insert?: string;
  /** 前面的错误带出来的连带错：仍画红，但不重复记卡点。 */
  chained?: boolean;
};

/**
 * D1-4：学生对某一处的回应写在消息开头——`[[fix:N]] 改好的说法`（订正第 N 处）、`[[dispute:N]] 理由`（不同意第 N 处）。
 * 老师重看后在回复的代码块里写 `"resolve":[{"of":N,"result":...}]`：订正对了 fixed、老师判错了 retracted、维持原判 stands。
 * 只靠文字表达，不新增消息字段：不改云端白名单，旧版客户端不受影响。
 */
export const MARK_RESOLUTIONS = ["fixed", "retracted", "stands"] as const;
export type MarkResolution = typeof MARK_RESOLUTIONS[number];
export type MarkResolve = { of: number; result: MarkResolution };
export type LearnerAction = { kind: "fix" | "dispute"; id: number; body: string };
const LEARNER_ACTION = /^\s*\[\[(fix|dispute):(\d)\]\][ \t]*/;

export function parseLearnerAction(text: unknown): LearnerAction | null {
  if (typeof text !== "string") return null;
  const m = LEARNER_ACTION.exec(text);
  return m ? { kind: m[1] as LearnerAction["kind"], id: Number(m[2]), body: text.slice(m[0].length).trim() } : null;
}
export const learnerActionText = (kind: LearnerAction["kind"], id: number, body: string): string => `[[${kind}:${id}]] ${body.trim()}`.trimEnd();
/** 哪种回应允许哪种结论：订正只能 fixed / stands，不同意只能 retracted / stands。 */
export const resolutionFits = (action: LearnerAction["kind"], result: MarkResolution): boolean =>
  result === "stands" || (action === "fix" ? result === "fixed" : result === "retracted");

export type MarksParseResult = {
  marks: StudentMark[];
  /** 老师对上一轮某处批改的重看结论（只在回应 [[fix:N]] / [[dispute:N]] 的回复里有）。 */
  resolve?: MarkResolve[];
  rejected: { index: number; reason: MarkRejectReason }[];
  /** 代码块存在但整体无法解析。 */
  malformed: boolean;
};

export type MarkRejectReason =
  | "not_object" | "bad_id" | "duplicate_id" | "bad_kind" | "bad_verdict" | "kind_verdict_mismatch"
  | "bad_quote" | "quote_not_found" | "bad_insert" | "extra_main" | "too_many" | "duplicate_target";

const KIND_VERDICTS: Record<MarkKind, readonly MarkVerdict[]> = {
  cross: ["wrong"],
  tick: ["right"],
  circle: ["wrong", "right"],
  underline: ["wrong", "right"],
  wavy: ["wrong"],
  caret: ["missing"],
};

export const toneOf = (verdict: MarkVerdict): MarkTone => (verdict === "right" ? "pen" : "zhu");

export function markEffect(mark: Pick<StudentMark, "verdict" | "chained">): MarkEffect {
  if (mark.verdict === "right") return "progress";
  return mark.chained ? "none" : "stuck";
}

/** 插入符在学生原文里的位置（UTF-16 偏移）。非插入符返回 null。 */
export function caretOffset(mark: StudentMark): number | null {
  if (mark.kind !== "caret") return null;
  return mark.at === "start" ? mark.start : mark.end;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const charCount = (text: string) => Array.from(text).length;

/** 校验模型给出的批改清单（已解析的 JSON）。逐条校验，坏的那条丢弃并记原因。 */
export function validateMarks(raw: unknown, studentText: string): MarksParseResult {
  const result: MarksParseResult = { marks: [], rejected: [], malformed: false };
  const list = isRecord(raw) && Array.isArray(raw.marks) ? raw.marks : Array.isArray(raw) ? raw : null;
  if (!list) return { ...result, malformed: true };
  const ids = new Set<number>();
  const targets = new Set<string>();
  let hasMain = false;
  list.forEach((item, index) => {
    const reject = (reason: MarkRejectReason) => { result.rejected.push({ index, reason }); };
    if (result.marks.length >= MAX_MARKS) return reject("too_many");
    if (!isRecord(item)) return reject("not_object");
    const id = item.id;
    if (typeof id !== "number" || !Number.isInteger(id) || id < 1 || id > 9) return reject("bad_id");
    if (ids.has(id)) return reject("duplicate_id");
    const kind = item.kind;
    if (typeof kind !== "string" || !(MARK_KINDS as readonly string[]).includes(kind)) return reject("bad_kind");
    const verdict = item.verdict;
    if (typeof verdict !== "string" || !(MARK_VERDICTS as readonly string[]).includes(verdict)) return reject("bad_verdict");
    if (!KIND_VERDICTS[kind as MarkKind].includes(verdict as MarkVerdict)) return reject("kind_verdict_mismatch");
    const quote = item.quote;
    if (typeof quote !== "string" || !quote.trim() || charCount(quote) > MAX_QUOTE_CHARS) return reject("bad_quote");
    const start = typeof item.start === "number" ? item.start : -1;
    const end = typeof item.end === "number" ? item.end : -1;
    const located = locateQuote(studentText, quote, start, end);
    if (!located) return reject("quote_not_found");
    let insert: string | undefined;
    let at: "start" | "end" | undefined;
    if (kind === "caret") {
      if (typeof item.insert !== "string" || !item.insert.trim() || charCount(item.insert.trim()) > MAX_INSERT_CHARS) return reject("bad_insert");
      insert = item.insert.trim();
      at = item.at === "start" ? "start" : "end";
    }
    const target = `${kind}:${located.start}:${located.end}:${at ?? ""}`;
    if (targets.has(target)) return reject("duplicate_target");
    let main = item.main === true;
    if (main && hasMain) return reject("extra_main");
    if (main) hasMain = true;
    ids.add(id);
    targets.add(target);
    const mark: StudentMark = { id, kind: kind as MarkKind, verdict: verdict as MarkVerdict, tone: toneOf(verdict as MarkVerdict), main, quote, start: located.start, end: located.end };
    if (insert !== undefined) { mark.insert = insert; mark.at = at; }
    if (item.chained === true && verdict !== "right") mark.chained = true;
    result.marks.push(mark);
  });
  return result;
}

export type MarkedReply = {
  /** 代码块的 JSON 原文；还没出现时为 null。 */
  fence: string | null;
  /** 代码块是否已经闭合（流式中可能还没到结尾）。 */
  fenceClosed: boolean;
  /** 去掉代码块后的正文，按段切开；ref 是该段对应的批改编号。 */
  paragraphs: { ref: number | null; text: string }[];
};

const FENCE_OPEN = /^\s*```study-marks[ \t]*\r?\n/;
const REF = /^\s*\[\[mark:(\d)\]\]\s*/;

/**
 * 把（可能还在流式中的）老师回复拆成：批改代码块 + 按段落的正文。
 * 代码块只认回复最开头的那一个；没闭合时正文为空（不把半截 JSON 显示给学生）。
 */
export function splitMarkedReply(text: string): MarkedReply {
  let body = text;
  let fence: string | null = null;
  let fenceClosed = false;
  const open = FENCE_OPEN.exec(text);
  if (open) {
    const rest = text.slice(open[0].length);
    const close = rest.search(/(^|\n)```[ \t]*(\r?\n|$)/);
    if (close < 0) return { fence: rest, fenceClosed: false, paragraphs: [] };
    fence = rest.slice(0, close).trim();
    fenceClosed = true;
    const afterClose = rest.slice(close).replace(/^\n?```[ \t]*\r?\n?/, "");
    body = afterClose;
  }
  const paragraphs = body.split(/\n\s*\n/).map(chunk => chunk.replace(/^\n+|\s+$/g, "")).filter(Boolean).map(chunk => {
    const m = REF.exec(chunk);
    return m ? { ref: Number(m[1]), text: chunk.slice(m[0].length) } : { ref: null, text: chunk };
  });
  return { fence, fenceClosed, paragraphs };
}

function validateResolve(raw: unknown): MarkResolve[] {
  const list = isRecord(raw) && Array.isArray(raw.resolve) ? raw.resolve : [];
  const seen = new Set<number>();
  const out: MarkResolve[] = [];
  for (const item of list.slice(0, MAX_MARKS)) {
    if (!isRecord(item) || typeof item.of !== "number" || !Number.isInteger(item.of) || item.of < 1 || item.of > 9 || seen.has(item.of)) continue;
    if (typeof item.result !== "string" || !(MARK_RESOLUTIONS as readonly string[]).includes(item.result)) continue;
    seen.add(item.of); out.push({ of: item.of, result: item.result as MarkResolution });
  }
  return out;
}

/** 解析整条回复：拆段 + 校验批改；只保留正文里真的讲到的那几处（没讲到的标记不画）。 */
export function parseMarkedReply(text: string, studentText: string): MarksParseResult & { paragraphs: MarkedReply["paragraphs"] } {
  const split = splitMarkedReply(text);
  // 没有代码块，或流式中还没闭合：这一轮暂无批改（不算格式错误）。
  if (!split.fence || !split.fenceClosed) return { marks: [], rejected: [], malformed: false, paragraphs: split.paragraphs };
  let raw: unknown;
  try { raw = JSON.parse(split.fence); } catch { return { marks: [], rejected: [], malformed: true, paragraphs: split.paragraphs }; }
  const result = validateMarks(isRecord(raw) && !Array.isArray(raw.marks) && Array.isArray(raw.resolve) ? { ...raw, marks: [] } : raw, studentText);
  const resolve = validateResolve(raw);
  const referenced = new Set(split.paragraphs.map(p => p.ref).filter((ref): ref is number => ref !== null));
  const marks = result.marks.filter(mark => referenced.has(mark.id));
  const known = new Set(marks.map(mark => mark.id));
  // 正文里引用了不存在的编号：保留文字，去掉编号，避免出现指向空处的编号。
  const paragraphs = split.paragraphs.map(p => (p.ref !== null && !known.has(p.ref) ? { ref: null, text: p.text } : p));
  return { ...result, marks, paragraphs, ...(resolve.length ? { resolve } : {}) };
}

/** 给标题、摘要、记忆等「只要文字」的地方：去掉批改代码块与段首编号，其余原样。没有批改的回复原样返回。 */
export function plainMarkedReply(text: string): string {
  if (!FENCE_OPEN.test(text)) return text;
  return splitMarkedReply(text).paragraphs.map(p => p.text).join("\n\n");
}
