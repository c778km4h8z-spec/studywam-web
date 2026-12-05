import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:"custom",logLevel:"silent"});
const {default:AppShell}=await vite.ssrLoadModule("/src/app/AppShell.tsx");
test.after(()=>vite.close());
Object.defineProperty(window,"matchMedia",{configurable:true,value:()=>({matches:false,addEventListener:()=>{},removeEventListener:()=>{}})});
document.documentElement.style.setProperty("--dur-slow","15ms");
const sessions=Array.from({length:13},(_,i)=>({id:`history-${i}`,historyType:["solve","explain","chat"][i%3],title:`Record ${i}`,messages:[{role:"user",displayText:`Question ${i}`}],createdAt:new Date(Date.UTC(2026,9,7,12-i)).toISOString()}));

async function setup(){
 const calls:string[]=[];
 const view=await mount(()=>React.createElement(AppShell,{tab:"solve",theme:"day",entitlement:true,hasFeature:()=>true,onTabChange:(tab:string)=>calls.push(tab),onDismissStopConfirm:()=>{},historySessions:sessions,currentSessionId:"history-0",onContinueHistorySession:(s:{id:string})=>calls.push(s.id),onSearchHistory:()=>calls.push("search"),onNewProblem:()=>calls.push("new"),pageClassName:"msc-page"},React.createElement("input",{id:"draft",defaultValue:"kept draft"})));
 return {view,calls};
}
async function key(key:string,shiftKey=false){await act(async()=>{document.dispatchEvent(new window.KeyboardEvent("keydown",{key,shiftKey,bubbles:true,cancelable:true}));});}
async function exited(){await act(async()=>{await new Promise(resolve=>setTimeout(resolve,30));});}
async function pointer(target:Element,type:string,x:number,y:number){
 const event=new window.MouseEvent(type,{clientX:x,clientY:y,bubbles:true,cancelable:true});
 Object.defineProperties(event,{pointerId:{value:1},isPrimary:{value:true}});
 await act(async()=>{target.dispatchEvent(event);});
}
test("drawer opens from an input, focuses navigation, traps Tab and restores the trigger on Escape",async()=>{
 const {view}=await setup();
 try{
  const input=view.find("#draft") as HTMLInputElement;input.focus();
  await view.click(".msc-mobile-menu");
  assert.equal((view.find(".msc-mobile-menu") as HTMLElement).getAttribute("aria-expanded"),"true");
  assert.equal(view.find('[role="dialog"]').getAttribute("aria-modal"),"true");
  assert.equal(document.activeElement,view.find(".msc-nav-drawer .msc-sidebar-item"));
  assert.equal(view.findAll(".msc-nav-drawer .msc-recent-item").length,10);
  assert.equal(view.find(".msc-nav-drawer .msc-recent-item").getAttribute("aria-current"),"page");
  (view.find(".msc-nav-search") as HTMLElement).focus();await key("Tab",true);
  assert.equal(document.activeElement,view.find(".msc-nav-drawer-foot button"));
  await key("Tab");assert.equal(document.activeElement,view.find(".msc-nav-search"));
  await key("Escape");assert.equal(document.activeElement,view.find(".msc-mobile-menu"));
  await exited();assert.equal(view.findAll('[role="dialog"]').length,0);
  assert.equal(input.value,"kept draft");
 }finally{view.unmount();}
});
test("drawer actions close and reuse their existing route/history/new callbacks once",async()=>{
 const {view,calls}=await setup();
 try{
  await view.click(".msc-mobile-menu");await view.click(".msc-nav-search");await exited();assert.deepEqual(calls,["search"]);
  await view.click(".msc-mobile-menu");await view.click(".msc-nav-drawer .msc-recent-item");await exited();assert.deepEqual(calls,["search","history-0"]);
  await view.click(".msc-mobile-menu");await view.click(".msc-nav-drawer-foot button");await exited();assert.deepEqual(calls,["search","history-0","new"]);
  await view.click(".msc-mobile-menu");await view.click(".msc-nav-backdrop");await exited();assert.equal(calls.length,3);
 }finally{view.unmount();}
});
test("drawer reopening during exit restores primary navigation focus",async()=>{
 const {view}=await setup();
 try{
  await view.click(".msc-mobile-menu");
  await key("Escape");
  await view.click(".msc-mobile-menu");
  assert.equal(document.activeElement,view.find(".msc-nav-drawer .msc-sidebar-item"));
  await key("Escape");await exited();
  assert.equal(document.activeElement,view.find(".msc-mobile-menu"));
 }finally{view.unmount();}
});
test("left swipe closes without activating the row; vertical/short/cancelled gestures keep the drawer",async()=>{
 const {view,calls}=await setup();
 try{
  await view.click(".msc-mobile-menu");const row=view.find(".msc-nav-drawer .msc-sidebar-item");
  await pointer(row,"pointerdown",180,160);await pointer(row,"pointerup",160,170);assert.equal(view.findAll('[role="dialog"]').length,1);
  await pointer(row,"pointerdown",180,160);await pointer(row,"pointerup",105,280);assert.equal(view.findAll('[role="dialog"]').length,1);
  await pointer(row,"pointerdown",180,160);await pointer(row,"pointercancel",105,160);await pointer(row,"pointerup",105,160);assert.equal(view.findAll('[role="dialog"]').length,1);
  await pointer(row,"pointerdown",180,160);await pointer(row,"pointerup",105,160);await view.click(".msc-nav-drawer .msc-sidebar-item");await exited();
  assert.equal(view.findAll('[role="dialog"]').length,0);assert.deepEqual(calls,[]);
 }finally{view.unmount();}
});
