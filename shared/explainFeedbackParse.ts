/**
 * 讲题反馈 JSON 的解析（纯函数）：浏览器的讲题页和服务端的老师技能共用（docs/TEACHER_UNIFY_PLAN.md U5）。
 * 从 src/explain/feedback.ts 原样搬来，逻辑没有改；src/explain/feedback.ts 保留原来的导出名。
 */
export type ExplainFeedbackScore = {
  earned: number;
  total: number;
};

export type ExplainFeedbackBlocks = {
  structured: boolean;
  sourceText: string;
  verdict: string;
  correct: string[];
  missed: string[];
  next: string;
  score: ExplainFeedbackScore | null;
  /** Untrusted model candidates; W08b validates them against the student source. */
  annotationCandidates: unknown[];
  takeaway?: string;
  comparisons?: unknown[];
};

const feedbackKeys = ["verdict", "conclusion", "result", "correct", "correctPoints", "right", "missed", "missing", "missedPoints", "next", "nextStep", "action", "score", "annotations", "takeaway", "comparisons"];

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asTextList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean);
}

function asScore(value: unknown): ExplainFeedbackScore | null {
  if (Array.isArray(value) && value.length >= 2) {
    const earned = Number(value[0]);
    const total = Number(value[1]);
    if (Number.isFinite(earned) && Number.isFinite(total) && total > 0) {
      return { earned, total };
    }
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return { earned: value, total: 4 };
  }

  if (!value || typeof value !== "object") return null;
  const score = value as Record<string, unknown>;
  const earned = Number(score.earned ?? score.correct ?? score.current ?? score.x);
  const total = Number(score.total ?? score.max ?? score.y);
  if (!Number.isFinite(earned) || !Number.isFinite(total) || total <= 0) return null;
  return { earned, total };
}

function jsonCandidate(text: string): string {
  const start = explainFeedbackJsonStart(text);
  if (start < 0) return "";
  let depth = 0; let quoted = false; let escaped = false;
  for (let i = start; i < text.length; i++) {
    const character = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (character === '"') quoted = true;
    else if (character === "{") depth++;
    else if (character === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return "";
}

/** Locate a response object without mistaking a diagram descriptor or ordinary
 * mathematical braces for the feedback envelope. A provider preamble is not
 * part of the JSON grammar, so its quotes must not affect field projection. */
export function explainFeedbackJsonStart(text: string): number {
  let cursor = 0;
  while (cursor < text.length) {
    const object = text.indexOf("{", cursor);
    if (object < 0) return -1;
    const diagram = text.indexOf("<diagram>", cursor);
    if (diagram >= 0 && diagram < object) {
      const end = text.indexOf("</diagram>", diagram + 9);
      if (end < 0) return -1;
      cursor = end + 10;
      continue;
    }
    const tail = text.slice(object);
    if (/^\{\s*$/.test(tail)) return object;
    let depth = 0; let expectsKey = false; let end = object + 1;
    for (let i = object; i < text.length; i++) {
      const character = text[i];
      if (character === '"') {
        const keyStart = i;
        let escaped = false; let closed = false;
        while (++i < text.length) {
          if (escaped) escaped = false;
          else if (text[i] === "\\") escaped = true;
          else if (text[i] === '"') { closed = true; break; }
        }
        if (depth === 1 && expectsKey) {
          if (!closed && feedbackKeys.some(key => key.startsWith(text.slice(keyStart + 1)))) return object;
          if (closed) {
            const afterKey = text.slice(i + 1).trimStart();
            try {
              if ((afterKey.startsWith(":") || afterKey === "") && feedbackKeys.includes(JSON.parse(text.slice(keyStart, i + 1)))) return object;
            }
            catch { /* An invalid key is not a recognizable feedback field. */ }
          }
          expectsKey = false;
        }
      } else if (character === "{" || character === "[") {
        depth++; if (depth === 1) expectsKey = true;
      } else if (character === "}" || character === "]") {
        if (--depth === 0) { end = i + 1; break; }
      } else if (character === "," && depth === 1) expectsKey = true;
    }
    cursor = end;
  }
  return -1;
}

/** Legacy prose remains readable. A completed response that attempted the
 * feedback protocol must not fall back to prose and silently lose its fields. */
export function isInvalidExplainFeedbackFormat(value: unknown): boolean {
  const text = String(value ?? "").trim();
  if (parseExplainFeedback(text).structured) return false;
  const start = explainFeedbackJsonStart(text);
  if (start < 0) return false;
  return !/^\{\s*$/.test(text.slice(start)) || text.replace(/^```(?:json)?\s*/i, "").trim() === "{";
}

export function requireCompletedExplainFeedback(text: string, { chunk = false }: { chunk?: boolean } = {}): string {
  const candidate = jsonCandidate(text);
  if (chunk) {
    try {
      const data = JSON.parse(candidate);
      const fields = ["correct", "missed", "annotations"].filter(key => Object.hasOwn(data, key));
      if (fields.length && fields.every(key => Array.isArray(data[key]))) return candidate;
    } catch { /* The normal rejection below preserves the received source. */ }
  }
  if (!isInvalidExplainFeedbackFormat(text)) return candidate || text;
  throw Object.assign(new Error("invalid_explain_feedback_format"), {
    reason: "invalid_explain_feedback_format", feedbackText: text,
  });
}

function structuredValue(value: unknown, sourceText: string): ExplainFeedbackBlocks | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  const verdict = asText(data.verdict ?? data.conclusion ?? data.result);
  const correct = asTextList(data.correct ?? data.correctPoints ?? data.right);
  const missed = asTextList(data.missed ?? data.missing ?? data.missedPoints);
  const next = asText(data.next ?? data.nextStep ?? data.action);
  const score = asScore(data.score);
  const annotationCandidates = Array.isArray(data.annotations) ? data.annotations : [];

  if (!verdict && correct.length === 0 && missed.length === 0 && !next && !score) return null;
  return {
    structured: true,
    sourceText,
    verdict,
    correct,
    missed,
    next,
    score,
    annotationCandidates,
    ...(Array.isArray(data.comparisons) ? { comparisons: data.comparisons } : {}),
    ...(typeof data.takeaway === "string" && data.takeaway.trim() && Array.from(data.takeaway.trim()).length <= 30 ? { takeaway: data.takeaway.trim() } : {}),
  };
}

export function parseExplainFeedback(value: unknown): ExplainFeedbackBlocks {
  const sourceText = String(value ?? "").trim();
  const candidate = jsonCandidate(sourceText);
  if (candidate) {
    try {
      const parsed = structuredValue(JSON.parse(candidate), sourceText);
      if (parsed) return parsed;
    } catch {
      // 回退到纯文本结论，不让一次格式错误破坏讲题检查页面。
    }
  }

  return {
    structured: false,
    sourceText,
    verdict: sourceText,
    correct: [],
    missed: [],
    next: "",
    score: null,
    annotationCandidates: [],
  };
}

/**
 * 模型给的 UTF-16 范围经常差几位（实测多数批注都对不上），但引文本身逐字正确。
 * 范围正确时直接采用；范围不对而引文在原文里只出现一次时，按引文重新定位；
 * 引文出现多次时仍然只认严格范围，避免把批注挂到另一处相同的文字上。
 */
export function locateQuote(source: string, quote: string, start: number, end: number): { start: number; end: number } | null {
  if (start >= 0 && end > start && end <= source.length && source.slice(start, end) === quote) return { start, end };
  const first = source.indexOf(quote);
  if (first < 0 || source.indexOf(quote, first + 1) >= 0) return null;
  return { start: first, end: first + quote.length };
}
