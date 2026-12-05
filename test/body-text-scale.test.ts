import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, type Rule } from 'postcss';
import { JSDOM } from 'jsdom';
import { pixelFontSize, shorthandFontSize } from './helpers/cssFontSize.ts';

const read = (file: string): string => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
const rule = (file: string, selector: string): Rule => {
  let found: Rule | undefined;
  parse(read(file)).walkRules(candidate => {
    if (candidate.selectors.includes(selector)) {
      if (!found) found = candidate.clone();
      else found.append(...candidate.nodes.map(node => node.clone()));
    }
  });
  assert.ok(found, `${file} missing ${selector}`);
  return found;
};
const value = (block: Rule, property: string): string | undefined => {
  let result: string | undefined;
  block.walkDecls(property, declaration => { result = declaration.value; });
  return result;
};
const size = (block: Rule): string | undefined => value(block, 'font-size') ?? shorthandFontSize(value(block, 'font') ?? '') ?? undefined;
const scaled = (pixels: number): string => `calc(${pixels}px * var(--text-scale))`;

test('reading surfaces scale their pixel sizes once and fixed leading follows the same scale', () => {
  const surfaces: Array<[string, string, number, number?]> = [
    ['paper-solve.css', '.paper-solve-page .msc-line-question', 18, 28],
    ['paper-solve.css', '.paper-solve-page .msc-line-answer', 18, 28],
    ['paper-solve.css', '.paper-solve-page .msc-line-problem', 16],
    ['paper-solve.css', '.paper-question-card', 16],
    ['msc-theme.css', '.msc-bubble', 14.5],
    ['explain/paperExplain.css', '.msc-explain-page .msc-problem-bar-summary', 17, 28],
    ['explain/paperExplain.css', '.msc-explain-page .msc-explain-annotated-source', 18, 28],
    ['explain/paperExplain.css', '.msc-explain-page .msc-explain-annotation-comment', 17, 28],
    ['explain/paperExplain.css', '.paper-explain-takeaway', 16, 28],
  ];
  for (const [file, selector, pixels, leading] of surfaces) {
    const block = rule(file, selector);
    assert.equal(size(block), scaled(pixels), selector);
    for (const scale of [0.92, 1, 1.15]) assert.equal(pixelFontSize(size(block)!, scale), pixels * scale);
    if (leading) {
      const lineHeight = value(block, 'line-height') ?? value(block, 'font')?.split('/')[1].replace(/ var\(--ui\)$/, '');
      assert.equal(lineHeight, scaled(leading), `${selector} leading`);
    }
  }
  assert.equal(value(rule('paper-solve.css', '.paper-solve-page .msc-line-list .msc-richtext p'), 'line-height'), scaled(28));
  assert.equal(value(rule('msc-theme.css', '.msc-bubble'), 'line-height'), '1.6');
  const questionSizes: string[] = [];
  parse(read('msc-theme.css')).walkDecls('--msc-question-size', declaration => { questionSizes.push(declaration.value); });
  assert.deepEqual(questionSizes, [scaled(17.5), scaled(18.5)]);
});

test('chat, book study, teammates, multiplayer and explain history inherit the scaled body token once', () => {
  for (const [file, selector, leading] of [
    ['msc-theme.css', '.msc-working-line.is-chat .msc-line-chat-ask', '1.75'],
    ['msc-theme.css', '.msc-working-line.is-chat .msc-line-reply', '1.75'],
    ['msc-theme.css', '.msc-working-line.is-chat .msc-line-answer.is-chat', '1.75'],
    ['msc-theme.css', '.msc-line-feedback', '1.75'],
    ['msc-theme.css', '.msc-redo-problem-copy', '1.7'],
    ['teammates/teammates.css', '.msc-teammates-message', '1.75'],
    ['teammates/teammates.css', '.msc-teammates-preview', '1.75'],
    ['explain/paperExplain.css', '.paper-explain-old-messages > article', scaled(28)],
  ]) {
    const block = rule(file, selector);
    assert.equal(size(block), 'var(--body-min)', selector);
    assert.equal(value(block, 'line-height'), leading, selector);
  }
  assert.match(read('chat/ChatPage.tsx'), /has-notebook-study-chat/);
  assert.match(read('chat/ChatPage.tsx'), /<ChatMessages[\s\S]*?transcriptMode="chat"/);
  assert.match(read('solve/conversationParts.tsx'), /<WorkingLineTranscript[\s\S]*?mode=\{transcriptMode as TranscriptMode\}/);
  assert.match(read('ui/WorkingLineTranscript.tsx'), /chat \? "msc-line-answer is-chat"/);
  assert.match(read('ui/WorkingLineTranscript.tsx'), /chat \? "msc-line-reply"/);
  assert.match(read('multiplayer/RoomView.tsx'), /className="msc-teammates-message msc-room-ai"/);
  assert.match(read('multiplayer/RoomView.tsx'), /className=\{`msc-teammates-message/);
});

test('later paper and phone styles cannot replace chat, book or teammate body sizes', () => {
  const main = read('main.tsx');
  const files = ['theme.css', 'msc-theme.css', 'paper-solve.css', 'paper-polish.css', 'layout-refresh.css', 'app/phoneSlim.css'];
  for (let i = 1; i < files.length; i += 1) assert.ok(main.indexOf(`"./${files[i - 1]}"`) < main.indexOf(`"./${files[i]}"`));
  const dom = new JSDOM(`<div class="msc-app"><section class="paper-solve-page"><article class="msc-teammates-message"><div class="msc-richtext"><p>message</p></div></article><article class="msc-teammates-preview"><div class="msc-richtext"><p>preview</p></div></article></section><section class="msc-chat-page has-notebook-study-chat"><div class="msc-working-line is-chat"><div class="msc-line-reply"><div class="msc-richtext"><p>reply</p></div></div><div class="msc-line-answer is-chat"><div class="msc-richtext"><p>student</p></div></div></div></section></div>`);
  const bodies = dom.window.document.querySelectorAll('article, .msc-line-reply, .msc-line-answer, .msc-richtext, p');
  for (const file of files.slice(2).concat('multiplayer/multiplayer.css', 'notebookStudy/notebookStudy.css')) {
    parse(read(file)).walkRules(block => {
      if (!value(block, 'font-size') && !value(block, 'font')) return;
      for (const selector of block.selectors) {
        for (const element of bodies) assert.equal(element.matches(selector), false, `${file}: ${selector} replaces reading font`);
      }
    });
  }
  dom.window.close();
});

test('buttons, speaker labels, navigation and input zoom protection retain their own sizes', () => {
  for (const [file, selector, pixels] of [
    ['paper-solve.css', '.paper-text-button', '17px'],
    ['teammates/teammates.css', '.msc-teammates-message > strong', '13px'],
    ['teammates/teammates.css', '.msc-teammates-preview > strong', '13px'],
  ]) assert.equal(size(rule(file, selector)), pixels, selector);
  assert.match(read('msc-theme.css'), /textarea, select \{ font-size: max\(16px, 1em\) !important;/);
  assert.match(read('teammates/teammates.css'), /@media \(max-width: 1023px\) \{\s*\.msc-teammates-composer textarea, \.msc-teammates-memory select \{ font-size: 16px;/);
  assert.match(read('app/phoneSlim.css'), /\.paper-solve-page \.msc-home-composer-input \{[^}]*font-size: 16px;/);
});
