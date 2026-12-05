import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createServer } from 'vite';
import { mount, window } from './support-dom.ts';

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'silent' });
const { default: JumpToLatestButton } = await vite.ssrLoadModule('/src/ui/JumpToLatestButton.tsx');
test.after(() => vite.close());

let reduced = false;
const listeners = new Set<() => void>();
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: () => ({
    matches: reduced,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }),
});

const wait = (duration: number) => act(async () => {
  await new Promise<void>((resolve) => setTimeout(resolve, duration));
});

test('跳到最新按钮先隐藏，显示后保留文案与点击行为，退出时保留同一按钮并按时卸载', async () => {
  document.documentElement.style.setProperty('--dur', '35ms');
  let visible = false;
  let clicks = 0;
  const view = await mount(() => React.createElement(JumpToLatestButton, { visible, onClick: () => { clicks += 1; } }));
  try {
    assert.equal(view.findAll('.msc-jump-to-latest').length, 0);

    visible = true;
    await view.rerender();
    const button = view.find('.msc-jump-to-latest') as HTMLButtonElement;
    assert.equal(button.getAttribute('data-presence'), 'enter');
    assert.equal(button.getAttribute('aria-label'), button.title);
    assert.ok(button.getAttribute('aria-label'));
    await view.click('.msc-jump-to-latest');
    assert.equal(clicks, 1);

    visible = false;
    await view.rerender();
    assert.equal(view.find('.msc-jump-to-latest'), button);
    assert.equal(button.getAttribute('data-presence'), 'exit');
    assert.equal(button.getAttribute('aria-hidden'), 'true');
    assert.ok(button.hasAttribute('inert'));
    await wait(55);
    assert.equal(view.findAll('.msc-jump-to-latest').length, 0);
  } finally {
    view.unmount();
    document.documentElement.style.removeProperty('--dur');
  }
});

test('跳到最新按钮快速重显会取消退出卸载且只保留一个按钮', async () => {
  document.documentElement.style.setProperty('--dur', '35ms');
  let visible = true;
  const view = await mount(() => React.createElement(JumpToLatestButton, { visible, onClick: () => {} }));
  try {
    const button = view.find('.msc-jump-to-latest');
    visible = false;
    await view.rerender();
    assert.equal(button.getAttribute('data-presence'), 'exit');

    visible = true;
    await view.rerender();
    assert.equal(view.findAll('.msc-jump-to-latest').length, 1);
    assert.equal(view.find('.msc-jump-to-latest'), button);
    assert.equal(button.getAttribute('data-presence'), 'enter');
    await wait(55);
    assert.equal(view.findAll('.msc-jump-to-latest').length, 1);
  } finally {
    view.unmount();
    document.documentElement.style.removeProperty('--dur');
  }
});

test('减少动态效果时按钮使用 static Presence，并在隐藏时立即卸载', async () => {
  reduced = true;
  let visible = true;
  const view = await mount(() => React.createElement(JumpToLatestButton, { visible, onClick: () => {} }));
  try {
    const button = view.find('.msc-jump-to-latest');
    assert.equal(button.getAttribute('data-presence'), 'static');
    visible = false;
    await view.rerender();
    assert.equal(view.findAll('.msc-jump-to-latest').length, 0);
  } finally {
    view.unmount();
    reduced = false;
    listeners.clear();
  }
});
