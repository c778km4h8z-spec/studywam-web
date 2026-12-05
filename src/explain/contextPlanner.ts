import { requestContentFor } from "../solve/evaluationMarker.ts";
import { parseQuotedReply } from "../../shared/quotedReply.ts";
/**
 * 讲题检查的 Context Planner（P1）。
 *
 * 目标：彻底停止对"学生原文"做固定字符数的静默截断（旧的
 * EXPLAIN_STUDENT_CHAR_BUDGET / EXPLAIN_CONTEXT_CHAR_BUDGET）。规则：
 *
 *   完整输入 → 能安全放进单次请求就完整发送；放不下才自动分段检查，
 *   分段只针对"这次要检查的讲解原文"，绝不删除或改写学生的话——只是把
 *   同一段完整原文，按边界切成多次请求分别过一遍，再由代码把结果拼回去。
 *
 * 明确的职责边界：
 *   - 本模块只做规划和纯文本切分，不发请求、不碰 React、不碰计费 RPC。
 *   - 真正的 provider 调用、按段循环、失败中止、额度预检查，都在
 *     useExplainSession.ts 里编排，复用现有 askClaude/计费/结算路径——
 *     每一次分段请求本身仍然是一次普通的、独立预扣结算的请求，本模块不
 *     新增计费口径。
 *   - 服务器真正的 system prompt（教师人设，按学科几百字）永远不会进浏览器
 *     （AGENTS.md 硬约束），所以这里用一个保守的固定预留值代替，不猜测、
 *     不读取真实文案。
 */
import { appNote } from "../../shared/appNote.ts";
import {
  DEEPSEEK_FLASH_CONTEXT_WINDOW_TOKENS,
  DEEPSEEK_FLASH_CONTEXT_SAFETY_MARGIN_TOKENS,
  DEEPSEEK_IMAGE_CONTEXT_TOKENS,
} from "../../shared/deepseekModels.ts";
import {
  buildTokenWeightPrefix,
  estimateTextTokens,
  largestIndexWithinTokenBudget,
} from "../../shared/textTokenEstimate.ts";

/**
 * 服务端真正的 system prompt 按学科给全能老师人设，浏览器读不到具体文案
 * （也不应该读到——那是服务器边界）。这里用一个明显偏保守的固定预留值站位，
 * 上线前如果实测到真实量级差异很大，只需要改这一个常量。
 */
// 含身份与保密规则（约 200 token）和最多 1,500 字的学习记忆，所以按 2,400 预留。
export const EXPLAIN_SYSTEM_PROMPT_RESERVE_TOKENS = 2_400;

/**
 * 给一次 JSON 反馈（含批注、标题行）预留的输出 token 空间。DeepSeek 的
 * context window 是输入+输出共用同一个额度（不是两个独立池子），所以这个
 * 预留值要从 DEEPSEEK_FLASH_CONTEXT_WINDOW_TOKENS 里扣掉，才能算出真正可以
 * 塞输入内容的余量——远低于官方 393,216 的输出上限，只是"一次 JSON 反馈
 * 通常需要多少"的保守估计，不是模型真正能输出多少。
 */
export const EXPLAIN_RESERVED_OUTPUT_TOKENS = 3_000;

/** 分段检查里，每一段至少要占目标预算的这个比例，避免切出大量极小的碎片。 */
const MIN_CHUNK_BUDGET_FRACTION = 0.4;

/** 找边界时最多向前看这么多字符；找不到自然边界就硬切，保证一定能推进。 */
const BOUNDARY_LOOKBACK_CHARS = 400;

/**
 * provider 报出上下文超限（provider_context_overflow）时的自动降级：说明
 * Context Planner 这一次的估算比真实情况乐观，需要用更保守的预算重新规划，
 * 而不是让"重新生成"永远撞在同一堵墙上。次数都有限，避免真的遇到无法
 * 处理的输入时无限重试或无限递归。
 *
 *   CONTEXT_OVERFLOW_MAX_REPLANS      —— direct 整体撞限时，重新规划整个
 *                                        请求（这时还没有任何一段成功，
 *                                        整体重规划不浪费已完成的工作）。
 *   CONTEXT_OVERFLOW_MAX_LOCAL_SPLITS —— 分段执行途中某一段单独撞限时，
 *                                        只把这一段自己再拆小（其它已经
 *                                        成功的段不重新处理、不重新计费）。
 */
