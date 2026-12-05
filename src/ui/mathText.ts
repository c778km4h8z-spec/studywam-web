import katex from "katex";
import "katex/contrib/mhchem";
import { barePowerMathText } from "./barePowerMath.ts";

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(text: string): string {
  return escapeHtml(text).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// 同时支持模型常见的四种 LaTeX 定界符：\(...\)、\[...\]、$...$ 和 $$...$$。
// 双美元必须排在单美元之前，避免块级公式被拆成两个空的行内公式。
const MATH_SEGMENT_PATTERN =
  /\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$\$([\s\S]+?)\$\$|\$([^$]+?)\$/g;

const MATH_DELIMITER_PATTERN =
  /\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$\$[\s\S]+?\$\$|\$[^$]+?\$/;

// 只接收模型最常见、也最不含糊的几种 Markdown 记号：加粗、斜体、# 标题行、
// - / * / 1. 列表行。不把整套 Markdown 当成 HTML 执行——原始标签、链接、
// 代码块一律按纯文本转义，避免它们在页面上获得权限。
const MARKDOWN_EMPHASIS_PATTERN = /\*\*(?=\S)([\s\S]*?\S)\*\*|\*(?=\S)([^*\n]*?\S)\*/;
const MARKDOWN_EMPHASIS_SEGMENT_PATTERN = /\*\*(?=\S)([\s\S]*?\S)\*\*|\*(?=\S)([^*\n]*?\S)\*/g;
const LEAD_LINE_PATTERN = /^\s*\*\*(?=\S)[^*\n]*?\S\*\*\s*[:：]?\s*$/;
const HEADING_LINE_PATTERN = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/;
const UL_ITEM_LINE_PATTERN = /^ {0,3}[-*]\s+(.+)$/;
const OL_ITEM_LINE_PATTERN = /^ {0,3}\d+[.)]\s+(.+)$/;

// JSON 模型偶尔会把整段 LaTeX 多转义一层甚至几层，页面上就会看到
// “\\\\(y = \\\\frac{...}\\\\)”这种成对的反斜杠定界符。多转义几层，定界符
// 前后的反斜杠就翻几倍，矩阵换行本身合法的双反斜杠也会跟着等比例翻倍——
// 所以用定界符最终应该只剩一个反斜杠这一点反推出翻了多少倍，再用同一个倍数
// 把公式内部所有反斜杠等比例缩回去，矩阵换行这类本来就该有的双反斜杠才不会
// 被误伤成一个。
export function normalizeEscapedMath(value: unknown): string {
  const text = String(value || "");
  return text.replace(
    /(\\{2,})([([])([\s\S]+?)(\\{2,})([)\]])/g,
    (whole: string, openSlashes: string, opening: string, expression: string, closeSlashes: string, closing: string) => {
      const matched =
        (opening === "(" && closing === ")") ||
        (opening === "[" && closing === "]");
      const factor = openSlashes.length;
      const isPowerOfTwo = factor > 0 && (factor & (factor - 1)) === 0;
      if (!matched || factor !== closeSlashes.length || !isPowerOfTwo)
        return whole;
      const restored = expression.replace(/\\+/g, (run: string) =>
        run.length % factor === 0 ? "\\".repeat(run.length / factor) : run,
      );
      return "\\" + opening + restored + "\\" + closing;
    },
  );
}

/**
 * 把公式编辑器里最直觉的 a/b 写法转成真正的分式结构。
 *
 * 只处理“整段就是一个分式”的情况，避免把普通文本里的路径、日期或
 * 更长的代数表达式擅自改写；带反斜杠的内容已经是 LaTeX，则交给原样
 * 保存和 KaTeX/MathLive 处理。
 */
export function normalizeVisualMathExpression(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text || text.includes("\\") || text.includes("\n")) return text;

  const atom = String.raw`(?:[^\s/(){}\[\]]+|\([^()\n]*\)|\[[^\[\]\n]*\]|\{[^{}\n]*\})`;
  const match = new RegExp(`^(${atom})\\s*/\\s*(${atom})$`).exec(text);
  if (!match) return text;
  return String.raw`\frac{${match[1].trim()}}{${match[2].trim()}}`;
}

export function containsMathSyntax(value: unknown): boolean {
  return (
    typeof value === "string" &&
    MATH_DELIMITER_PATTERN.test(barePowerMathText(normalizeEscapedMath(value)))
  );
}

