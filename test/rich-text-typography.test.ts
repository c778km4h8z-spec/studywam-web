import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { renderRichTextBlocks, renderRichTextHtml, renderRichTextEditorHtml } from "../src/ui/mathText.ts";

test("整段只有一句加粗时按小标题排，句子里的加粗不算", () => {
  assert.match(renderRichTextHtml("**第一步：先看已知条件**"), /^<p class="msc-richtext-lead"><strong>第一步：先看已知条件<\/strong><\/p>$/);
  assert.match(renderRichTextHtml("**小结**："), /^<p class="msc-richtext-lead">/);
  assert.match(renderRichTextHtml("这里**顶点横坐标**是关键。"), /^<p>这里<strong>顶点横坐标<\/strong>是关键。<\/p>$/);
  assert.match(renderRichTextHtml("**甲**和**乙**"), /^<p>/);
  // 两行的段落不是小标题
  assert.match(renderRichTextHtml("**第一步**\n接着往下写"), /^<p><strong>/);
});

test("短的行内公式和紧跟的标点包在一起不换行", () => {
  const html = renderRichTextHtml("得到 $b=-a$。然后 $c=2$，再看");
  assert.equal((html.match(/<span class="msc-math-keep">/g) || []).length, 2);
  assert.match(html, /<span class="msc-math-keep"><span class="katex">[\s\S]*?<\/span>。<\/span>然后/);
  // 后面不是标点就不包
  assert.doesNotMatch(renderRichTextHtml("得到 $b=-a$ 然后"), /msc-math-keep/);
  // 块级公式不包
  assert.doesNotMatch(renderRichTextHtml("所以 $$f(x)=2x^2$$。"), /msc-math-keep/);
});

const longMath = String.raw`f(x)=2x^2-2x+2=2\left(x-\frac{1}{2}\right)^2+\frac{3}{2}`;

test("长行内公式只绑定最后一个 base 与标点，保留前面的断行点及完整 MathML", () => {
  for (const [opening, closing] of [["$", "$"], ["\\(", "\\)"]]) {
    const source = `${opening}${longMath}${closing}`;
    const before = new JSDOM(renderRichTextHtml(source)).window.document;
    const document = new JSDOM(renderRichTextHtml(`所以 ${source}。）」然后`)).window.document;
    const keep = document.querySelector(".msc-math-keep")!;
    assert.equal(document.querySelectorAll(".msc-math-keep").length, 1);
    assert.equal(keep.querySelectorAll(".base").length, 1);
    assert.equal(keep.querySelector(".base")?.outerHTML, [...before.querySelectorAll(".katex-html > .base")].at(-1)?.outerHTML);
    const earlierBases = document.querySelectorAll(".katex-html > .base");
    assert.ok(earlierBases.length > 1);
    assert.deepEqual([...earlierBases].map((base) => base.outerHTML), [...before.querySelectorAll(".katex-html > .base")].map((base) => base.outerHTML));
    for (const base of [...earlierBases].slice(0, -1)) assert.equal(base.closest(".msc-math-keep"), null);
    assert.equal(document.querySelectorAll("math").length, 1);
    assert.equal(document.querySelector("math")?.outerHTML, before.querySelector("math")?.outerHTML);
    assert.equal(keep.lastChild?.textContent, "。）」");
    assert.equal(keep.closest('[aria-hidden="true"]'), null);
    assert.equal(keep.querySelector(".katex")?.getAttribute("aria-hidden"), "true");
    assert.equal(keep.nextSibling?.textContent, "然后");
  }
});

test("长公式无标点、块级公式和编辑器仍不绑定", () => {
  assert.doesNotMatch(renderRichTextHtml(`$${longMath}$ 然后`), /msc-math-keep/);
  for (const source of [`$$${longMath}$$。`, `\\[${longMath}\\]。`]) {
    assert.doesNotMatch(renderRichTextHtml(source), /msc-math-keep/);
  }
  for (const source of ["$b=-a$。", `$${longMath}$。`]) {
    const html = renderRichTextEditorHtml(source);
    assert.doesNotMatch(html, /msc-math-keep/);
    assert.match(html, /msc-visual-math-token/);
  }
});

test("长源码只有一个 base 时仍绑定，渲染缓存不混入上次标点", () => {
  const expression = String.raw`\frac{123456789012345}{987654321098765}`;
  for (const punctuation of ["。", ",!?", ""]) {
    const document = new JSDOM(renderRichTextHtml(`$${expression}$${punctuation}`)).window.document;
    assert.equal(document.querySelectorAll(".base").length, 1);
    assert.equal(document.querySelectorAll(".msc-math-keep").length, punctuation ? 1 : 0);
    if (punctuation) assert.equal(document.querySelector(".msc-math-keep")?.lastChild?.textContent, punctuation);
  }
});

test("长公式解析失败时保留错误输出和标点，不制造无效结构", () => {
  const document = new JSDOM(renderRichTextHtml(String.raw`$\frac{123456789012345678901234567890$。然后`)).window.document;
  assert.equal(document.querySelectorAll(".katex-error").length, 1);
  assert.equal(document.querySelectorAll(".msc-math-keep").length, 0);
  assert.ok(document.querySelector("p")?.textContent?.endsWith("。然后"));
});

test("流式前缀：小标题闭合前后只影响它自己那一块", () => {
  const before = renderRichTextBlocks("先说结论。\n\n**第一步");
  const after = renderRichTextBlocks("先说结论。\n\n**第一步**");
  assert.equal(before[0], after[0]);
  assert.match(after[1], /msc-richtext-lead/);
});

test("不合成假粗体：中文手写体只有一个字重", () => {
  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  assert.match(css, /html\s*\{[^}]*font-synthesis-weight:\s*none/);
  const theme = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");
  // 句内重点靠荧光笔底色，小标题靠字号与行首短划，都不依赖粗体
  assert.match(theme, /\.msc-richtext strong\s*\{[^}]*background:\s*linear-gradient/);
  assert.match(theme, /\.msc-richtext p\.msc-richtext-lead::before\s*\{[^}]*background:\s*var\(--wam-accent\)/);
  assert.match(theme, /\.msc-math-keep\s*\{\s*white-space:\s*nowrap/);
});