export const CONTEXT_OVERFLOW_MAX_REPLANS = 2;
export const CONTEXT_OVERFLOW_MAX_LOCAL_SPLITS = 3;
/** 每次降级把可用预算再收紧到上一次的这个比例（整体重规划、局部再拆小都用它）。 */
export const CONTEXT_OVERFLOW_SHRINK_FACTOR = 0.6;

export type ExplainPlanInput = {
  problem: string;
  /** 学生这次要检查的完整原文；本模块绝不修改或丢弃它的任何一段。 */
  explanation: string;
  /** 关联的历史学习记录，仅作参考，不参与批注定位。 */
  historyReference: string;
  stuckPoint: string;
  imageCount: number;
  feedbackInstruction: string;
  titleInstruction: string;
  /** "cloud-summary" 等，用于在 prompt 里如实说明参考资料的性质。 */
  contextSource?: string;
  /**
   * 自动降级重规划用：默认 1（用真实容量规划）。上一次请求真的撞到
   * provider_context_overflow 时，调用方按 CONTEXT_OVERFLOW_SHRINK_FACTOR
   * 传一个更小的值重新规划，让可用预算更保守，产出更小的分段。
   */
  budgetScale?: number;
};

export type ExplainDirectPlan = {
  mode: "direct";
  prompt: string;
  /** 为了塞进单次请求，历史参考被裁剪掉的字符数；0 表示历史参考也完整送入。 */
  omittedReferenceCharacters: number;
};

export type ExplainChunkSegment = {
  index: number;
  total: number;
  /** 在完整 explanation 里的 UTF-16 起止偏移；供批注结果换算回全文坐标。 */
  startOffset: number;
  endOffset: number;
  /** explanation.slice(startOffset, endOffset)：这一段要检查的原文，逐字不改。 */
  text: string;
  /** 上一段结尾的一小段原文，仅供模型理解上下文，明确不参与本段批注。 */
  precedingContext: string;
  /** 这一段实际发给模型的请求正文。 */
  prompt: string;
};

export type ExplainChunkedPlan = {
  mode: "chunked";
  segments: ExplainChunkSegment[];
  /**
   * 规划这一批分段时用的单段 token 预算；某一段真的撞到 provider 上下文
   * 上限时，调用方用它作为"再拆小一点"的起点（乘以 CONTEXT_OVERFLOW_SHRINK_
   * FACTOR），而不是凭空猜一个数字。
   */
  perChunkBudgetTokens: number;
};

export type ExplainPlan = ExplainDirectPlan | ExplainChunkedPlan;

/** 按 token 预算裁剪参考资料（仅用于历史参考，从不用于学生原文）。 */
export function fitTextWithinTokenBudget(
  text: string,
  budgetTokens: number,
): { text: string; omittedCharacters: number } {
  const source = String(text || "").trim();
  if (!source) return { text: "", omittedCharacters: 0 };
  if (budgetTokens <= 0) return { text: "", omittedCharacters: source.length };
  if (estimateTextTokens(source) <= budgetTokens) return { text: source, omittedCharacters: 0 };

  const marker = "\n…（中间内容已省略）…\n";
  const markerTokens = estimateTextTokens(marker);
  const available = Math.max(0, budgetTokens - markerTokens);
  if (available <= 0) return { text: "", omittedCharacters: source.length };

  const prefix = buildTokenWeightPrefix(source);
  const headBudget = Math.ceil(available * 0.68);
  const tailBudget = Math.max(0, available - headBudget);
  const headLength = largestIndexWithinTokenBudget(prefix, headBudget);
  const totalTokens = prefix[prefix.length - 1];
  // 从末尾往前找同样满足预算的切点：尾部 token 数 <= tailBudget
  // 等价于 prefix[len] - prefix[tailStart] <= tailBudget。
  let tailStart = source.length;
  for (let index = source.length; index >= headLength; index -= 1) {
    if (totalTokens - prefix[index] > tailBudget) break;
    tailStart = index;
  }
  const omittedCharacters = Math.max(0, tailStart - headLength);
  if (omittedCharacters <= 0) return { text: source, omittedCharacters: 0 };
  return {
    text: `${source.slice(0, headLength)}${marker}${source.slice(tailStart)}`,
    omittedCharacters,
  };
}

