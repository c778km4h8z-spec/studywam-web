import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

const vite = await createServer({ cacheDir: "node_modules/.vite-page-split", server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { HomeComposer } = await vite.ssrLoadModule("/src/solve/HomeComposer.tsx");
const { HomeComposer: legacyComposer } = await vite.ssrLoadModule("/src/solve/SolvePage.tsx");
const { PendingQuestionsPanel } = await vite.ssrLoadModule("/src/solve/PendingQuestionsPanel.tsx");
test.after(() => vite.close());

test("composer retains compatibility export, Enter/IME rules, paste and stop callbacks", async () => {
  assert.equal(HomeComposer, legacyComposer);
  let sends=0,stops=0,busy=false;
  const images: File[][]=[];
  const view=await mount(()=>React.createElement(HomeComposer,{value:"x+2=5",images:[],maxImages:4,canUploadImages:true,busy,onChange:()=>{},onSend:()=>sends++,onStop:()=>stops++,onSelectImages:(files:File[])=>images.push(files),VoiceInputButton:()=>null}));
  const input=view.find("textarea");
  await act(async()=>{
    input.dispatchEvent(new window.KeyboardEvent("keydown",{key:"Enter",isComposing:true,bubbles:true}));
    input.dispatchEvent(new window.KeyboardEvent("keydown",{key:"Enter",shiftKey:true,bubbles:true}));
  });assert.equal(sends,0);
  await act(async()=>input.dispatchEvent(new window.KeyboardEvent("keydown",{key:"Enter",bubbles:true})));assert.equal(sends,1);
  const file=new window.File(["image"],"sample.png",{type:"image/png"});
  const paste=new window.Event("paste",{bubbles:true,cancelable:true});
  Object.defineProperty(paste,"clipboardData",{value:{items:[{kind:"file",type:"image/png",getAsFile:()=>file}]}});
  await act(async()=>input.dispatchEvent(paste));assert.equal(images.length,1);assert.equal(images[0][0],file);
  busy=true;await view.rerender();assert.equal((input as HTMLTextAreaElement).disabled,true);
  await view.click(".msc-home-send");assert.equal(stops,1);assert.equal(sends,1);view.unmount();
});

test("F20 H2：首页输入框没有模式切换、「我来讲」快捷按钮和聊天入口，占位符不带「做题」", async () => {
  let plans = 0;
  const props = {
    value: "", images: [], maxImages: 4, canUploadImages: true,
    onChange: () => {}, onSend: () => {}, onStop: () => {}, onSelectImages: () => {}, VoiceInputButton: () => null,
    onOpenSubscription: () => { plans += 1; },
  };
  const view = await mount(() => React.createElement(HomeComposer, props));
  for (const gone of [".msc-mode-switch", ".msc-mode-pill", ".msc-mode-explain", ".msc-mode-chat", ".msc-mode-lock", ".msc-explain-locked-hint"]) {
    assert.equal(view.findAll(gone).length, 0, gone);
  }
  assert.doesNotMatch(view.html(), /引导做题|查找错题|我来讲|逐句批注是 Pro 功能/);
  assert.equal(view.find("textarea").getAttribute("placeholder"), "发题目、照片，或者想聊的事…");
  assert.doesNotMatch(view.find("textarea").getAttribute("placeholder") || "", /做题/);
  assert.equal(view.find(".msc-home-send").getAttribute("aria-label"), "发送消息");
  assert.equal(plans, 0);
  view.unmount();
  // 没有图片权益时：仍是上锁的图片按钮，点它去订阅页。
  const locked = await mount(() => React.createElement(HomeComposer, { ...props, canUploadImages: false }));
  await locked.click(".msc-home-tool-button");
  assert.equal(plans, 1);
  locked.unmount();
});

test("question selection preserves IDs and starts only the selected questions",async()=>{
  let selected:string[]=[];const started:string[][]=[];
  const view=await mount(()=>React.createElement(PendingQuestionsPanel,{questions:[{id:"a",label:"1",stem:"x+2"},{id:"b",label:"2",stem:"y+3"}],selectedQuestionIds:selected,onSelectionChange:(ids:string[])=>{selected=ids;},onStartSelected:(ids:string[])=>started.push(ids)}));
  await view.click('.msc-question-choice-item input');await view.rerender();assert.deepEqual(selected,["a"]);
  await view.click('.msc-question-choice-panel .msc-btn-primary');assert.deepEqual(started,[["a"]]);
  await view.click('.msc-question-choice-select-all input');await view.rerender();assert.deepEqual(selected,["a","b"]);view.unmount();
});

test("queue progress and next action retain selected order and suppress completed IDs",async()=>{
  const { QuestionQueueProgress }=await vite.ssrLoadModule("/src/solve/QuestionProgress.tsx");
  const { QuestionConversationActions }=await vite.ssrLoadModule("/src/solve/QuestionConversationActions.tsx");
  const questions=[{id:"a",label:"1"},{id:"b",label:"2"},{id:"c",label:"3"}];const picked:unknown[]=[];let back=0;
  const props={questions,doneIds:["a"],selectedQuestionIds:["a","c"],onSelect:(q:unknown)=>picked.push(q),onNext:(q:unknown)=>picked.push(q),onBack:()=>back++};
  const view=await mount(()=>React.createElement(React.Fragment,null,React.createElement(QuestionQueueProgress,props),React.createElement(QuestionConversationActions,props)));
  assert.equal(view.findAll('.msc-batch-progress-chip').length,1);
  await view.click('.msc-batch-progress-chip');await view.click('.msc-batch-conversation-actions .msc-btn-primary');assert.deepEqual(picked,[questions[2],questions[2]]);
  await view.click('.msc-batch-conversation-actions .msc-btn-ghost');assert.equal(back,1);view.unmount();
});

test("redo grading preserves student scores and retries the recorded score without duplicate busy action",async()=>{
  const { RedoVerdict }=await vite.ssrLoadModule("/src/solve/RedoVerdict.tsx");
  const scores:number[]=[];let busy=false,recorded=false;
  const view=await mount(()=>React.createElement(RedoVerdict,{visible:true,busy,recorded,error:"retry",lastQuality:3,onChoose:(q:number)=>scores.push(q)}));
  await view.click('.msc-btn-blue');await view.click('.msc-btn-ghost');await view.click('.msc-btn-red');assert.deepEqual(scores,[5,3,0]);
  busy=true;await view.rerender();await view.click('.msc-btn-blue');assert.equal(scores.length,3);
  busy=false;recorded=true;await view.rerender();await view.click('.msc-redo-verdict-retry button');assert.deepEqual(scores,[5,3,0,3]);view.unmount();
});
