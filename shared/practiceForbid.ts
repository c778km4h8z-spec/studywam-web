/**
 * 练习题答案 → 图上不能出现的标签（DIAGRAM_PLAN §5.3，见 docs/PRACTICE_ANSWER_FORBID_PLAN.md）。
 *
 * 只取「完整写法」：答案整串、按中文标点切开的分句、坐标对、「x = 值」等式。
 * 每一项都必须含数字——答案「A」「向左」这类不含数字的内容会误删大量标签，不处理。
 * 不单独禁数字，否则函数式里的系数也会被删掉。
 */
export const MAX_DIAGRAM_FORBID = 12;
export const MAX_DIAGRAM_FORBID_LENGTH = 40;

/** 去掉 LaTeX 外壳，换成图里标签常用的纯文本写法。 */
function plainAnswer(answer: string): string {
  return answer
    .replace(/\$+/g, "")
    .replace(/\\(?:left|right|displaystyle)\b/g, "")
    .replace(/\\[,;:! ]/g, " ")
    .replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, "$1/$2")
    .replace(/\\sqrt\{([^{}]*)\}/g, "√$1")
    .replace(/\\(?:cdot|times)\b/g, "×")
    .replace(/\\pi\b/g, "π")
    .replace(/\\(?:le|leq)\b/g, "≤")
    .replace(/\\(?:ge|geq)\b/g, "≥")
    .replace(/[{}]/g, "")
    .replace(/[^\S\n]+/g, " ")
    .trim();
}

const DECIMAL = String.raw`(?:\d+(?:\.\d+)?|\.\d+)`;
const MAGNITUDE = String.raw`(?:(?:${DECIMAL}\s*)?√\s*${DECIMAL}|${DECIMAL})`;
const NUMBER = String.raw`[+−-]?\s*${MAGNITUDE}(?:\s*\/\s*[+−-]?\s*${MAGNITUDE})?`;
const BARE_SCALAR = new RegExp(String.raw`^${NUMBER}$`);
const COORDINATE = new RegExp(String.raw`[（(]\s*${NUMBER}\s*[,，]\s*${NUMBER}\s*[)）]`, "g");
const EQUATION = new RegExp(String.raw`(?<![A-Za-z0-9_₀-₉])[A-Za-z](?:_\d+|[₀-₉]+)?\s*=\s*${NUMBER}(?![A-Za-z0-9_₀-₉]|\s*(?:[0-9/√^*+−-]|\.\s*[0-9]))`, "g");

/** Keep commas inside coordinates or other bracketed answer forms. */
function answerClauses(answer: string): string[] {
  const clauses: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < answer.length; i++) {
    const char = answer[i];
    if (/[（(\[]/.test(char)) depth++;
    else if (/[）)\]]/.test(char)) depth = Math.max(0, depth - 1);
    else if (depth === 0 && /[，；。;\n]/.test(char)) {
      clauses.push(answer.slice(start, i));
      start = i + 1;
    }
  }
  clauses.push(answer.slice(start));
  return clauses;
}

function isBareScalar(label: string): boolean {
  const compact = label.replace(/[()（）\s]/g, "").replace(/[−–—]/g, "-")
    .replace(/[\u3002.!?\uFF01\uFF1F]+$/g, "");
  return BARE_SCALAR.test(compact);
}

/** 有效的禁用标签列表：字符串、去空白后非空、不超长，最多 12 项。云同步与服务端用它校验。 */
export function isDiagramForbidList(value: unknown): value is string[] {
  return Array.isArray(value)
    && value.length <= MAX_DIAGRAM_FORBID
    && Array.from(value).every((item) => {
      if (typeof item !== "string") return false;
      const length = item.trim().length;
      return length > 0 && length <= MAX_DIAGRAM_FORBID_LENGTH;
    });
}

/** Invalid input is distinct from a valid empty list; never mutate the caller. */
export function normalizeDiagramForbidList(value: unknown): string[] | null {
  if (!isDiagramForbidList(value)) return null;
  return value.map((item) => item.trim());
}

export function practiceForbidLabels(answer: unknown): string[] {
  if (typeof answer !== "string") return [];
  const plain = plainAnswer(answer);
  if (!plain) return [];
  const candidates = [
    plain,
    ...answerClauses(plain),
    ...(plain.match(COORDINATE) || []),
    ...(plain.match(EQUATION) || []),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of candidates) {
    const label = raw.trim();
    if (!label || label.length > MAX_DIAGRAM_FORBID_LENGTH || !/\d/.test(label) || isBareScalar(label)) continue;
    const key = label.replace(/\s+/g, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
    if (out.length === MAX_DIAGRAM_FORBID) break;
  }
  return out;
}