function referenceSection(historyReference: string, stuckPoint: string, contextSource?: string, omittedCharacters = 0): string[] {
  const sections: string[] = [];
  if (stuckPoint) sections.push(`这道题记录的卡点（用于重点检查）：${stuckPoint}`);
  if (historyReference) {
    const omission = omittedCharacters
      ? `\n[历史参考原文另有 ${omittedCharacters} 字未送入本次检查，完整记录仍保存在你的历史页面]`
      : "";
    sections.push(`关联学习记录（仅作参考，不是本次学生讲解）：\n${historyReference}${omission}`);
  }
  if (contextSource === "cloud-summary") {
    sections.push("这次只有概要可用，请不要把概要当作完整对话；如需逐步检查，以本次学生讲解为准。");
  }
  return sections;
}

function problemSection(problem: string, imageCount: number): string {
  const caption = String(problem || "").trim();
  const multiNote = imageCount > 1 ? `（共 ${imageCount} 张）` : "";
  return imageCount
    ? `题目或材料如图所示${multiNote}${caption ? `，补充说明：${caption}` : ""}`
    : `题目或主题：${caption}`;
}

/** 直接一次性检查完整讲解时的 prompt（fits 分支，也是绝大多数真实请求会走的路径）。 */
export function buildExplainPrompt({
  problem,
  explanation,
  imageCount = 0,
  feedbackInstruction,
  titleInstruction,
  context,
}: {
  problem: string;
  explanation: string;
  imageCount?: number;
  feedbackInstruction: string;
  titleInstruction: string;
  context?: {
    historyReference?: string;
    stuckPoint?: string;
    source?: string;
    omittedReferenceCharacters?: number;
  } | null;
}): { text: string; omittedReferenceCharacters: number } {
  const sections = [
    problemSection(problem, imageCount),
    `我的思路讲解：${String(explanation || "").trim()}`,
  ];
  const omittedReferenceCharacters = context?.omittedReferenceCharacters || 0;
  // 参考记录和输出协议都是应用附加的，不是学生这次写的话。
  const notes = context
    ? referenceSection(
      String(context.historyReference || "").trim(),
      String(context.stuckPoint || "").trim(),
      context.source,
      omittedReferenceCharacters,
    )
    : [];
  sections.push(appNote([...notes, feedbackInstruction, titleInstruction].join("\n\n")));
  return { text: sections.join("\n\n"), omittedReferenceCharacters };
}

function fixedTokensFor(input: ExplainPlanInput): number {
  return (
    EXPLAIN_SYSTEM_PROMPT_RESERVE_TOKENS
    + estimateTextTokens(problemSection(input.problem, input.imageCount))
    + estimateTextTokens(input.feedbackInstruction)
    + estimateTextTokens(input.titleInstruction)
    + Math.max(0, Math.floor(input.imageCount)) * DEEPSEEK_IMAGE_CONTEXT_TOKENS
    + DEEPSEEK_FLASH_CONTEXT_SAFETY_MARGIN_TOKENS
  );
}

// ── 分段边界 ──────────────────────────────────────────────────────

function matchIndices(text: string, pattern: RegExp): number[] {
  const indices: number[] = [];
  const source = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  let match: RegExpExecArray | null;
  while ((match = source.exec(text))) {
    indices.push(match.index + match[0].length);
    if (match[0].length === 0) source.lastIndex += 1; // 避免零宽匹配死循环
  }
  return indices;
}

/** `$$...$$` 与 `$...$` 的字符区间；边界不能落在数学片段内部。 */
function mathSpanRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const pattern = /\$\$[\s\S]*?\$\$|\$[^\n$]+?\$/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    ranges.push([match.index, match.index + match[0].length]);
  }
  return ranges;
}

function isInsideMathSpan(index: number, ranges: Array<[number, number]>): boolean {
  return ranges.some(([start, end]) => index > start && index < end);
}

