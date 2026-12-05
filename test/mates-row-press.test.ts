import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/teammates/teammatesPage.css', import.meta.url), 'utf8');

test('mates row: 按下态使用略深纸色并保留即时过渡', () => {
  const rowRule = css.match(/\.msc-mates-row\s*\{([\s\S]*?)\}/)?.[1];
  const activeRule =
    css.match(/\.msc-mates-row:active:not\(\.is-active\)\s*\{([\s\S]*?)\}/)?.[1]
    ?? css.match(/\.msc-mates-row:active\s*\{([\s\S]*?)\}/)?.[1];

  assert.ok(rowRule, '缺少 .msc-mates-row 基础规则');
  assert.ok(activeRule, '缺少独立的 .msc-mates-row:active 规则');
  assert.match(rowRule, /transition:\s*background-color\s+var\(--dur-fast\)\s+var\(--ease\)\s*;/);
  assert.match(activeRule, /background:\s*var\(--row-press-bg\)\s*;/);
  const theme = readFileSync(new URL('../src/theme.css', import.meta.url), 'utf8');
  assert.match(theme, /--row-press-bg:\s*color-mix\(in oklab,\s*var\(--ink\)\s+8%,\s*var\(--notebook\)\s*\)\s*;/);
  assert.doesNotMatch(activeRule, /#[0-9a-f]{3,8}\b/i, '按下态不得使用裸 hex 颜色');
  assert.doesNotMatch(activeRule, /transform\s*:/, '按下态不得挤压整行');
});

test('mates row: 不改纸张 token 与字体约定', () => {
  assert.doesNotMatch(css, /--paper\s*:/, '不得在会话行样式里改写 --paper');
  assert.doesNotMatch(css, /Kalam|ZCOOL\s+KuaiLe/, '不得在会话行样式里改写指定字体');
});