export function containsMarkdownSyntax(value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (MARKDOWN_EMPHASIS_PATTERN.test(value)) return true;
  return value
    .split("\n")
    .some(
      (line) =>
        HEADING_LINE_PATTERN.test(line) ||
        UL_ITEM_LINE_PATTERN.test(line) ||
        OL_ITEM_LINE_PATTERN.test(line),
    );
}

// 加粗 / 斜体：转义正文后原地替换，公式占位符（下面的 \uE000MATHn\uE001）
// 不含 * 或换行，不会被这两个模式误吞。
function renderInlineMarkdown(value: string): string {
  let result = "";
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  MARKDOWN_EMPHASIS_SEGMENT_PATTERN.lastIndex = 0;
  while ((match = MARKDOWN_EMPHASIS_SEGMENT_PATTERN.exec(value))) {
    result += escapeHtml(value.slice(lastIndex, match.index));
    if (match[1] !== undefined) result += `<strong>${escapeHtml(match[1])}</strong>`;
    else result += `<em>${escapeHtml(match[2])}</em>`;
    lastIndex = MARKDOWN_EMPHASIS_SEGMENT_PATTERN.lastIndex;
  }
  result += escapeHtml(value.slice(lastIndex));
  return result;
}

// 按行分块：标题行、连续的列表行各自成块，其余按空行分段落。
// 单个段落内部的换行只是软换行（<br>），不是新段落。
function renderBlockList(text: string): string[] {
  const blocks: string[] = [];
  let listTag: "ul" | "ol" | null = null;
  let listItems: string[] = [];
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    if (!paragraphLines.length) return;
    // 整段只有一句加粗（「**第一步：先看已知条件**」）是老师在起小标题，不是在句子里划重点：
    // 结构不变，只多一个类名，样式按小标题排。
    const lead = paragraphLines.length === 1 && LEAD_LINE_PATTERN.test(paragraphLines[0]);
    blocks.push(`<p${lead ? ' class="msc-richtext-lead"' : ""}>${paragraphLines.map(renderInlineMarkdown).join("<br>")}</p>`);
    paragraphLines = [];
  };
  const flushList = () => {
    if (!listTag) return;
    blocks.push(
      `<${listTag}>${listItems.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join("")}</${listTag}>`,
    );
    listTag = null;
    listItems = [];
  };

  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    const heading = HEADING_LINE_PATTERN.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      blocks.push(`<p class="msc-richtext-heading">${renderInlineMarkdown(heading[1])}</p>`);
      continue;
    }
    const ul = UL_ITEM_LINE_PATTERN.exec(line);
    if (ul) {
      flushParagraph();
      if (listTag && listTag !== "ul") flushList();
      listTag = "ul";
      listItems.push(ul[1]);
      continue;
    }
    const ol = OL_ITEM_LINE_PATTERN.exec(line);
    if (ol) {
      flushParagraph();
      if (listTag && listTag !== "ol") flushList();
      listTag = "ol";
      listItems.push(ol[1]);
      continue;
    }
    flushList();
    paragraphLines.push(line);
  }
  flushParagraph();
  flushList();
  return blocks;
}

// ── 缓存 ────────────────────────────────────────────────────────────
// 流式回复每 40 毫秒刷新一次，屏幕上每条消息都会再问一遍同样的文本。
// 两层有上限的 LRU：整段文本 → 块列表，单个公式 → KaTeX HTML。

class LruCache<V> {
  private readonly map = new Map<string, V>();
  private readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }
  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.limit) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.map.delete(oldest.value);
    }
  }
  get size(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
}

export const RICH_TEXT_CACHE_LIMIT = 300;
const KATEX_CACHE_LIMIT = 600;
const richTextBlockCache = new LruCache<readonly string[]>(RICH_TEXT_CACHE_LIMIT);
const katexHtmlCache = new LruCache<string>(KATEX_CACHE_LIMIT);
const cacheStats = { blockRenders: 0, katexCalls: 0 };

/** 仅测试使用：渲染次数统计与当前缓存条数。 */
export function richTextCacheStats(): { blockRenders: number; katexCalls: number; size: number } {
  return { ...cacheStats, size: richTextBlockCache.size };
}

/** 仅测试使用：清空缓存和统计。 */
export function resetRichTextCache(): void {
  richTextBlockCache.clear();
  katexHtmlCache.clear();
  cacheStats.blockRenders = 0;
  cacheStats.katexCalls = 0;
}

