import test from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { createServer } from 'vite';
import { mount } from './support-dom.ts';

test('feedback shortcuts reveal and focus the prefilled follow-up without scrolling the shell or sending it', async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  const previous = HTMLElement.prototype.scrollIntoView;
  const scrolled: HTMLElement[] = [];
  HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this); };
  let sends = 0;
  try {
    const { default: ExplainPage } = await vite.ssrLoadModule('/src/explain/ExplainPage.tsx');
    const noop = () => {};
    const Wrapper = () => {
      const [input, setInput] = useState('');
      return React.createElement(ExplainPage, {
        SUBJECTS: { math: { label: 'Math' } }, subject: 'math', entitlement: {}, handleTabChange: noop,
        explainProblem: 'x + 2 = 5', setExplainProblem: noop, explainImages: [], maxImagesThisTurn: 4,
        handleExplainImageSelect: noop, setExplainImages: noop, explainText: 'x = 5', setExplainText: noop,
        handleCheckExplain: noop, explainFeedback: JSON.stringify({ verdict: 'Check this', correct: [], missed: ['Missing subtraction'], next: 'Subtract two' }),
        explainMessages: [], onToggleExplainSessionCompleted: noop, explainFollowUpInput: input,
        setExplainFollowUpInput: setInput, handleExplainFollowUp: () => { sends++; }, onStopExplain: noop,
        UsageBlockedNotice: () => null, VoiceInputButton: () => null,
        MathText: ({ text }: { text: string }) => React.createElement('span', null, text),
      });
    };
    const view = await mount(() => React.createElement(Wrapper));
    try {
      assert.equal(view.findAll('.paper-explain-followup').length, 0);
      assert.equal(view.findAll('.msc-feedback-block').length, 0);
      const input = view.find('.msc-followup-composer input') as HTMLInputElement;
      await view.click('.msc-missed-item-actions button');
      assert.ok(input.value.includes('Missing subtraction'));
      // 比较 DOM 节点用 assert.ok(===)：assert.equal 失败时会把整棵 DOM 序列化进差异，直接吃光内存被内核杀掉。
      assert.ok(document.activeElement === input);
      // #537 起聚焦用 preventScroll 且不再 scrollIntoView，避免卷动外壳。
      assert.equal(scrolled.length, 0);
      assert.equal(sends, 0);
      assert.equal(view.findAll('.msc-btn-primary').length, 1);
    } finally { view.unmount(); }
  } finally { HTMLElement.prototype.scrollIntoView = previous; await vite.close(); }
});
