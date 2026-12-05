import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  RICH_TEXT_CACHE_LIMIT,
  renderRichTextBlocks,
  renderRichTextHtml,
  resetRichTextCache,
  richTextCacheStats,
} from "../src/ui/mathText.ts";
import { syncRichTextBlocks } from "../src/ui/richTextBlocksDom.ts";
import { sameValue, turnRowPropsEqual } from "../src/ui/turnRowEquality.ts";
import { turnsFromMessages } from "../src/ui/workingLineModel.ts";

const SAMPLES = [
  "纯文本一段\n\n第二段",
  "这是 **加粗** 和 *斜体* 文字",
  "# 标题\n\n正文 $x^2+1$ 结束",
  "1. 第一条 $a$\n2. 第二条\n3. 第三条\n\n- 无序\n- 列表",
  "块级：\n$$\\frac{a}{b}\n= c$$\n\n之后 \\[x=1\\] 与 \\(y\\)",
  "未闭合 $x^2 + 未完",
  "未闭合块 $$\\frac{1}{2",
  "第一行\n第二行软换行\n\n\n第三段 <b>html</b> & 'q'",
  "$a$ $b$ $a$ \\ce{H2O} $\\ce{H2O}$",
];

test("相同文本第二次渲染不再调用 KaTeX 或重新分块", () => {
  resetRichTextCache();
  const text = "先看 $x^2+1$，再看 $$\\frac{a}{b}$$ 与 **重点**";
  const first = renderRichTextHtml(text);
  const stats = richTextCacheStats();
  assert.ok(stats.katexCalls >= 2);
  assert.equal(stats.blockRenders, 1);
  assert.equal(renderRichTextHtml(text), first);
  assert.deepEqual(richTextCacheStats(), stats);
  assert.equal(renderRichTextBlocks(text), renderRichTextBlocks(text));
});

test("缓存有上限，最久没用的文本被淘汰", () => {
  resetRichTextCache();
  const keep = "保留 $k$";
  renderRichTextHtml(keep);
  for (let i = 0; i < RICH_TEXT_CACHE_LIMIT; i += 1) {
    renderRichTextHtml(`第 ${i} 条 $x_${i}$`);
    if (i % 10 === 0) renderRichTextHtml(keep); // 一直在用，不该被淘汰
  }
  assert.equal(richTextCacheStats().size, RICH_TEXT_CACHE_LIMIT);
  const before = richTextCacheStats().blockRenders;
  renderRichTextHtml(keep);
  assert.equal(richTextCacheStats().blockRenders, before, "常用文本仍在缓存里");
  renderRichTextHtml("第 0 条 $x_0$");
  assert.equal(richTextCacheStats().blockRenders, before + 1, "最老的一条已被淘汰，需要重新渲染");
});

test("分块渲染拼接后与整段渲染一致，且 DOM 增量更新后与整段一致", () => {
  const dom = new JSDOM("<!doctype html><body></body>");
  (globalThis as { document?: Document }).document = dom.window.document;
  try {
    for (const sample of SAMPLES) {
      const container = dom.window.document.createElement("div");
      let previous: readonly string[] = renderRichTextBlocks("");
      container.innerHTML = previous.join("");
      for (let i = 0; i <= sample.length; i += 1) {
        const prefix = sample.slice(0, i);
        const blocks = renderRichTextBlocks(prefix);
        assert.equal(blocks.join(""), renderRichTextHtml(prefix));
        syncRichTextBlocks(container as unknown as HTMLElement, previous, blocks);
        previous = blocks;
        const fresh = dom.window.document.createElement("div");
        fresh.innerHTML = renderRichTextHtml(prefix);
        assert.equal(container.innerHTML, fresh.innerHTML, `前缀 ${JSON.stringify(prefix)}`);
        assert.equal(container.textContent, fresh.textContent);
      }
    }
  } finally {
    delete (globalThis as { document?: Document }).document;
  }
});

test("每个块是单个顶层元素，列表整体算一块", () => {
  const blocks = renderRichTextBlocks("# 标题\n\n段落 $x$\n\n1. 一\n2. 二\n\n- 甲\n- 乙");
  assert.equal(blocks.length, 4);
  assert.match(blocks[0], /^<p class="msc-richtext-heading">/);
  assert.match(blocks[1], /^<p>段落 <span class="katex">/);
  assert.match(blocks[2], /^<ol><li>一<\/li><li>二<\/li><\/ol>$/);
  assert.match(blocks[3], /^<ul>/);
});

test("流式追加文字时，已完成的块保持不变，只有最后一块变化", () => {
  const paragraphs = ["第一段 $x^2$ 已经完整。", "第二段 **加粗** 也完整。", "$$\\frac{a}{b}$$", "第四段正在出字"];
  const full = paragraphs.join("\n\n");
  let previous: readonly string[] = [];
  for (let i = 1; i <= full.length; i += 1) {
    const blocks = renderRichTextBlocks(full.slice(0, i));
    for (let b = 0; b < previous.length - 1; b += 1) {
      assert.equal(blocks[b], previous[b], `第 ${b} 块在长度 ${i} 时不应变化`);
    }
    previous = blocks;
  }
  assert.equal(previous.length, 4);
});

test("历史轮次在只改最后一条消息文本时 props 比较相等，最后一轮不相等", () => {
  const history = Array.from({ length: 5 }, (_, i) => [
    { id: `u${i}`, role: "user", text: `问题 ${i} $x_${i}$` },
    { id: `a${i}`, role: "assistant", text: `回答 ${i}`, diagrams: [{ kind: "line", pending: false }] },
  ]).flat();
  const messagesA = [...history, { id: "u5", role: "user", text: "再问" }, { id: "a5", role: "assistant", text: "正在" }];
  const messagesB = [...history.map(m => ({ ...m })), { id: "u5", role: "user", text: "再问" }, { id: "a5", role: "assistant", text: "正在出字更多" }];
  const a = turnsFromMessages(messagesA, "chat");
  const b = turnsFromMessages(messagesB, "chat");
  assert.equal(a.length, b.length);
  const rowProps = (turn: (typeof a)[number], onAction: () => void) => ({ turn, mode: "chat", animate: true, onAction });
  const stable = () => {};
  let rerenders = 0;
  a.forEach((turn, i) => {
    if (!turnRowPropsEqual(rowProps(turn, stable), rowProps(b[i], stable))) rerenders += 1;
  });
  assert.equal(rerenders, 1, "只有正在出字的最后一轮重渲染");
  assert.equal(turnRowPropsEqual(rowProps(a[0], stable), rowProps(b[0], () => {})), false, "回调引用变了就必须重渲染");
  assert.equal(turnRowPropsEqual(rowProps(a[0], stable), { ...rowProps(b[0], stable), animate: false }), false);
});

test("sameValue 按内容比较并限制深度", () => {
  assert.equal(sameValue({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }), true);
  assert.equal(sameValue({ a: 1 }, { a: 2 }), false);
  assert.equal(sameValue([1], [1, 2]), false);
  assert.equal(sameValue({ a: undefined }, {}), false);
  let deep: unknown = {};
  let deep2: unknown = {};
  for (let i = 0; i < 20; i += 1) { deep = { n: deep }; deep2 = { n: deep2 }; }
  assert.equal(sameValue(deep, deep2), false);
});
