// 把一段文字拆成多道题。保守策略：宁可少拆，不可误拆。
// 少拆的代价是当成一道大题解答（可接受）；误拆的代价是用户平白挨一次打断。

const HEAD_PATTERNS = [
  /^\s*[(（]?(\d{1,2})\s*[).．、。）]\s*/, // 1. / 1) / （1）
  /^\s*第\s*(\d{1,2})\s*[题问][.．、:：]?\s*/, // 第3题
];
const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";

export interface SplitQuestion {
  label: string;
  stem: string;
}

function matchHead(line: string): { num: number; rest: string } | null {
  for (const re of HEAD_PATTERNS) {
    const match = line.match(re);
    if (match) return { num: Number(match[1]), rest: line.slice(match[0].length) };
  }
  const first = line.trim().charAt(0);
  const index = CIRCLED.indexOf(first);
  if (index >= 0) return { num: index + 1, rest: line.trim().slice(1) };
  return null;
}

/**
 * @param raw 原始粘贴文本
 * @returns 长度为 1 表示“就是一道题”
 */
export function splitQuestions(raw: unknown): SplitQuestion[] {
  const text = String(raw || "").replace(/\r\n/g, "\n").trim();
  const single = [{ label: "", stem: text }];
  if (!text) return single;

  const lines = text.split("\n");
  const heads: ({ num: number; rest: string; line: number })[] = [];
  lines.forEach((line, lineIndex) => {
    const head = matchHead(line);
    if (head) heads.push({ ...head, line: lineIndex });
  });

  // 规则 1：至少两个题号
  if (heads.length < 2) return single;

  // 规则 2：题号必须严格连续递增，跳号说明那是题目里的数据不是题号
  for (let index = 1; index < heads.length; index += 1) {
    if (heads[index].num !== heads[index - 1].num + 1) return single;
  }

  // 规则 3：从 1 或 2 开始（容忍用户只粘贴了后半页）
  if (heads[0].num > 2) return single;

  // 规则 4：第一个题号之前不能有大段正文，有的话这些数字更可能是
  //         一道大题下面的 (1)(2)(3) 小问
  const preamble = lines.slice(0, heads[0].line).join("").trim();
  if (preamble.length > 30) return single;

  const items = heads.map((head, index) => {
    const end = index + 1 < heads.length ? heads[index + 1].line : lines.length;
    const body = [head.rest, ...lines.slice(head.line + 1, end)].join("\n").trim();
    return { label: String(head.num), stem: body };
  });

  // 规则 5：每一块都要像一道完整的题，太短说明拆错了
  if (items.some((item) => item.stem.length < 8)) return single;

  return items;
}
