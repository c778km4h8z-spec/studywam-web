import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, type Node } from 'postcss';
import { JSDOM } from 'jsdom';
import { beginThemeTransition, motionDuration } from '../src/ui/motion.ts';

test('motion styles use shared durations and easing except explicitly named waiting loops',()=>{
  const root=new URL('../src/',import.meta.url);
  const files=(dir:string):string[]=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(join(dir,e.name)):e.name.endsWith('.css')?[join(dir,e.name)]:[]);
  const waiting=/^(msc-bounce-(?:read|orbit|open-[lmr]|draw|trace|swap-[ab]|nod|chat)|msc-skeleton-pulse|msc-bounce-x|msc-bounce-y|msc-spin-kf|my-spin|payment-spin)\b/;
  const failures:string[]=[];
  for(const file of files(fileURLToPath(root)))parse(readFileSync(file,'utf8')).walkDecls(decl=>{
    if(!/^(transition|animation)(-|$)/.test(decl.prop))return;
    let parent: Node | undefined=decl.parent;
    while(parent && parent.type!=='atrule')parent=parent.parent;
    if(parent?.type==='atrule' && 'name' in parent && parent.name==='keyframes' && 'params' in parent && /^msc-bounce-[xy]$/.test(String(parent.params)))return;
    if(decl.prop==='animation' && waiting.test(decl.value) && /\binfinite\b/.test(decl.value))return;
    if(decl.prop==='animation-delay' && decl.parent?.type==='rule') {
      const delays:Record<string,string>={
        '.msc-bounce[data-motion="read"] .msc-bounce-ball:nth-child(2)':'.2s',
        '.msc-bounce[data-motion="read"] .msc-bounce-ball:nth-child(3)':'.4s',
        '.msc-bounce[data-motion="orbit"] .msc-bounce-ball:nth-child(2)':'-.6s',
        '.msc-bounce[data-motion="orbit"] .msc-bounce-ball:nth-child(3)':'-1.2s',
        '.msc-bounce[data-motion="draw"] .msc-bounce-ball:nth-child(2)':'-.5s',
        '.msc-bounce[data-motion="draw"] .msc-bounce-ball:nth-child(3)':'-1s',
        '.msc-bounce[data-motion="chat"] .msc-bounce-ball:nth-child(2)':'.16s',
        '.msc-bounce[data-motion="chat"] .msc-bounce-ball:nth-child(3)':'.32s',
      };
      if(delays[decl.parent.selector]===decl.value)return;
    }
    if(decl.prop==='animation' && /^msc-bounce-gather-[lmr] \.6s cubic-bezier\(\.4,0,\.2,1\) both$/.test(decl.value))return;
    const value=decl.value.replace(/var\([^)]*\)/g,'').replace(/\b0(?:ms|s)\b/g,'');
    if(/(?:\d|\.)+(?:ms|s)\b|\b(?:ease(?:-in-out|-out|-in)?|linear)\b|cubic-bezier\(/.test(value))failures.push(`${file}:${decl.source?.start?.line} ${decl.toString()}`);
  });
  assert.deepEqual(failures,[]);
  const css=readFileSync(new URL('../src/theme.css',import.meta.url),'utf8');
  for(const token of ['--dur-fast: 160ms','--dur: 280ms','--dur-slow: 420ms','--rise: 6px','--ease: var(--ease-out)'])assert.ok(css.includes(token));
  assert.match(css,/@media \(prefers-reduced-motion: reduce\)[\s\S]*--dur-fast: 1ms; --dur: 1ms; --dur-slow: 1ms; --rise: 0px/);
  assert.match(css,/animation: none !important/);
});

test('theme color transitions expire, restart, clean up and respect reduced motion',async()=>{
  const dom=new JSDOM('<html style="--dur-slow: 20ms"><body></body></html>');
  const old=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{configurable:true,value:dom.window});
  try {
    const root=dom.window.document.documentElement;
    assert.equal(motionDuration(root,'--dur-slow'),20);
    const oldFinish=beginThemeTransition(root);assert.ok(root.classList.contains('msc-theme-changing'));
    const newFinish=beginThemeTransition(root);oldFinish();assert.ok(root.classList.contains('msc-theme-changing'));
    await new Promise(resolve=>setTimeout(resolve,35));assert.ok(!root.classList.contains('msc-theme-changing'));
    newFinish();const cancel=beginThemeTransition(root);cancel();assert.ok(!root.classList.contains('msc-theme-changing'));
    Object.defineProperty(dom.window,'matchMedia',{value:()=>({matches:true})});
    beginThemeTransition(root);assert.ok(!root.classList.contains('msc-theme-changing'));
  } finally {dom.window.close();if(old)Object.defineProperty(globalThis,'window',old);else Reflect.deleteProperty(globalThis,'window');}
});

test('waiting loops use fixed CSS durations and keep reduced motion static',()=>{
  const css=readFileSync(new URL('../src/msc-theme.css',import.meta.url),'utf8');
  const ast=parse(css);
  const periods:Record<string,number>={read:2.4,orbit:3,open:2.8,think:3.2,draw:2.8,swap:3.2,chat:3.2};
  for(const [motion,seconds] of Object.entries(periods)) {
    const selector=motion==='think'?'.msc-bounce':`.msc-bounce[data-motion="${motion}"]`;
    let period='';
    ast.walkRules(selector,rule=>{rule.walkDecls('--msc-bounce-t',decl=>{period=decl.value;});});
    assert.equal(period,`${motion==='orbit'?'3.0':seconds}s`,motion);
    assert.ok(seconds>=2.4 && seconds*1.125<=3.6,motion);
  }
  assert.doesNotMatch(css,/msc-bounce-pace|@property --msc-bounce/);
  assert.match(css,/@media \(prefers-reduced-motion: reduce\) \{\s*\.msc-bounce \{ animation: none !important;/);
  assert.match(css,/\.msc-bounce-trace \{ display: none; \}/);
  assert.doesNotMatch(css,/msc-line-pending-glyph/);
});

test('message bubbles release their entrance animation while cards keep their existing fill',()=>{
  const css=readFileSync(new URL('../src/msc-theme.css',import.meta.url),'utf8');
  const ast=parse(css);
  let bubble='',entry='',keyframes='';
  ast.walkRules(rule=>{if(rule.selector==='.msc-bubble')rule.walkDecls('animation',decl=>{bubble=decl.value;});});
  ast.walkRules('.msc-entry',rule=>rule.walkDecls('animation',decl=>{entry=decl.value;}));
  ast.walkAtRules('keyframes',rule=>{if(rule.params==='msc-rise')keyframes=rule.toString();});
  assert.equal(bubble,'msc-rise var(--dur) var(--ease-out) backwards');
  assert.equal(entry,'msc-rise var(--dur-slow) var(--ease-out) both');
  assert.match(keyframes,/from\s*\{\s*opacity: 0;\s*transform: translateY\(var\(--rise\)\);/);
  assert.match(keyframes,/to\s*\{\s*opacity: 1;\s*transform: none;/);
  assert.doesNotMatch(keyframes,/color|font|margin|padding/);
  let reduced='';
  ast.walkAtRules('media',rule=>{if(rule.params==='(prefers-reduced-motion: reduce)')rule.walkRules('.msc-bubble, .msc-entry, .msc-skeleton-line, .msc-skeleton-block',r=>r.walkDecls('animation',d=>{reduced=d.value;}));});
  assert.equal(reduced,'none');
});
