import test from 'node:test';
import assert from 'node:assert/strict';
import React,{act} from 'react';
import {createServer} from 'vite';
import {mount,window} from './support-dom.ts';
const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',logLevel:'silent'});
const {default:Transcript}=await vite.ssrLoadModule('/src/ui/WorkingLineTranscript.tsx');
const {default:NodeMark}=await vite.ssrLoadModule('/src/ui/NodeMark.tsx');
test.after(()=>vite.close());
let reduced=false;
Object.defineProperty(window,'matchMedia',{configurable:true,value:()=>({matches:reduced,addEventListener(){},removeEventListener(){}})});
const MathText=({text}:{text:string})=>React.createElement('span',null,text);
test('first visible answer enters once, streaming retains its element, and pending paint exits inert',async()=>{
  document.documentElement.style.setProperty('--dur','40ms');
  let text='';let pending=true;
  const view=await mount(()=>React.createElement(Transcript,{MathText,messages:[{id:'u1',role:'user',displayText:'question'},{id:'a1',role:'assistant',displayText:text}],pendingIndicator:pending?'thinking':null,pendingContext:{active:pending,answerStarted:!pending},thinkingSecondsById:{a1:3}}));
  try {
    assert.equal(view.findAll('.msc-answer-enter').length,0);
    assert.equal(view.findAll('.msc-student-enter').length,1);
    text='First';pending=false;await view.rerender();
    const answer=view.find('.msc-answer-enter');assert.match(answer.textContent||'',/First/);assert.ok(answer.querySelector('.msc-line-thought'));
    const residue=view.find('.msc-line-item-pending');assert.equal(residue.querySelector('.msc-bounce')?.getAttribute('data-motion'),'gather');const residueRow=residue.closest('li')!;/* #378 起 inert / aria-hidden 挂在外层 li */assert.ok(residueRow.hasAttribute('inert'));assert.equal(residueRow.getAttribute('aria-hidden'),'true');
    text='First, then more';await view.rerender();assert.equal(view.find('.msc-answer-enter'),answer);
    /* gather 600ms 之后 #378 又加了 pendingPresence 的缓出，所以轮询到消失（最多 2s）而不是死等 650ms */for(let waited=0;waited<2000&&view.findAll('.msc-line-item-pending').length>0;waited+=100){await act(async()=>{await new Promise(resolve=>setTimeout(resolve,100));});}assert.equal(view.findAll('.msc-line-item-pending').length,0);
  } finally {view.unmount();document.documentElement.style.removeProperty('--dur');}
});
test('reduced motion renders no conversation animation classes and removes pending immediately',async()=>{
  reduced=true;let pending=true;
  const view=await mount(()=>React.createElement('div',null,React.createElement(Transcript,{MathText,messages:[{role:'user',displayText:'question'},{role:'assistant',displayText:'answer'}],pendingIndicator:pending?'thinking':null}),React.createElement(NodeMark,{state:'got_it'})));
  try {
    assert.equal(view.findAll('.msc-answer-enter,.msc-student-enter,.msc-node-confirm').length,0);
    pending=false;await view.rerender();assert.equal(view.findAll('.msc-line-item-pending').length,0);
  } finally {view.unmount();reduced=false;}
});
test('node confirmation preserves accessible state and only replaces the glyph when state changes',async()=>{
  let state='open';const view=await mount(()=>React.createElement(NodeMark,{state,context:'student reasoning'}));
  try {
    assert.equal(view.findAll('.msc-node-confirm').length,0);state='got_it';await view.rerender();const glyph=view.find('.msc-node-confirm');
    await view.rerender();assert.equal(view.find('.msc-node-confirm'),glyph);
    assert.match(view.find('.msc-visually-hidden').textContent||'',/student reasoning/);
    state='stuck';await view.rerender();assert.notEqual(view.find('.msc-node-confirm'),glyph);assert.equal(view.find('.msc-node-mark').getAttribute('data-node-state'),'stuck');
  } finally {view.unmount();}
});
