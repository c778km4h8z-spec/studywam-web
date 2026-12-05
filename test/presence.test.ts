import test from 'node:test';
import assert from 'node:assert/strict';
import React,{act} from 'react';
import { createServer } from 'vite';
import { mount,window } from './support-dom.ts';

const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',logLevel:'silent'});
const {default:Presence,MotionLayer}=await vite.ssrLoadModule('/src/ui/Presence.tsx');
const {default:useModalFocus}=await vite.ssrLoadModule('/src/ui/useModalFocus.ts');
const {transitionPage}=await vite.ssrLoadModule('/src/ui/pageTransition.ts');
test.after(()=>vite.close());
let reduced=false;
const listeners=new Set<()=>void>();
Object.defineProperty(window,'matchMedia',{configurable:true,value:()=>({matches:reduced,addEventListener:(_type:string,fn:()=>void)=>listeners.add(fn),removeEventListener:(_type:string,fn:()=>void)=>listeners.delete(fn)})});

function Dialog(){
  const ref=useModalFocus(true);
  return React.createElement(MotionLayer,{'data-testid':'layer'},React.createElement('div',{role:'dialog',ref},React.createElement('input',{defaultValue:'retained draft'})));
}
test('presence releases focus immediately, keeps exit paint, cancels unmount on reopen and preserves the draft',async()=>{
  document.documentElement.style.setProperty('--dur','50ms');
  let open=false;
  const view=await mount(()=>React.createElement('div',null,React.createElement('button',{id:'trigger'},'open'),React.createElement(Presence,null,open?React.createElement(Dialog):null)));
  try {
    (view.find('#trigger') as HTMLElement).focus();open=true;await view.rerender();
    const input=view.find('input') as HTMLInputElement;input.value='student draft';assert.equal(document.activeElement,input);
    open=false;await view.rerender();assert.equal(document.activeElement,view.find('#trigger'));
    assert.equal(view.find('[data-testid=layer]').getAttribute('data-presence'),'exit');
    assert.ok(view.find('[data-testid=layer]').hasAttribute('inert'));assert.equal(view.find('[data-testid=layer]').getAttribute('aria-hidden'),'true');
    open=true;await view.rerender();assert.equal((view.find('input') as HTMLInputElement).value,'student draft');
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,70));});assert.equal(view.findAll('input').length,1);
    open=false;await view.rerender();await act(async()=>{await new Promise(resolve=>setTimeout(resolve,70));});assert.equal(view.findAll('input').length,0);
  } finally {view.unmount();document.documentElement.style.removeProperty('--dur');}
});
test('reduced motion closes immediately, including when the preference changes during exit',async()=>{
  document.documentElement.style.setProperty('--dur','500ms');
  let open=true;
  const view=await mount(()=>React.createElement(Presence,null,open?React.createElement(Dialog):null));
  try {
    open=false;await view.rerender();assert.equal(view.findAll('input').length,1);
    await act(async()=>{reduced=true;listeners.forEach(fn=>fn());});assert.equal(view.findAll('input').length,0);
    open=true;await view.rerender();assert.equal(view.find('[data-testid=layer]').getAttribute('data-presence'),'static');
    open=false;await view.rerender();assert.equal(view.findAll('input').length,0);
  } finally {view.unmount();reduced=false;document.documentElement.style.removeProperty('--dur');}
});
test('page navigation falls back synchronously and rapid transitions only apply the latest destination',async()=>{
  const calls:string[]=[];
  const doc=document as unknown as {startViewTransition?:unknown};
  const original=doc.startViewTransition;
  try {
    doc.startViewTransition=undefined;transitionPage(()=>calls.push('fallback'));assert.deepEqual(calls,['fallback']);
    const updates:Array<()=>void>=[];let skips=0;
    doc.startViewTransition=(update:()=>void)=>{updates.push(update);return {ready:Promise.resolve(),finished:Promise.resolve(),updateCallbackDone:Promise.resolve(),skipTransition:()=>{skips++;}};};
    transitionPage(()=>calls.push('old'));transitionPage(()=>calls.push('latest'));
    updates.forEach(fn=>fn());assert.deepEqual(calls,['fallback','latest']);assert.equal(skips,1);
    reduced=true;transitionPage(()=>calls.push('reduced'));assert.equal(calls.at(-1),'reduced');assert.equal(updates.length,2);
  } finally {doc.startViewTransition=original;reduced=false;}
});
test('page navigation applies rejected callbacks once and skips capture while hidden or reduced',async()=>{
  const calls:string[]=[];
  const doc=document as unknown as {startViewTransition?:unknown;visibilityState:DocumentVisibilityState};
  const original=doc.startViewTransition;
  const visibilityDescriptor=Object.getOwnPropertyDescriptor(document,'visibilityState');
  let visibility:DocumentVisibilityState=document.visibilityState;
  let rejectOld:(reason?:unknown)=>void=()=>{};
  let lateUpdate:(()=>void)|undefined;
  const settle=async()=>{await Promise.resolve();await Promise.resolve();};
  try {
    Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>visibility});
    visibility='visible';
    doc.startViewTransition=(update:()=>void)=>{
      lateUpdate=update;
      return {ready:Promise.resolve(),finished:Promise.resolve(),updateCallbackDone:new Promise<void>((_resolve,reject)=>{rejectOld=reject;}),skipTransition:()=>{}};
    };
    transitionPage(()=>calls.push('recovered'));
    rejectOld(new Error('callback failed'));
    await settle();
    assert.deepEqual(calls,['recovered']);
    lateUpdate?.();
    assert.deepEqual(calls,['recovered']);

    let rejectStale:(reason?:unknown)=>void=()=>{};
    let index=0;
    doc.startViewTransition=(update:()=>void)=>({ready:Promise.resolve(),finished:Promise.resolve(),updateCallbackDone:new Promise<void>((_resolve,reject)=>{if(index++===0)rejectStale=reject;else update();}),skipTransition:()=>{}});
    transitionPage(()=>calls.push('stale'));
    transitionPage(()=>calls.push('current'));
    rejectStale(new Error('superseded'));
    await settle();
    assert.deepEqual(calls,['recovered','current']);

    let rejectAfterApply:(reason?:unknown)=>void=()=>{};
    doc.startViewTransition=(update:()=>void)=>{
      update();
      return {ready:Promise.resolve(),finished:Promise.resolve(),updateCallbackDone:new Promise<void>((_resolve,reject)=>{rejectAfterApply=reject;}),skipTransition:()=>{}};
    };
    transitionPage(()=>calls.push('already-applied'));
    rejectAfterApply(new Error('late callback failure'));
    await settle();
    assert.deepEqual(calls,['recovered','current','already-applied']);

    doc.startViewTransition=()=>{throw new Error('unsupported implementation');};
    transitionPage(()=>calls.push('sync-throw'));
    assert.deepEqual(calls,['recovered','current','already-applied','sync-throw']);

    let apiCalls=0;
    doc.startViewTransition=()=>{apiCalls++;throw new Error('must not capture hidden document');};
    visibility='hidden';
    transitionPage(()=>calls.push('hidden'));
    assert.equal(apiCalls,0);
    reduced=true;
    visibility='visible';
    transitionPage(()=>calls.push('reduced'));
    assert.equal(apiCalls,0);
    assert.deepEqual(calls,['recovered','current','already-applied','sync-throw','hidden','reduced']);
  } finally {doc.startViewTransition=original;if(visibilityDescriptor)Object.defineProperty(document,'visibilityState',visibilityDescriptor);else Reflect.deleteProperty(document,'visibilityState');reduced=false;}
});
test('page snapshot CSS keeps the old image static and fades the new image without shifting it',async()=>{
  const {readFileSync}=await import('node:fs');
  const css=readFileSync(new URL('../src/theme.css',import.meta.url),'utf8');
  assert.match(css,/::view-transition-image-pair\(studywam-page\)\s*\{[^}]*isolation:\s*isolate;/);
  assert.match(css,/::view-transition-old\(studywam-page\)\s*\{[^}]*animation:\s*none;[^}]*mix-blend-mode:\s*normal;/);
  assert.match(css,/::view-transition-new\(studywam-page\)\s*\{[^}]*animation:\s*msc-surface-in var\(--dur\) var\(--ease-out\) both;[^}]*mix-blend-mode:\s*normal;/);
  assert.match(css,/:root\[data-motion="reduce"\]::view-transition-old\(studywam-page\),\s*:root\[data-motion="reduce"\]::view-transition-new\(studywam-page\)\s*\{\s*animation: none !important;/);
  assert.match(css,/::view-transition-old\(studywam-page\),\s*::view-transition-new\(studywam-page\) \{ animation: none !important; \}/);
});
test('a nested surface inherits its closing parent and cannot retain focus or interaction',async()=>{
  document.documentElement.style.setProperty('--dur','50ms');let open=false;
  const view=await mount(()=>React.createElement('div',null,React.createElement('button',{id:'nested-trigger'},'open'),React.createElement(Presence,null,open?React.createElement(Presence,null,React.createElement(Dialog)):null)));
  (view.find('#nested-trigger') as HTMLElement).focus();open=true;await view.rerender();
  try {
    open=false;await view.rerender();assert.equal(view.find('[data-testid=layer]').getAttribute('data-presence'),'exit');assert.ok(view.find('[data-testid=layer]').hasAttribute('inert'));
    assert.equal(document.activeElement,view.find('#nested-trigger'));await act(async()=>{await new Promise(resolve=>setTimeout(resolve,70));});assert.equal(view.findAll('input').length,0);
  } finally {view.unmount();document.documentElement.style.removeProperty('--dur');}
});
