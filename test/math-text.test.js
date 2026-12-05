import test from "node:test";
import assert from "node:assert/strict";
import {
  containsMarkdownSyntax,
  containsMathSyntax,
  normalizeEscapedMath,
  normalizeVisualMathExpression,
  renderMathHtml,
  renderRichTextEditorHtml,
  renderRichTextHtml,
  replaceMathSegmentAt,
  unwrapMathSegment,
  wrapMathSegment,
} from "../src/ui/mathText.ts";

test("Markdown 加粗会渲染成安全的 strong，不显示原始星号或 HTML", () => {
  const source = "这是 **重点内容**，以及 **<img src=x onerror=alert(1)>**。";
  const html = renderRichTextHtml(source);
  assert.equal(containsMarkdownSyntax(source), true);
  assert.match(html, /这是 <strong>重点内容<\/strong>/);
  assert.doesNotMatch(html, /\*\*/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img/);
});

test("加粗内容里的 LaTeX 仍然交给 KaTeX 渲染", () => {
  const html = renderRichTextHtml("结论：**重点是 $x^2$**。");
  assert.match(html, /<strong>重点是 /);
  assert.match(html, /class="katex"/);
  assert.match(html, /<\/strong>/);
});

test("单美元行内公式会渲染成 KaTeX，而不是显示原始反斜杠", () => {
  const source = "答案是 $X^n = \\begin{pmatrix}2^n&0\\\\1&1\\end{pmatrix}$。";
  const html = renderMathHtml(source);
  assert.equal(containsMathSyntax(source), true);
  assert.match(html, /class="katex"/);
  assert.match(html, /答案是/);
});

test("四种公式定界符都能识别，普通美元和残缺公式保持纯文本", () => {
  for (const source of ["$n$", "$$n^2$$", "\\(n\\)", "\\[n^2\\]"]) {
    assert.equal(containsMathSyntax(source), true);
    assert.match(renderMathHtml(source), /class="katex"/);
  }
  assert.equal(containsMathSyntax("费用是 $5"), false);
  assert.equal(containsMathSyntax("公式还没写完 $n"), false);
});

test("公式以外的 HTML 始终转义", () => {
  const html = renderMathHtml("<img src=x onerror=alert(1)> $n$");
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img/);
});

test("模型多转义几层的公式按同一倍数整体缩回，矩阵换行保留合法的双反斜杠", () => {
  // 定界符被多转义了两层（反斜杠翻了 4 倍），公式内部包括矩阵换行的双反斜杠
  // 也跟着翻了 4 倍；恢复后定界符应变回单反斜杠，矩阵换行变回合法的双反斜杠，
  // 而不是简单粗暴地把内部反斜杠只减半。
  const source = String.raw`\\\\(X = \\\\begin{pmatrix}1 & 0 \\\\\\\\ 0 & 1\\\\end{pmatrix}\\\\)`;
  const normalized = normalizeEscapedMath(source);
  assert.equal(normalized, String.raw`\(X = \begin{pmatrix}1 & 0 \\ 0 & 1\end{pmatrix}\)`);
  assert.equal(containsMathSyntax(source), true);
  assert.match(renderMathHtml(source), /class="katex"/);
  assert.doesNotMatch(renderMathHtml(source), /\\\\frac|\\\\begin/);
});

test("可视化编辑器保留公式源文本，不把解码后的矩阵字符写回题目", () => {
  const source = String.raw`矩阵 $X = \begin{pmatrix}1&0\\0&1\end{pmatrix}$。`;
  const html = renderRichTextEditorHtml(source);
  assert.match(html, /class="msc-visual-math-token"/);
  assert.match(html, /contenteditable="false"/);
  assert.match(html, /data-wam-math-source="\$X = \\begin\{pmatrix\}1&amp;0\\\\0&amp;1\\end\{pmatrix\}\$"/);
  assert.equal(
    replaceMathSegmentAt(source, 0, String.raw`$X = \begin{pmatrix}2&0\\0&2\end{pmatrix}$`),
    String.raw`矩阵 $X = \begin{pmatrix}2&0\\0&2\end{pmatrix}$。`,
  );
});

test("可视化公式把 a/b 显示成上下分式，并保留键盘符号", () => {
  assert.equal(normalizeVisualMathExpression("a/b"), String.raw`\frac{a}{b}`);
  assert.equal(
    normalizeVisualMathExpression("(a+b) / (c+d)"),
    String.raw`\frac{(a+b)}{(c+d)}`,
  );
  assert.equal(normalizeVisualMathExpression("x<y"), "x<y");
  assert.equal(normalizeVisualMathExpression("[x]"), "[x]");
  assert.match(renderMathHtml("$a/b$"), /katex/);
  assert.equal(unwrapMathSegment("$a/b$").expression, "a/b");
  assert.equal(wrapMathSegment("", "$a/b$"), "");
  assert.equal(wrapMathSegment(String.raw`\frac{a}{b}`, "$a/b$"), String.raw`$\frac{a}{b}$`);
});

// 回归：公式占位符曾在 JS→TS 转换时丢掉两侧的私用区字符，变成裸的 MATHn，
// 导致第 11 个公式起被 MATH1 误替换、正文里的 "MATH0" 也被换成公式。
const annotations = (html) => [...html.matchAll(/<annotation[^>]*>(.*?)<\/annotation>/g)].map((match) => match[1]);

test("十个以上公式各自渲染，不会被前缀相同的占位符串掉", () => {
  const text = Array.from({ length: 12 }, (_, index) => `第${index}步 $x_{${index}}$`).join("，");
  const expected = Array.from({ length: 12 }, (_, index) => `x_{${index}}`);
  for (const render of [renderRichTextHtml, renderRichTextEditorHtml, renderMathHtml]) {
    const html = render(text);
    assert.deepEqual(annotations(html).filter((tex) => tex.startsWith("x_")).slice(0, 12), expected, render.name);
    assert.doesNotMatch(html, /||MATH\d/, `${render.name} 残留占位符`);
  }
});

test("正文里本来就写着 MATH0 时原样保留", () => {
  for (const render of [renderRichTextHtml, renderRichTextEditorHtml, renderMathHtml]) {
    const html = render("文字里写着 MATH0 这个词，公式 $a+b$");
    assert.match(html.replace(/<[^>]+>/g, ""), /文字里写着 MATH0 这个词/, render.name);
  }
});

test("占位符源码使用转义的私用区字符，不依赖不可见字符原样保存", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/ui/mathText.ts", import.meta.url), "utf8");
  assert.match(source, /`\\uE000MATH\$\{mathHtml\.length\}\\uE001`/);
});
