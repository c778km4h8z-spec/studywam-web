import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window, type Mounted } from "./support-dom.ts";
import { paymentCopy as copy } from "../src/copy/payment.ts";

const vite=await createServer({cacheDir:"node_modules/.vite-payment-gate",server:{middlewareMode:true,hmr:false},appType:"custom",logLevel:"silent",plugins:[{
  name:"payment-test-boundaries",enforce:"pre",transform(_code,id){
    if(id.split("?")[0].endsWith("/src/auth/AuthContext.tsx"))return 'export const useAuth=()=>({accessToken:"test-token",refreshSession:async()=>({access_token:"test-token"}),clearSession:()=>{}});';
    if(id.split("?")[0].endsWith("/src/payment/image.ts"))return 'export const compressPaymentProof=async(file)=>{if(!file?.type?.startsWith("image/"))throw new Error("invalid image");return "data:image/png;base64,aGVsbG8=";};';
  },
}]});
const {default:PaymentGate}=await vite.ssrLoadModule("/src/payment/PaymentGate.tsx");
test.after(()=>vite.close());
type Order=Record<string,unknown>;
type RequestBody={action:string;operationId?:string;[key:string]:unknown};
async function fixture(initial:Order|null=null,props:Record<string,unknown>={}) {
  const originalFetch=globalThis.fetch,originalConfirm=window.confirm;
  let order=initial;const requests:RequestBody[]=[];const fail=new Set<string>();let confirmed=true;let ghostPending=false;
  window.confirm=()=>confirmed;
  globalThis.fetch=async(_input,init)=>{
    const body=JSON.parse(String(init?.body)) as RequestBody;requests.push(body);
    if(fail.delete(body.action))return Response.json({error:"temporary",reason:"temporary"},{status:503});
    if(ghostPending&&body.action==="submitPayment")return Response.json({error:"已有订单在处理中",reason:"pending_order_exists"},{status:409});
    switch(body.action){
      case "getMyOrder":case "getStatus":break;
      case "submitPayment":order={orderId:"order-1",status:"created",planKey:"max",amountCents:100};break;
      case "cancelOrder":order=null;break;
      case "attachProof":order={...order,proofRegistered:true};break;
      case "finalizePaymentSubmission":order={...order,status:"pending_review"};return Response.json({order,advanceGranted:true,advance:{tier:"max"}});
      case "activate":order={...order,status:"activated"};break;
      default:throw new Error(`unexpected action ${body.action}`);
    }
    return Response.json({order});
  };
  let view:Mounted;
  try {view=await mount(()=>React.createElement(PaymentGate,{planKey:"max",paymentKind:"new",planLabel:"Max",amountCents:100,...props}));}
  catch(error){globalThis.fetch=originalFetch;window.confirm=originalConfirm;throw error;}
  return {view,requests,fail,confirm:(value:boolean)=>{confirmed=value;},ghost:()=>{ghostPending=true;},setOrder:(next:Order)=>{order=next;},dispose:()=>{view.unmount();globalThis.fetch=originalFetch;window.confirm=originalConfirm;}};
}
async function click(view:Mounted,label:string){const button=view.findAll("button").find(el=>el.textContent?.trim()===label);assert.ok(button,`missing button ${label}`);await act(async()=>(button as HTMLButtonElement).click());}
async function setInput(view:Mounted,selector:string,value:string){const el=view.find(selector) as HTMLInputElement;await act(async()=>{Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value")!.set!.call(el,value);el.dispatchEvent(new window.Event("input",{bubbles:true}));});}

test("viewing payment only reads orders; QR failure stays recoverable",async()=>{
  const f=await fixture();try{
    assert.deepEqual(f.requests.map(r=>r.action),["getMyOrder"]);
    const qr=f.view.find('.payment-qr-wrap img') as HTMLImageElement;
    await act(async()=>qr.dispatchEvent(new window.Event("error")));assert.equal(qr.hidden,true);assert.ok(f.view.container.textContent?.includes(copy.qrError));
    f.confirm(false);await click(f.view,copy.createOrder);assert.equal(f.requests.length,1);
  }finally{f.dispose();}
});
test("create retries reuse operationId; successful operation clears it before a new order",async()=>{
  const f=await fixture();try{
    f.fail.add("submitPayment");await click(f.view,copy.createOrder);await click(f.view,copy.createOrder);
    let calls=f.requests.filter(r=>r.action==="submitPayment");assert.equal(calls.length,2);assert.ok(calls[0].operationId);assert.equal(calls[0].operationId,calls[1].operationId);
    await click(f.view,copy.cancelOrder);await click(f.view,copy.createOrder);
    calls=f.requests.filter(r=>r.action==="submitPayment");assert.notEqual(calls[2].operationId,calls[1].operationId);
  }finally{f.dispose();}
});
test("proof registration precedes final submission and refresh failure preserves successful notice",async()=>{
  let refreshed=0;const f=await fixture({orderId:"order-1",status:"created",planKey:"max",proofRegistered:false},{onEntitlementChanged:async()=>{refreshed++;throw new Error("refresh failed");}});
  try{
    const submit=f.view.findAll('button').find(el=>el.textContent?.trim()===copy.submitReview) as HTMLButtonElement;assert.equal(submit.disabled,true);
    const fileInput=f.view.find('#payment-created-proof-input');Object.defineProperty(fileInput,"files",{value:[new window.File(["proof"],"proof.png",{type:"image/png"})]});
    await act(async()=>fileInput.dispatchEvent(new window.Event("change",{bubbles:true})));assert.ok(f.view.container.querySelector('.payment-proof-preview'));
    f.fail.add("attachProof");await click(f.view,copy.attachProof);await click(f.view,copy.attachProof);
    const attaches=f.requests.filter(r=>r.action==="attachProof");assert.equal(attaches.length,2);assert.equal(attaches[0].operationId,attaches[1].operationId);assert.equal(attaches[0].orderId,"order-1");
    f.fail.add("finalizePaymentSubmission");await click(f.view,copy.submitReview);await click(f.view,copy.submitReview);
    const submits=f.requests.filter(r=>r.action==="finalizePaymentSubmission");assert.equal(submits.length,2);assert.equal(submits[0].operationId,submits[1].operationId);assert.equal(refreshed,1);
    assert.ok(f.view.container.textContent?.includes(copy.submittedFor(true)));assert.ok(!f.view.container.textContent?.includes("refresh failed"));
    assert.ok(f.requests.findIndex(r=>r.action==="attachProof")<f.requests.findIndex(r=>r.action==="finalizePaymentSubmission"));
  }finally{f.dispose();}
});
test("mismatched pending order remains visible and cancel retry keeps its operationId",async()=>{
  const f=await fixture({orderId:"other-order",status:"pending_review",planKey:"pro"},{onEntitlementChanged:async()=>{throw new Error("refresh failed");}});
  try{
    assert.ok(f.view.container.textContent?.includes("other-order"));assert.ok(f.view.container.textContent?.includes(copy.otherPendingTitle));
    f.fail.add("cancelOrder");await click(f.view,copy.cancelOrder);assert.ok(f.view.container.textContent?.includes("other-order"));await click(f.view,copy.cancelOrder);
    const calls=f.requests.filter(r=>r.action==="cancelOrder");assert.equal(calls[0].operationId,calls[1].operationId);assert.ok(f.view.container.textContent?.includes(copy.cancelled));
  }finally{f.dispose();}
});
test("activation retains uppercase code, original order, retry identity and single success callback",async()=>{
  let activated=0;const f=await fixture({orderId:"upgrade-order",status:"code_issued",planKey:"max"},{paymentKind:"upgrade",onActivated:()=>activated++});
  try{
    await setInput(f.view,'#activation-code','msc-abcd-efgh');f.fail.add("activate");await click(f.view,copy.activate);await click(f.view,copy.activate);
    const calls=f.requests.filter(r=>r.action==="activate");assert.equal(calls.length,2);assert.equal(calls[0].activationCode,"MSC-ABCD-EFGH");assert.equal(calls[0].orderId,"upgrade-order");assert.equal(calls[0].operationId,calls[1].operationId);assert.equal(activated,1);
  }finally{f.dispose();}
});
test("only pending/approved/code-issued states poll every six seconds and unmount clears timers",async()=>{
  const originalSet=window.setInterval,originalClear=window.clearInterval;
  try{
    for(const status of ["created","pending_review","approved","code_issued","activated"]){
      const timers:{id:number;delay:number|undefined;callback:()=>unknown}[]=[];const cleared:number[]=[];
      window.setInterval=((callback:()=>unknown,delay?:number)=>{timers.push({id:timers.length+1,delay,callback});return timers.length;}) as typeof window.setInterval;
      window.clearInterval=((id:number)=>{cleared.push(id);}) as typeof window.clearInterval;
      const f=await fixture({orderId:"order-1",status,planKey:"max"});
      try{const polling=["pending_review","approved","code_issued"].includes(status);assert.equal(timers.length,polling?1:0);if(polling){assert.equal(timers[0].delay,6000);await act(async()=>{await timers[0].callback();});assert.equal(f.requests.filter(r=>r.action==="getStatus").length,1);}}
      finally{f.dispose();}assert.deepEqual(cleared,timers.map(t=>t.id));
    }
  }finally{window.setInterval=originalSet;window.clearInterval=originalClear;}
});

test("服务器说已有订单、却查不到那笔订单时，页面显示错误，不再毫无反应",async()=>{
  const f=await fixture();try{
    f.ghost();await click(f.view,copy.createOrder);
    assert.deepEqual(f.requests.map(r=>r.action),["getMyOrder","submitPayment","getMyOrder"]);
    assert.ok(f.view.container.textContent?.includes("已有订单在处理中"),"The error is shown");
  }finally{f.dispose();}
});
