import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
const theme = read('theme.css');
const mscTheme = read('msc-theme.css');
const scroll = read('ui/ConversationScroll.tsx');

test('teacher reply fades in without changing conversation geometry', () => {
  const scopedRule = mscTheme.match(/\.msc-conversation-scroll\s+\.msc-answer-enter\s*\{([^}]*)\}/);
  assert.ok(scopedRule, 'conversation replies need a scoped animation override');
  assert.match(scopedRule[1], /animation-name:\s*msc-surface-in\s*;/);
  assert.match(scopedRule[1], /animation-timing-function:\s*var\(--ease-out\)\s*;/);

  assert.match(theme, /@keyframes\s+msc-surface-in\s*\{\s*from\s*\{\s*opacity:\s*0;\s*\}\s*to\s*\{\s*opacity:\s*1;\s*\}\s*\}/);
});

test('teacher reply override preserves both reduced-motion overrides', () => {
  assert.match(theme, /:root\[data-motion="reduce"\][\s\S]*?animation:\s*none\s*!important/);
  assert.match(theme, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?animation:\s*none\s*!important/);
});

test('conversation follow still aligns to reply geometry immediately', () => {
  assert.match(scroll, /reply\.getBoundingClientRect\(\)\.top\s*-\s*element\.getBoundingClientRect\(\)\.top\s*\+\s*element\.scrollTop/);
  assert.match(scroll, /function\s+scrollToLatest\(element: HTMLDivElement\)\s*\{\s*setScrollTop\(element, latestScrollTop\(element\)\);\s*\}/);
  assert.match(scroll, /function\s+setScrollTop\(element: HTMLDivElement, top: number\)[\s\S]*?element\.style\.scrollBehavior\s*=\s*"auto";[\s\S]*?element\.scrollTop\s*=\s*top/);
  assert.match(scroll, /if \(followBottomRef\.current\) \{\s*scrollToLatest\(element\);/);
});
