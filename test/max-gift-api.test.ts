import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createMaxGiftHandler } from "../cloudflare/api/handlers/max-gift.ts";
import { CloudflareApiError } from "../cloudflare/api/supabase.ts";
import { loadEffectiveEntitlement } from "../cloudflare/compat/_lib/effective-entitlement.ts";

const env = { ASSETS: { fetch: async () => new Response("fixture") } };

test("gift RPC uses verified identity only and rejects unknown actions before mutation",async()=>{
 const calls: unknown[]=[];
 const client={rpc: async (name:string,args:unknown)=>{calls.push([name,args]);return {data:{status:"active"},error:null};}} as unknown as SupabaseClient;
 const handler=createMaxGiftHandler({getClient:()=>client,requireUser:async()=>({id:"verified-owner"} as User)});
 const request=(body:unknown)=>new Request('https://local/api/max-gift',{method:'POST',body:JSON.stringify(body)});
 const result=await handler(request({action:'claim',userId:'victim',quota:999999,start:'2000'}),env);
 assert.equal(result.status,200);
 assert.deepEqual(calls,[['claim_max_gift',{p_user:'verified-owner'}]]);
 assert.equal((await handler(request({action:'grant'}),env)).status,400);
 assert.equal(calls.length,1);
 assert.equal((await handler(new Request('https://local/api/max-gift'),env)).status,405);
});

test("gift authentication errors preserve 401 and 403 and never call the database",async()=>{
 for(const status of [401,403]) {
  let called=false;
  const client={rpc:()=>{called=true;}} as unknown as SupabaseClient;
  const handler=createMaxGiftHandler({getClient:()=>client,requireUser:async()=>{throw new CloudflareApiError(status,'denied','denied');}});
  const response=await handler(new Request('https://local/api/max-gift',{method:'POST',body:'{"action":"claim"}'}),env);
  assert.equal(response.status,status);assert.equal(called,false);
 }
});

test("gift storage failure is not reported as a successful claim",async()=>{
 const client={rpc:async()=>({data:null,error:{message:'missing function'}})} as unknown as SupabaseClient;
 const handler=createMaxGiftHandler({getClient:()=>client,requireUser:async()=>({id:'owner'} as User)});
 assert.equal((await handler(new Request('https://local/api/max-gift',{method:'POST',body:'{"action":"claim"}'}),env)).status,503);
});

test("expired gift reads project resumed paid access before the next charge",async()=>{
 let projected=0;
 const client={
  from:(table:string)=>{
   const query={select:()=>query,eq:()=>query,not:()=>query,limit:()=>query,abortSignal:()=>query,
    maybeSingle:async()=>({data:table==='usage_entitlements'?{plan_key:'max',quota_limit:1000,quota_used:50,max_gift_period_id:'gift',period_ends_at:'2020-01-01T00:00:00Z'}:null,error:null})};return query;
  },
  rpc:(name:string,args:unknown)=>{
   assert.equal(name,'max_gift_project_entitlement');assert.deepEqual(args,{p_user:'owner'});projected++;
   return {abortSignal:async()=>({data:{plan_key:'pro',quota_limit:400,quota_used:123,period_ends_at:'2100-01-01T00:00:00Z'},error:null})};
  },
 } as unknown as SupabaseClient;
 const result=await loadEffectiveEntitlement(client,'owner');
 assert.equal(result.planKey,'pro');assert.equal(result.remaining,277);assert.equal(projected,1);
});

test("gift Max can buy full-price Max without an upgrade discount (Plus and Pro are no longer sold)",async()=>{
 const { createManualPaymentHandler } = await import('../cloudflare/compat/manual-payment.js');
 const { MemoryPaymentRepository } = await import('./support-memory-payment-repository.js');
 for(const [planKey,amount] of [['plus',990],['pro',1990],['max',4990]]) {
  const row={plan_key:'max',period_ends_at:'2100-01-01T00:00:00Z',max_gift_ends_at:'2100-01-01T00:00:00Z'};
  const query={select:()=>query,eq:()=>query,maybeSingle:async()=>({data:row,error:null})};
  const repository=new MemoryPaymentRepository();
  const handler=createManualPaymentHandler({getClient:()=>({from:()=>query}),getRepository:()=>repository,
   requireUser:async()=>({id:'owner'}),getClaimSecret:()=> 'local-test-secret',getProductMode:async()=> 'subscriptions'});
  const response=await handler({httpMethod:'POST',body:JSON.stringify({action:'submitPayment',planKey,paymentKind:'new',operationId:`new-${planKey}`})});
  if(planKey!=='max'){assert.equal(response.statusCode,409,response.body);assert.equal(JSON.parse(response.body).reason,'plan_retired');continue;}
  assert.equal(response.statusCode,201,response.body);
  const order=JSON.parse(response.body).order;
  assert.equal(order.amountCents,amount);assert.equal(order.paymentKind,'new');
 }
});