/** index 是否会切在一个 UTF-16 代理对中间（例如 emoji）。 */
function splitsSurrogatePair(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false;
  const before = text.charCodeAt(index - 1);
  const after = text.charCodeAt(index);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

/**
 * 在 [minIndex, targetIndex] 区间内，按"段落空行 > 换行 > 句末标点"的优先级
 * 找一个安全边界（不切在数学片段或代理对中间）；都找不到就在 targetIndex 本身
 * 就近调整，保证一定能往前推进（不会死循环、不会永远切不出边界）。
 */
function findChunkBoundary(
  text: string,
  minIndex: number,
  targetIndex: number,
  boundaryLists: { paragraphs: number[]; lines: number[]; sentences: number[] },
  mathRanges: Array<[number, number]>,
): number {
  const candidateLists = [boundaryLists.paragraphs, boundaryLists.lines, boundaryLists.sentences];
  for (const list of candidateLists) {
    let best = -1;
    for (const candidate of list) {
      if (candidate < minIndex || candidate > targetIndex) continue;
      if (candidate <= minIndex + 1) continue; // 避免切出空/单字符的段
      if (isInsideMathSpan(candidate, mathRanges) || splitsSurrogatePair(text, candidate)) continue;
      if (candidate > best) best = candidate;
    }
    if (best > minIndex) return best;
  }
  // 硬切：从 targetIndex 起向前找一个不落在数学片段/代理对中间的位置。
  let hardCut = Math.max(minIndex + 1, Math.min(targetIndex, text.length));
  while (
    hardCut > minIndex + 1
    && (isInsideMathSpan(hardCut, mathRanges) || splitsSurrogatePair(text, hardCut))
  ) {
    hardCut -= 1;
  }
  return Math.max(minIndex + 1, hardCut);
}

/**
 * 把 explanation 切成若干段，段内文字逐字保留、按顺序拼接后与原文完全一致
 * （不做任何改写/省略/概括——契约 §D.6 / 讲题检查同样适用）。
 */
export function splitExplanationIntoChunks(
  explanation: string,
  perChunkBudgetTokens: number,
): Array<{ startOffset: number; endOffset: number; text: string }> {
  const source = String(explanation || "");
  if (!source) return [{ startOffset: 0, endOffset: 0, text: "" }];

  const prefix = buildTokenWeightPrefix(source);
  const totalTokens = prefix[prefix.length - 1];
  if (totalTokens <= Math.max(1, perChunkBudgetTokens)) {
    return [{ startOffset: 0, endOffset: source.length, text: source }];
  }

  const boundaryLists = {
    paragraphs: matchIndices(source, /\n[ \t]*\n+/),
    lines: matchIndices(source, /\n/),
    sentences: matchIndices(source, /[。！？.!?][”"'’）)\]]*/),
  };
  const mathRanges = mathSpanRanges(source);
  const minBudget = Math.max(1, Math.floor(perChunkBudgetTokens * MIN_CHUNK_BUDGET_FRACTION));

  const chunks: Array<{ startOffset: number; endOffset: number; text: string }> = [];
  let cursor = 0;
  while (cursor < source.length) {
    const remainingTokens = totalTokens - prefix[cursor];
    if (remainingTokens <= perChunkBudgetTokens) {
      chunks.push({ startOffset: cursor, endOffset: source.length, text: source.slice(cursor) });
      break;
    }
    const targetIndex = Math.min(
      source.length,
      largestIndexWithinTokenBudget(prefix, prefix[cursor] + perChunkBudgetTokens),
    );
    const minIndex = Math.min(
      targetIndex - 1,
      largestIndexWithinTokenBudget(prefix, prefix[cursor] + minBudget),
    );
    const lookbackFloor = Math.max(cursor, targetIndex - BOUNDARY_LOOKBACK_CHARS);
    const boundary = findChunkBoundary(
      source,
      Math.max(cursor, Math.min(minIndex, lookbackFloor)),
      Math.max(cursor + 1, targetIndex),
      boundaryLists,
      mathRanges,
    );
    const end = Math.max(cursor + 1, Math.min(boundary, source.length));
    chunks.push({ startOffset: cursor, endOffset: end, text: source.slice(cursor, end) });
    cursor = end;
  }
  return chunks;
}

// ── 单段 / 汇总 prompt ────────────────────────────────────────────

export const CHUNK_TAIL_PREVIEW_CHARS = 200;

export function buildChunkPrompt({
  problem,
  imageCount,
  segmentText,
  precedingContext,
  segmentIndex,
  segmentTotal,
  chunkFeedbackInstruction,
}: {
  problem: string;
  imageCount: number;
  segmentText: string;
  precedingContext: string;
  segmentIndex: number;
  segmentTotal: number;
  chunkFeedbackInstruction: string;
}): string {
  const sections = [
    problemSection(problem, imageCount),
    `这道题的完整讲解太长，正在分段检查（第 ${segmentIndex + 1}/${segmentTotal} 段）。`,
  ];
  if (precedingContext) {
    sections.push(`上一段结尾（仅供你理解上下文，不要在本段批注里引用这部分文字）：\n${precedingContext}`);
  }
  sections.push(`本段学生原文（只批注这一段，quote/start/end 必须相对这段原文本身，从 0 开始计）：\n${segmentText}`);
  sections.push(chunkFeedbackInstruction);
  return sections.join("\n\n");
}

export function buildAggregationPrompt({
  problem,
  correctPoints,
  missedPoints,
  historyReference,
  stuckPoint,
  contextSource,
  aggregateFeedbackInstruction,
  titleInstruction,
}: {
  problem: string;
  correctPoints: string[];
  missedPoints: string[];
  historyReference: string;
  stuckPoint: string;
  contextSource?: string;
  aggregateFeedbackInstruction: string;
  titleInstruction: string;
}): string {
  const sections = [
    problemSection(problem, 0),
    "这道题的讲解已经分段检查完，下面是每段各自发现的要点（已去重，不代表最终措辞）：",
  ];
  sections.push(correctPoints.length
    ? `讲对的点：\n${correctPoints.map((item) => `- ${item}`).join("\n")}`
    : "讲对的点：（各段都没有明确发现）");
  sections.push(missedPoints.length
    ? `漏掉或需要澄清的点：\n${missedPoints.map((item) => `- ${item}`).join("\n")}`
    : "漏掉或需要澄清的点：（各段都没有明确发现）");
  sections.push(...referenceSection(historyReference, stuckPoint, contextSource));
  sections.push(aggregateFeedbackInstruction, titleInstruction);
  return sections.join("\n\n");
}

// ── 规划入口 ──────────────────────────────────────────────────────

export function planExplainCheck(input: ExplainPlanInput): ExplainPlan {
  const explanation = String(input.explanation || "").trim();
  const historyReference = String(input.historyReference || "").trim();
  const stuckPoint = String(input.stuckPoint || "").trim();
  const fixed = fixedTokensFor(input);
  const budgetScale = Number.isFinite(input.budgetScale) && (input.budgetScale as number) > 0
    ? Math.min(1, input.budgetScale as number)
    : 1;
  const rawAvailable = DEEPSEEK_FLASH_CONTEXT_WINDOW_TOKENS - fixed - EXPLAIN_RESERVED_OUTPUT_TOKENS;
  const available = Math.max(500, Math.floor(rawAvailable * budgetScale));

  const studentTokens = estimateTextTokens(explanation);
  const historyTokens = estimateTextTokens(historyReference);

  if (studentTokens + historyTokens <= available) {
    const { text } = buildExplainPrompt({
      problem: input.problem,
      explanation,
      imageCount: input.imageCount,
      feedbackInstruction: input.feedbackInstruction,
      titleInstruction: input.titleInstruction,
      context: { historyReference, stuckPoint, source: input.contextSource, omittedReferenceCharacters: 0 },
    });
    return { mode: "direct", prompt: text, omittedReferenceCharacters: 0 };
  }

  if (studentTokens <= available) {
    const fitted = fitTextWithinTokenBudget(historyReference, available - studentTokens);
    const { text } = buildExplainPrompt({
      problem: input.problem,
      explanation,
      imageCount: input.imageCount,
      feedbackInstruction: input.feedbackInstruction,
      titleInstruction: input.titleInstruction,
      context: {
        historyReference: fitted.text,
        stuckPoint,
        source: input.contextSource,
        omittedReferenceCharacters: fitted.omittedCharacters,
      },
    });
    return { mode: "direct", prompt: text, omittedReferenceCharacters: fitted.omittedCharacters };
  }

  // 讲解原文本身就超出单次预算：自动分段，历史参考从每段请求里让位
  // （只在最后的汇总请求里按需附上），保证学生原文一个字都不丢。
  const rawChunks = splitExplanationIntoChunks(explanation, available);
  const segments: ExplainChunkSegment[] = rawChunks.map((chunk, index) => {
    const precedingContext = index === 0
      ? ""
      : rawChunks[index - 1].text.slice(-CHUNK_TAIL_PREVIEW_CHARS);
    return {
      index,
      total: rawChunks.length,
      startOffset: chunk.startOffset,
      endOffset: chunk.endOffset,
      text: chunk.text,
      precedingContext,
      prompt: "", // 由调用方在拿到 chunk 反馈指令后用 buildChunkPrompt 填充
    };
  });
  return { mode: "chunked", segments, perChunkBudgetTokens: available };
}

/**
 * 某一段在实际请求时真的撞到 provider 的上下文上限（说明这一段的估算比
 * 真实情况乐观）：把**这一段自己**按更保守的预算再拆成若干更小的子段，
 * 子段的 startOffset/endOffset 直接是全文的绝对偏移（segment.startOffset
 * 加上子段在 segment.text 内部的相对偏移），批注换算不需要关心这段原文
 * 之前属于第几号 chunk、边界方案换过几次。
 *
 * 不重新处理这一段之外的任何内容——调用方只需要用这个函数的返回值替换掉
 * 队列里失败的那一项，前面已经成功的段和后面还没处理的段都不受影响。
 */
export function resplitChunkSegment(
  segment: Pick<ExplainChunkSegment, "startOffset" | "text">,
  budgetTokens: number,
): Array<{ startOffset: number; endOffset: number; text: string }> {
  return splitExplanationIntoChunks(segment.text, budgetTokens).map((piece) => ({
    startOffset: segment.startOffset + piece.startOffset,
    endOffset: segment.startOffset + piece.endOffset,
    text: piece.text,
  }));
}

// ── 批注合并（分段结果 → 全文坐标，去重）────────────────────────────

export type RawAnnotationCandidate = {
  quote?: unknown;
  start?: unknown;
  end?: unknown;
  comment?: unknown;
  kind?: unknown;
};

/**
 * 把某一段返回的批注候选（坐标相对该段自身）换算回完整原文的坐标，并做基础
 * 合法性检查（quote 必须和该段原文严格一致）。真正的最终校验仍然交给既有的
 * validateAnnotationCandidates（对完整原文再验一遍），这里只负责坐标换算和
 * 跨段去重，不放宽任何校验标准。
 */
export function remapChunkAnnotations(
  candidates: unknown,
  segment: Pick<ExplainChunkSegment, "startOffset" | "text">,
): RawAnnotationCandidate[] {
  if (!Array.isArray(candidates)) return [];
  const remapped: RawAnnotationCandidate[] = [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const item = candidate as Record<string, unknown>;
    const quote = typeof item.quote === "string" ? item.quote : "";
    const localStart = Number(item.start);
    const localEnd = Number(item.end);
    if (!quote || !Number.isSafeInteger(localStart) || !Number.isSafeInteger(localEnd)) continue;
    if (localStart < 0 || localEnd <= localStart || localEnd > segment.text.length) continue;
    if (segment.text.slice(localStart, localEnd) !== quote) continue; // 模型给的坐标必须真的对得上这段原文
    remapped.push({
      quote,
      start: segment.startOffset + localStart,
      end: segment.startOffset + localEnd,
      comment: item.comment,
      kind: item.kind,
    });
  }
  return remapped;
}

/** 跨段按 (start,end,comment) 去重；overlap 预览区不会产生批注（chunk 边界不重叠）。 */
export function dedupeAnnotationCandidates(candidates: RawAnnotationCandidate[]): RawAnnotationCandidate[] {
  const seen = new Set<string>();
  const result: RawAnnotationCandidate[] = [];
  for (const candidate of candidates) {
    const key = `${candidate.start}:${candidate.end}:${typeof candidate.comment === "string" ? candidate.comment.trim() : ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(candidate);
  }
  return result;
}

/** 跨段去重的字符串要点列表（讲对的点/漏掉的点），保持首次出现的顺序。 */
export function dedupeTextPoints(points: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of points) {
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }
  return result;
}

// ── 分段 / 汇总响应的宽松 JSON 解析 ─────────────────────────────────
//
// 这两个响应故意不套用 src/explain/feedback.ts 的 parseExplainFeedback：
// 那个函数把"没有 verdict 且 correct/missed/next/score 都为空"判定为"不是
// 结构化反馈"，但分段响应按协议本来就不应该有 verdict/score，一段"这段只是
// 上一段的延续"的合法响应会被误判成解析失败。这里各自按分段/汇总两种协议
// 单独做宽松解析，解析失败一律降级成空结果，不让格式错误中断整个分段流程。

function jsonObjectCandidate(value: string): string {
  const trimmed = value.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) return trimmed.slice(start, end + 1).trim();
  return "";
}

export type ChunkFeedbackJson = {
  correct: string[];
  missed: string[];
  annotationCandidates: unknown[];
};

export function parseChunkFeedbackJson(value: unknown): ChunkFeedbackJson {
  const empty: ChunkFeedbackJson = { correct: [], missed: [], annotationCandidates: [] };
  const candidate = jsonObjectCandidate(String(value ?? ""));
  if (!candidate) return empty;
  try {
    const parsed = JSON.parse(candidate);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return empty;
    const data = parsed as Record<string, unknown>;
    return {
      correct: Array.isArray(data.correct) ? data.correct.filter((item): item is string => typeof item === "string") : [],
      missed: Array.isArray(data.missed) ? data.missed.filter((item): item is string => typeof item === "string") : [],
      annotationCandidates: Array.isArray(data.annotations) ? data.annotations : [],
    };
  } catch {
    return empty;
  }
}

export type AggregateFeedbackJson = {
  verdict: string;
  correct: string[];
  missed: string[];
  next: string;
  score: unknown;
  takeaway?: string;
  comparisons?: unknown[];
};

export function parseAggregateFeedbackJson(value: unknown): AggregateFeedbackJson {
  const empty: AggregateFeedbackJson = { verdict: "", correct: [], missed: [], next: "", score: null };
  const candidate = jsonObjectCandidate(String(value ?? ""));
  if (!candidate) return empty;
  try {
    const parsed = JSON.parse(candidate);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return empty;
    const data = parsed as Record<string, unknown>;
    return {
      verdict: typeof data.verdict === "string" ? data.verdict : "",
      correct: Array.isArray(data.correct) ? data.correct.filter((item): item is string => typeof item === "string") : [],
      missed: Array.isArray(data.missed) ? data.missed.filter((item): item is string => typeof item === "string") : [],
      next: typeof data.next === "string" ? data.next : "",
      score: data.score ?? null,
      ...(typeof data.takeaway === "string" ? { takeaway: data.takeaway } : {}),
      ...(Array.isArray(data.comparisons) ? { comparisons: data.comparisons } : {}),
    };
  } catch {
    return empty;
  }
}

// ── 追问的 Context Builder（P1 item 3：修复追问上下文无限增长）───────────
//
// 追问轮次不设上限，但发给模型的 provider context 必须有界：完整追问记录
// （canonical `messages`）继续原样保存、原样显示，这里只决定"这一次追问
// 请求要带哪些内容给模型"，不修改、不覆盖任何已保存的消息。

export type FollowUpTurn = {
  role: string;
  diagrams?: unknown;
  /** 优先用它取文本；缺失时退回 apiContent。 */
  displayText?: unknown;
  apiContent?: unknown;
};

export type FollowUpContextInput = {
  problem: string;
  /** 完整原始讲解（canonical，绝不裁剪着色彩存储，只在发给模型前按预算决定要不要精简）。 */
  explanation: string;
  /** 首次检查生成的、格式化后的反馈（已经比原始讲解紧凑很多，本身就是一种"必要 findings"）。 */
  feedbackForHistory: string;
  /** 目前为止的全部追问轮次，包含这一次刚提交的问题（最后一条）。 */
  priorMessages: readonly FollowUpTurn[];
  imageCount: number;
};

export type FollowUpContextResult = {
  apiMessages: Array<{ role: string; content: string }>;
  /** 有多少条更早的追问轮次被压缩进摘要（0 表示全部逐字带上，没有压缩）。 */
  digestedTurnCount: number;
};

function followUpTurnText(turn: FollowUpTurn): string {
  const quoted = turn.role === "user" && typeof turn.displayText === "string" && parseQuotedReply(turn.displayText);
  const apiContent = quoted && typeof turn.apiContent === "string"
    ? turn.apiContent : typeof turn.displayText === "string" ? turn.displayText : turn.apiContent;
  if (typeof apiContent !== "string") return "";
  const content = requestContentFor({ role: turn.role, apiContent, diagrams: turn.diagrams, evaluation: undefined });
  return typeof content === "string" ? content : "";
}

/** Summaries describe readable conversation, never a sliced request envelope. */
function followUpDigestText(turn: FollowUpTurn): string {
  const visible = typeof turn.displayText === "string" ? turn.displayText
    : typeof turn.apiContent === "string" ? turn.apiContent : "";
  const quoted = turn.role === "user" ? parseQuotedReply(visible) : null;
  if (!quoted) return followUpTurnText(turn);
  // Only a new quoted turn changes summary formatting. Literal brackets in its
  // reference data cannot close the application's surrounding note.
  return `Question: ${quoted.question}\nQuoted assistant answer ${quoted.ordinal}: ${quoted.text}`
    .replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

const FOLLOW_UP_DIGEST_LINE_CHARS = 60;
/** 摘要行本身也要设一个预算上限，避免"摘要"部分自己就把预算占满。 */
const FOLLOW_UP_DIGEST_MAX_TOKENS = 800;

/**
 * 决定这一次追问请求要带给模型哪些内容：
 *   - 固定部分：题目 + （尽量完整的）原始讲解 + 首次检查反馈；
 *   - 最近若干轮追问：逐字带上，按 token 预算从最新一条往前尽量多留；
 *   - 更早的追问：压缩成一行一句的摘要（这不是"用 AI 概括"，是代码按原文
 *     截断拼接，纯确定性，不产生新的模型调用，也不假装是完整原文）。
 * canonical 的 messages 数组本身不受影响，摘要只用于这一次 provider 请求。
 */
export function buildFollowUpContextMessages(input: FollowUpContextInput): FollowUpContextResult {
  const problemLine = `题目：${String(input.problem || "").trim() || (input.imageCount ? "图片题目" : "未命名题目")}`;
  const instructionLine = "请在你先前的检查结果基础上回应后续补讲或追问，不要重复完整检查，也不要再输出 JSON。";
  const feedbackForHistory = String(input.feedbackForHistory || "").trim();

  const fixedWithoutExplanation = estimateTextTokens(problemLine)
    + estimateTextTokens(instructionLine)
    + estimateTextTokens(feedbackForHistory)
    + EXPLAIN_SYSTEM_PROMPT_RESERVE_TOKENS
    + Math.max(0, Math.floor(input.imageCount)) * DEEPSEEK_IMAGE_CONTEXT_TOKENS
    + DEEPSEEK_FLASH_CONTEXT_SAFETY_MARGIN_TOKENS;
  const capacityForVariable = Math.max(
    500,
    DEEPSEEK_FLASH_CONTEXT_WINDOW_TOKENS - EXPLAIN_RESERVED_OUTPUT_TOKENS - fixedWithoutExplanation,
  );

  // 原始讲解优先完整带上；讲解本身极长时按预算裁剪（如实披露，从不假装完整）。
  const explanationBudget = Math.floor(capacityForVariable * 0.6);
  const fittedExplanation = fitTextWithinTokenBudget(input.explanation, explanationBudget);
  const explanationTokens = estimateTextTokens(fittedExplanation.text);
  const remainingForTurns = Math.max(0, capacityForVariable - explanationTokens);

  const messages = [...input.priorMessages];
  let used = 0;
  let splitIndex = messages.length;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const turnTokens = estimateTextTokens(followUpTurnText(messages[index]));
    if (used + turnTokens > remainingForTurns && splitIndex < messages.length) break;
    used += turnTokens;
    splitIndex = index;
  }
  // 无论预算多紧，至少保留最后一条（这一次刚提交的问题）逐字带上。
  splitIndex = Math.min(splitIndex, Math.max(0, messages.length - 1));

  const olderTurns = messages.slice(0, splitIndex);
  const recentTurns = messages.slice(splitIndex);

  const digestLines = olderTurns.map((turn) => {
    const speaker = turn.role === "assistant" ? "AI" : "我";
    const preview = followUpDigestText(turn).replace(/\s+/g, " ").trim();
    const clipped = preview.length > FOLLOW_UP_DIGEST_LINE_CHARS
      ? `${preview.slice(0, FOLLOW_UP_DIGEST_LINE_CHARS)}…`
      : preview;
    return `- ${speaker}：${clipped || "（无文字内容）"}`;
  });
  const digestFitted = digestLines.length
    ? fitTextWithinTokenBudget(digestLines.join("\n"), FOLLOW_UP_DIGEST_MAX_TOKENS)
    : { text: "", omittedCharacters: 0 };

  const explanationOmission = fittedExplanation.omittedCharacters
    ? `\n[原始讲解另有 ${fittedExplanation.omittedCharacters} 字未送入本次追问，完整原文仍保存在这道题的记录里]`
    : "";
  const contextSections = [
    "以下是应用整理的这道题的检查背景，不是用户本轮说的话。",
    problemLine,
    `学生原来的讲解：${fittedExplanation.text}${explanationOmission}`,
  ];
  if (feedbackForHistory) contextSections.push(`首次检查的反馈：${feedbackForHistory}`);
  if (digestFitted.text) {
    contextSections.push(`更早的追问（已压缩为摘要，仅供参考，不代表逐字原文；完整记录仍保存在这道题的历史里）：\n${digestFitted.text}`);
  }
  contextSections.push(instructionLine);

  const apiMessages: Array<{ role: string; content: string }> = [
    // 首次反馈是 AI 写的：整段包成应用附注，免得被当成学生自述记进学习记忆。
    { role: "user", content: appNote(contextSections.join("\n\n")) },
    ...recentTurns.map((turn) => ({
      role: turn.role === "assistant" ? "assistant" : "user",
      content: followUpTurnText(turn),
    })),
  ];

  return { apiMessages, digestedTurnCount: olderTurns.length };
}