function renderMathExpression(expression: string, displayMode: boolean, whole: string): string {
  const key = `${displayMode ? "d" : "i"}:${expression}`;
  const cached = katexHtmlCache.get(key);
  if (cached !== undefined) return cached;
  let rendered: string;
  try {
    cacheStats.katexCalls += 1;
    rendered = katex.renderToString(expression, { throwOnError: false, displayMode });
  } catch {
    rendered = escapeHtml(whole);
  }
  katexHtmlCache.set(key, rendered);
  return rendered;
}

const MATH_PLACEHOLDER_WITH_PUNCTUATION_PATTERN = /\uE000MATH(\d+)\uE001([，。；：、！？,.;:!?）)」』】]*)/g;
const MATH_KEEP_MAX_SOURCE_LENGTH = 28;

function keepLastMathBaseWithPunctuation(html: string, punctuation: string): string {
  const htmlOpening = '<span class="katex-html" aria-hidden="true">';
  const start = html.indexOf(htmlOpening);
  if (start < 0 || !html.endsWith("</span></span>")) return `${html}${punctuation}`;

  // Only direct children are line-breaking bases; fractions and other nested
  // structures can contain spans of their own.
  const childrenStart = start + htmlOpening.length;
  const tags = /<span\b[^>]*>|<\/span>/g;
  tags.lastIndex = childrenStart;
  let depth = 0;
  let lastBase = -1;
  let tag: RegExpExecArray | null;
  while ((tag = tags.exec(html))) {
    if (tag[0] === "</span>") {
      if (depth === 0) break;
      depth -= 1;
    } else {
      if (depth === 0 && /class="base"/.test(tag[0])) lastBase = tag.index;
      depth += 1;
    }
  }
  if (lastBase < 0) return `${html}${punctuation}`;

  // Keep the complete accessible MathML in the first KaTeX span. The final
  // visual base gets the same font in a separate, hidden KaTeX span, leaving
  // punctuation in the surrounding text font and accessible to screen readers.
  return `${html.slice(0, lastBase)}</span></span><span class="msc-math-keep"><span class="katex" aria-hidden="true">${htmlOpening}${html.slice(lastBase)}${punctuation}</span>`;
}

function renderRichTextBlocksInternal(value: unknown, { annotateMath = false } = {}): string[] {
  cacheStats.blockRenders += 1;
  const normalized = normalizeEscapedMath(value);
  const text = annotateMath ? normalized : barePowerMathText(normalized);
  const mathHtml: string[] = [];
  // Inline math only; long expressions keep earlier KaTeX line breaks.
  const keepWithPunctuation: boolean[] = [];
  const keepLastBase: boolean[] = [];
  MATH_SEGMENT_PATTERN.lastIndex = 0;
  const protectedText = text.replace(
    MATH_SEGMENT_PATTERN,
    (whole: string, bracketDisplay: string | undefined, parenInline: string | undefined, dollarDisplay: string | undefined, dollarInline: string | undefined) => {
      const rawExpression = bracketDisplay ?? parenInline ?? dollarDisplay ?? dollarInline;
      const expression = normalizeVisualMathExpression(rawExpression);
      const displayMode = bracketDisplay !== undefined || dollarDisplay !== undefined;
      const rendered = renderMathExpression(expression, displayMode, whole);
      // 占位符两侧必须是私用区字符：普通正文里不会出现，也保证 MATH1 不会
      // 匹配到 MATH10 的开头。用转义写法，避免编辑器或格式转换悄悄吞掉不可见字符。
      const placeholder = `\uE000MATH${mathHtml.length}\uE001`;
      const renderedWithSource = annotateMath
        ? `<span class="msc-visual-math-token" contenteditable="false" data-wam-math-index="${mathHtml.length}" data-wam-math-source="${escapeAttribute(whole)}">${rendered}</span>`
        : rendered;
      mathHtml.push(renderedWithSource);
      keepWithPunctuation.push(!annotateMath && !displayMode && expression.length <= MATH_KEEP_MAX_SOURCE_LENGTH);
      keepLastBase.push(!annotateMath && !displayMode && expression.length > MATH_KEEP_MAX_SOURCE_LENGTH);
      return placeholder;
    },
  );

  // 占位符不会跨块（每个占位符是单个 token，不含换行），所以逐块替换与整段替换结果一致。
  return renderBlockList(protectedText).map((block) =>
    mathHtml.length
      ? block.replace(MATH_PLACEHOLDER_WITH_PUNCTUATION_PATTERN, (whole: string, index: string, punctuation: string) => {
          const html = mathHtml[Number(index)];
          if (html === undefined) return whole;
          if (punctuation && keepLastBase[Number(index)]) {
            return keepLastMathBaseWithPunctuation(html, punctuation);
          }
          // 避头尾：句号、逗号不能掉到下一行开头。短的行内公式和紧跟的标点包在一起不换行。
          return punctuation && keepWithPunctuation[Number(index)]
            ? `<span class="msc-math-keep">${html}${punctuation}</span>`
            : `${html}${punctuation}`;
        })
      : block,
  );
}

