import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {createServer} from 'vite';
import {window} from './support-dom.ts';
const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',logLevel:'silent'});
const {default:useMotionItems}=await vite.ssrLoadModule('/src/ui/useMotionItems.ts');
const {default:MotionRow}=await vite.ssrLoadModule('/src/ui/MotionRow.tsx');
const {default:MotionSwap}=await vite.ssrLoadModule('/src/ui/MotionSwap.tsx');
// Vite SSR caches global timer references. Use one clock for the complete file
// rather than replacing setTimeout between cases and stranding later callbacks
// in an earlier test's timer queue. Each view's unmount still cancels its timers.
test.before(()=>mock.timers.enable({apis:['setTimeout'],now:0}));
test.after(async()=>{mock.timers.reset();await vite.close();});
let reduced=false;
const motionListeners=new Set<(event:MediaQueryListEvent)=>void>();
Object.defineProperty(window,'matchMedia',{configurable:true,value:()=>({matches:reduced,addEventListener:(_type:string,listener:(event:MediaQueryListEvent)=>void)=>motionListeners.add(listener),removeEventListener:(_type:string,listener:(event:MediaQueryListEvent)=>void)=>motionListeners.delete(listener)})});
function setReducedMotion(value:boolean) {
  reduced=value;
  act(()=>{for(const listener of [...motionListeners])listener({matches:value} as MediaQueryListEvent);});
}
type Item={id:string;text:string};
function List({items,scope}:{items:Item[];scope:string}) {
  const rows=useMotionItems(items,scope);
  return React.createElement('div',null,...rows.map(({item,present}:{item:Item;present:boolean})=>React.createElement(MotionRow,{key:item.id,present},React.createElement('button',{'data-id':item.id},item.text))));
}
// These hooks have synchronous effects. Keep their timer under test control:
// the shared async DOM flush yields real wall time and can outlive a 40ms exit
// before the visual-snapshot assertions run under CI load.
function motionView(render:()=>React.ReactNode) {
  const container=document.createElement('div');document.body.appendChild(container);
  const root=createRoot(container);
  const rerender=()=>act(()=>root.render(render()));
  const find=(selector:string)=>{
    const element=container.querySelector(selector);
    assert.ok(element,`missing motion element: ${selector}`);
    return element;
  };
  rerender();
  return {
    rerender,find,
    findAll:(selector:string)=>Array.from(container.querySelectorAll(selector)),
    html:()=>container.innerHTML,
    click:(selector:string)=>act(()=>{find(selector).dispatchEvent(new window.MouseEvent('click',{bubbles:true,cancelable:true}));}),
    unmount:()=>{act(()=>root.unmount());container.remove();},
  };
}
test('deletion keeps only an inert visual snapshot of the latest item; rapid undo cancels removal without duplicate rows',async()=>{
  const tick=(ms:number)=>act(()=>mock.timers.tick(ms));
  document.documentElement.style.setProperty('--dur','40ms');
  let items=[{id:'a',text:'old'},{id:'b',text:'keep'}];
  const view=motionView(()=>React.createElement(List,{items,scope:'owner:book'}));
  try {
    items=[{id:'a',text:'latest'},items[1]];await view.rerender();
    const original=view.find('[data-id=a]');items=items.slice(1);await view.rerender();
    assert.equal(items.length,1);assert.equal(view.find('[data-id=a]').textContent,'latest');assert.ok(view.find('[data-id=a]').parentElement?.hasAttribute('inert'));
    items=[{id:'a',text:'restored'},...items];await view.rerender();tick(40);
    assert.equal(view.find('[data-id=a]'),original);assert.equal(view.findAll('[data-id=a]').length,1);assert.ok(!original.parentElement?.hasAttribute('inert'));
    items=[];await view.rerender();assert.equal(view.findAll('button').length,2);
    assert.ok(view.findAll('button').every(button=>button.parentElement?.hasAttribute('inert')));
    tick(39);assert.equal(view.findAll('button').length,2);tick(1);assert.equal(view.findAll('button').length,0);
  } finally {view.unmount();document.documentElement.style.removeProperty('--dur');}
});
test('scope changes discard old content immediately and reduced motion has neither residue nor animation classes',async()=>{
  document.documentElement.style.setProperty('--dur','40ms');
  let items=[{id:'a',text:'private old scope'}];let scope='old';
  const view=motionView(()=>React.createElement(List,{items,scope}));
  try {
    items=[];await view.rerender();scope='new';items=[{id:'a',text:'new scope'}];await view.rerender();assert.ok(!view.html().includes('private old scope'));
    reduced=true;items=[];await view.rerender();assert.equal(view.findAll('button').length,0);
    items=[{id:'new',text:'new'}];await view.rerender();assert.equal(view.findAll('.is-entering,.is-leaving').length,0);
  } finally {view.unmount();reduced=false;document.documentElement.style.removeProperty('--dur');}
});
test('MotionRow skips measurement in reduced motion and reconnects when the OS preference changes',async()=>{
  const previousObserver=Object.getOwnPropertyDescriptor(globalThis,'ResizeObserver');
  const previousScrollHeight=Object.getOwnPropertyDescriptor(window.HTMLElement.prototype,'scrollHeight');
  let observes=0,disconnects=0,measurements=0;
  class TestResizeObserver {
    constructor(_callback:ResizeObserverCallback){}
    observe(){observes++;}
    unobserve(){}
    disconnect(){disconnects++;}
  }
  Object.defineProperty(globalThis,'ResizeObserver',{configurable:true,value:TestResizeObserver});
  Object.defineProperty(window.HTMLElement.prototype,'scrollHeight',{configurable:true,get(){measurements++;return 24;}});
  let text='row';
  const view=motionView(()=>React.createElement(MotionRow,{present:true},text));
  try {
    const row=view.find('.msc-motion-row');
    assert.equal(observes,1);assert.equal(measurements,1);assert.ok(row.classList.contains('is-entering'));
    setReducedMotion(true);
    assert.ok(!row.classList.contains('is-entering'));assert.equal(disconnects,1);
    const afterReduce=measurements;text='updated while reduced';await view.rerender();
    assert.equal(observes,1);assert.equal(measurements,afterReduce);
    setReducedMotion(false);
    assert.ok(row.classList.contains('is-entering'));assert.equal(observes,2);assert.equal(measurements,afterReduce+1);
  } finally {
    view.unmount();setReducedMotion(false);motionListeners.clear();
    if(previousObserver)Object.defineProperty(globalThis,'ResizeObserver',previousObserver);else Reflect.deleteProperty(globalThis,'ResizeObserver');
    if(previousScrollHeight)Object.defineProperty(window.HTMLElement.prototype,'scrollHeight',previousScrollHeight);else Reflect.deleteProperty(window.HTMLElement.prototype,'scrollHeight');
  }
});
test('MotionRow does not measure or observe when mounted with reduced motion already enabled',()=>{
  const previousObserver=Object.getOwnPropertyDescriptor(globalThis,'ResizeObserver');
  const previousScrollHeight=Object.getOwnPropertyDescriptor(window.HTMLElement.prototype,'scrollHeight');
  let observes=0,measurements=0;
  class TestResizeObserver { constructor(_callback:ResizeObserverCallback){} observe(){observes++;} unobserve(){} disconnect(){} }
  Object.defineProperty(globalThis,'ResizeObserver',{configurable:true,value:TestResizeObserver});
  Object.defineProperty(window.HTMLElement.prototype,'scrollHeight',{configurable:true,get(){measurements++;return 24;}});
  setReducedMotion(true);
  const view=motionView(()=>React.createElement(MotionRow,{present:true},'row'));
  try {assert.equal(observes,0);assert.equal(measurements,0);assert.ok(!view.find('.msc-motion-row').classList.contains('is-entering'));}
  finally {
    view.unmount();setReducedMotion(false);motionListeners.clear();
    if(previousObserver)Object.defineProperty(globalThis,'ResizeObserver',previousObserver);else Reflect.deleteProperty(globalThis,'ResizeObserver');
    if(previousScrollHeight)Object.defineProperty(window.HTMLElement.prototype,'scrollHeight',previousScrollHeight);else Reflect.deleteProperty(window.HTMLElement.prototype,'scrollHeight');
  }
});
test('review transition shows the next card immediately, retains only inert old content, and does not replay score handlers',async()=>{
  const tick=(ms:number)=>act(()=>mock.timers.tick(ms));
  document.documentElement.style.setProperty('--dur-slow','40ms');let id='a';let scores=0;let revealed=false;
  const view=motionView(()=>React.createElement(MotionSwap,null,React.createElement('section',{key:id},React.createElement('button',{onClick:()=>{scores++;}},`${id}:${revealed?'answer':'front'}`))));
  try {
    const first=view.find('button');revealed=true;await view.rerender();assert.equal(view.find('button'),first);
    await view.click('button');assert.equal(scores,1);id='b';revealed=false;await view.rerender();
    assert.equal(view.findAll('button').length,2);assert.ok(first.parentElement?.parentElement?.hasAttribute('inert'));assert.match(view.html(),/b:front/);
    tick(39);assert.equal(view.findAll('button').length,2);tick(1);assert.equal(view.findAll('button').length,1);assert.equal(scores,1);
  } finally {view.unmount();document.documentElement.style.removeProperty('--dur-slow');}
});
