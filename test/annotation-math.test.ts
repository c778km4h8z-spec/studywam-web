import test from "node:test";
import assert from "node:assert/strict";
import { annotationMathText } from "../src/ui/annotationMath.ts";
import { renderRichTextHtml } from "../src/ui/mathText.ts";
import { getStudySystemPrompt } from "../cloudflare/compat/_lib/study-prompts.js";

export const screenshotPoint = "通分展开后 -A(2-t^2) 展开成正 A 项应为 +At^2，学生写成 -A t^2 导致系数符号出错";

test("旧批注按完整表达式显示上标，原有正负号与原文不变", () => {
  const prepared = annotationMathText(screenshotPoint);
  assert.equal(prepared, "通分展开后 $-A(2-t^2)$ 展开成正 A 项应为 $+At^2$，学生写成 $-A t^2$ 导致系数符号出错");
  assert.equal(prepared.replaceAll("$", ""), screenshotPoint);
  assert.equal(annotationMathText(prepared), prepared);
  assert.equal((renderRichTextHtml(prepared).match(/<msup>/g) ?? []).length, 3);
});

test("旧批注的下标、分数与根号仍交给现有 KaTeX 管线", () => {
  const html = renderRichTextHtml(annotationMathText(String.raw`检查 a_1、\frac{a_1}{\sqrt{x^2}} 与 \sqrt[3]{x_2}`));
  for (const tag of ["msub", "mfrac", "msqrt", "msup", "mroot"]) assert.match(html, new RegExp(`<${tag}>`));
  assert.doesNotMatch(html, /katex-error/);
});

test("已有四种公式定界符和多层转义公式逐字保留", () => {
  const source = String.raw`$t^2$、$$\frac{a_1}{2}$$、\(x^2\)、\[\sqrt{x}\]、\\(y_2\\)`;
  assert.equal(annotationMathText(source), source);
});

test("代码、路径、标识符和普通中英文不被当作数学", () => {
  for (const source of [
    "代码 `x^2` 和 ``a_1``，普通中文与 ordinary English 保持原样",
    "```ts\nconst file_name = x^2;\n```",
    "```ts\nconst x = y^2;\n代码尚未结束",
    "version^2 build_number src/x^2.ts https://example.invalid/x^2 C++，负数 -9",
    '<code>x^2</code><pre>a_1</pre><img data-value="x^2">',
  ]) assert.equal(annotationMathText(source), source);
  assert.equal(annotationMathText("Check x^2 and y_1 again"), "Check $x^2$ and $y_1$ again");
});

test("残缺公式及 120 字边界保持可读，不补造定界符或数学内容", () => {
  for (const formula of ["$x^2", "$$x^2", String.raw`\(x^2`, "t^{2", "x^2+", String.raw`\frac{x^2}{`, "(2-t^2"]) {
    const source = `未完成：${formula}`;
    assert.equal(annotationMathText(source), source);
  }
  const complete = "字".repeat(115) + "$x^2$";
  assert.equal(complete.length, 120);
  assert.equal(annotationMathText(complete), complete);
  const cut = ("字".repeat(117) + "$x^2$").slice(0, 120);
  assert.equal(annotationMathText(cut), cut);
  const html = renderRichTextHtml(annotationMathText(cut));
  assert.ok(html.includes("$x^"));
  assert.doesNotMatch(html, /class="katex"/);
});

test("恶意 HTML 和 KaTeX 命令没有执行权限", () => {
  const html = renderRichTextHtml(annotationMathText(String.raw`<img src=x onerror=alert(1)> $\href{javascript:alert(1)}{x}$ 与 x^2 <script>alert(1)</script>`));
  assert.doesNotMatch(html, /<img|<script|href="javascript:/);
  assert.match(html, /&lt;img/);
  assert.match(html, /<msup>/);
});

test("节点提示词示例是合法 JSON，stuckPoint 内数学也有完整定界符", () => {
  const prompt = getStudySystemPrompt("math", "solve");
  assert.equal(typeof prompt, "string");
  const examples = [...prompt!.matchAll(/<node-evaluation>(.*?)<\/node-evaluation>/g)]
    .map(match => JSON.parse(match[1])).filter(item => item.stuckPoint);
  assert.ok(examples.length > 0);
  assert.equal(examples[0].stuckPoint, "把 $(-3)^2$ 算成了 $-9$，负号没有一起平方");
  assert.match(prompt!, /stuckPoint 内的数学内容同样必须写成 \$\.\.\.\$ 行内公式/);
});