/**
 * 顶层块（段落、标题、整个列表）各自的 HTML。拼起来等于 renderRichTextHtml。
 * 流式追加文字时，前面完整的块字符串保持不变，调用方据此只更新最后一块。
 */
export function renderRichTextBlocks(value: unknown): readonly string[] {
  const key = String(value ?? "");
  const cached = richTextBlockCache.get(key);
  if (cached) return cached;
  const blocks = Object.freeze(renderRichTextBlocksInternal(value));
  richTextBlockCache.set(key, blocks);
  return blocks;
}

export function renderRichTextHtml(value: unknown): string {
  return renderRichTextBlocks(value).join("");
}

/**
 * 截断只读预览时不能把 LaTeX 公式切在定界符内部；否则下一层 MathText
 * 会把半截公式当普通文本显示，用户就会看到原始 LaTeX。完整公式在截断点
 * 之前仍然保留，跨过截断点的公式整体省略。
 */
export function truncateRichTextPreview(value: unknown, maxLength: number = 180): string {
  const source = normalizeEscapedMath(value);
  const limit = Number.isFinite(maxLength) ? Math.max(2, Math.floor(maxLength)) : 180;
  if (source.length <= limit) return source;

  const ellipsis = "…";
  const hardEnd = limit - ellipsis.length;
  let safeEnd = hardEnd;
  MATH_SEGMENT_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MATH_SEGMENT_PATTERN.exec(source))) {
    const start = match.index;
    const end = MATH_SEGMENT_PATTERN.lastIndex;
    if (start < hardEnd && end > hardEnd) {
      safeEnd = start;
      break;
    }
  }
  return `${source.slice(0, Math.max(0, safeEnd)).trimEnd()}${ellipsis}`;
}

/**
 * 给可视化题目编辑器使用的 HTML。公式仍然按 KaTeX 显示，但每个公式保留
 * 自己的源文本和序号，编辑器序列化时不会把矩阵、上下标等内容降级成乱码字符。
 */
export function renderRichTextEditorHtml(value: unknown): string {
  return renderRichTextBlocksInternal(value, { annotateMath: true }).join("");
}

export interface MathSegment {
  expression: string;
  opening: string;
  closing: string;
  display: boolean;
}

/**
 * 拆出可视化数学输入框需要的公式内容。界面不展示定界符，但保存时要
 * 沿用原公式的行内 / 块级形式，避免一次编辑改变正文排版。
 */
export function unwrapMathSegment(value: unknown): MathSegment {
  const text = normalizeEscapedMath(value);
  const forms: [string, string, boolean][] = [
    ["$$", "$$", true],
    ["\\[", "\\]", true],
    ["\\(", "\\)", false],
    ["$", "$", false],
  ];
  for (const [opening, closing, display] of forms) {
    if (text.startsWith(opening) && text.endsWith(closing)) {
      return {
        expression: text.slice(opening.length, text.length - closing.length),
        opening,
        closing,
        display,
      };
    }
  }
  return { expression: text, opening: "", closing: "", display: false };
}

/** 把数学输入框返回的表达式放回原公式的定界符中。 */
export function wrapMathSegment(expression: unknown, originalSegment: unknown): string {
  const original = unwrapMathSegment(originalSegment);
  const content = String(expression ?? "");
  return content ? `${original.opening}${content}${original.closing}` : "";
}

/** 用可视化编辑器中的公式序号替换原文里的第 N 个公式。 */
export function replaceMathSegmentAt(value: unknown, index: number, replacement: unknown): string {
  const text = normalizeEscapedMath(value);
  if (!Number.isInteger(index) || index < 0) return text;
  let current = 0;
  MATH_SEGMENT_PATTERN.lastIndex = 0;
  return text.replace(MATH_SEGMENT_PATTERN, (whole: string) => {
    const next = current === index ? String(replacement ?? "") : whole;
    current += 1;
    return next;
  });
}

// 保留旧函数名，其他调用方和已有测试继续兼容；实际渲染现在同时处理公式、
// 加粗/斜体和标题/列表分块。
export function renderMathHtml(value: unknown): string {
  return renderRichTextHtml(value);
}
