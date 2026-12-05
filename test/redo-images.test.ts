import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { restoreRedoImages } from '../src/solve/restoreRedoImages.ts';

const image = new Blob(['image'], {type:'image/png'});
const decode = async (blob: Blob) => ({blob,dataUrl:'data:image/png;base64,aW1hZ2U=',base64:'aW1hZ2U=',mediaType:'image/png'});

test('redo keeps readable images in source order when another reference is missing or throws',async()=>{
  const calls:string[]=[];
  const restored=await restoreRedoImages(['first','missing','broken','last'],async id=>{
    calls.push(id);
    if(id==='broken')throw new Error('storage unavailable');
    return id==='missing'?null:{blob:new Blob([id],{type:'image/png'})};
  },async blob=>({...await decode(blob),base64:await blob.text()}));
  assert.deepEqual(calls,['first','missing','broken','last']);
  assert.deepEqual(restored.images.map(i=>i.base64),['first','last']);
  assert.equal(restored.missingCount,2);
});

test('redo reports decode failures and all-missing images without inventing content',async()=>{
  let count=0;
  const restored=await restoreRedoImages(['bad','good'],async()=>({blob:image}),async blob=>{
    if(++count===1)throw new Error('decode failed');
    return decode(blob);
  });
  assert.equal(restored.images.length,1);
  assert.equal(restored.missingCount,1);
  assert.deepEqual(await restoreRedoImages(['missing'],async()=>null,decode),{images:[],missingCount:1});
  assert.deepEqual(await restoreRedoImages([],async()=>{throw new Error('unexpected read');},decode),{images:[],missingCount:0});
});

test('review redo prep puts explain beside start, and a normal redo does not', async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  try {
    const { default: RedoPreparation } = await vite.ssrLoadModule("/src/solve/RedoPreparation.tsx");
    const base = {
      problemText: "Question", problemImages: [], redoTag: "Review", redoRecall: "", editingProblem: false,
      MathText: ({ text }: { text: string }) => React.createElement("span", null, text),
      onChangeProblem: () => {}, onChangeRecall: () => {}, onToggleEdit: () => {}, onStart: () => {}, onBack: () => {}, onSwitch: () => {},
    };
    const withExplain = renderToStaticMarkup(React.createElement(RedoPreparation, { ...base, onExplain: () => {} }));
    assert.match(withExplain, /msc-redo-start-row/);
    assert.match(withExplain, /开始重做/);
    assert.match(withExplain, /我来讲/);
    assert.doesNotMatch(withExplain, /检查我的讲解|讲题检查/);
    const plain = renderToStaticMarkup(React.createElement(RedoPreparation, base));
    assert.doesNotMatch(plain, /我来讲/);
  } finally { await vite.close(); }
});

test('redo preparation shows restored image and missing-image warning without entering edit mode',async()=>{
  const vite=await createServer({server:{middlewareMode:true},appType:'custom',logLevel:'silent'});
  try {
    const {default:RedoPreparation}=await vite.ssrLoadModule('/src/solve/RedoPreparation.tsx');
    const props={problemText:'Question',problemImages:[await decode(image)],redoTag:'Review',redoRecall:'',imageError:'Missing attachment',editingProblem:false,
      MathText:({text}:{text:string})=>React.createElement('span',null,text),onChangeProblem:()=>{},onChangeRecall:()=>{},onToggleEdit:()=>{},onStart:()=>{},onBack:()=>{},onSwitch:()=>{}};
    const html=renderToStaticMarkup(React.createElement(RedoPreparation,props));
    assert.match(html,/<img[^>]+src="data:image\/png;base64,aW1hZ2U="/);
    assert.match(html,/role="status" aria-live="polite">Missing attachment/);
  }finally{await vite.close();}
});
