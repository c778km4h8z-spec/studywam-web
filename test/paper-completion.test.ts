import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
const vite = await createServer({ cacheDir:"node_modules/.vite-paper-completion", server:{middlewareMode:true,hmr:false},appType:"custom",logLevel:"silent" });
test.after(()=>vite.close());
test("批改结果保留三组、原始选择对象、已讲标记与重拍入口", async()=>{
 const {default:Panel}=await vite.ssrLoadModule("/src/solve/BatchCheckResultPanel.tsx");
 const {batchIssueId}=await vite.ssrLoadModule("/src/solve/questionQueue.ts");
 const certain={number:2,imageIndex:1,status:"problem",confidence:"certain",errorType:"calculation",transcript:"x+1",hasFigure:false};
 const uncertain={...certain,number:5,confidence:"image_affected"};
 let selected:unknown;let retakes=0;
 const result={issues:[certain,uncertain],unreadable:[{number:11,imageIndex:1,reason:"handwriting_unclear"}],complete:true,imageCount:1,hasRemainder:true};
 const view=await mount(()=>React.createElement(Panel,{result,batchDoneIssueIds:[batchIssueId(certain)],onSelectIssue:(item:unknown)=>{selected=item;},onFeedback:()=>{},onRetake:()=>{retakes++;}}));
 try {
  assert.match(view.find('.msc-batch-check-unreadable').textContent||"",/你自己核对一下/);
  assert.match(view.find('.msc-batch-check-item.is-done').textContent||"",/✓ 已讲/);
  await view.click('.msc-batch-check-item.is-uncertain');assert.equal(selected,uncertain);
  await view.click('.paper-batch-actions button:last-child');assert.equal(retakes,1);
  result.complete=false;await view.rerender();assert.equal(view.findAll('.msc-batch-check-feedback').length,0);
 } finally {view.unmount();}
});
test("批改结果面板：整页用法保留大标题和学科名；嵌入老师回复时只留照片数一行，学科为空不留孤立的点（F20 H7）",async()=>{
 const {default:Panel}=await vite.ssrLoadModule("/src/solve/BatchCheckResultPanel.tsx");
 const issue={number:2,imageIndex:1,status:"problem",confidence:"certain",errorType:"calculation",transcript:"x+1",hasFigure:false};
 const result={issues:[issue],unreadable:[],complete:true,imageCount:2,hasRemainder:false};
 const mountPanel=(props:Record<string,unknown>)=>mount(()=>React.createElement(Panel,{result,onSelectIssue:()=>{},onFeedback:()=>{},...props}));
 const page=await mountPanel({subjectLabel:"数学"});
 try {
  assert.equal(page.find('.paper-batch-result h2').textContent,"查找错题");
  assert.equal(page.find('.paper-batch-header .paper-meta').textContent,"数学 · 作业照片 2 张");
  assert.equal(page.findAll('.paper-batch-result.is-embedded').length,0);
 } finally {page.unmount();}
 const embedded=await mountPanel({embedded:true});
 try {
  assert.equal(embedded.findAll('.paper-batch-result h2').length,0);
  assert.equal(embedded.find('.paper-batch-header .paper-meta').textContent,"作业照片 2 张");
  assert.equal(embedded.findAll('.paper-batch-result.is-embedded').length,1);
  assert.match(embedded.find('.msc-batch-check-result').textContent||"",/点一道，接着讲/);
 } finally {embedded.unmount();}
});
