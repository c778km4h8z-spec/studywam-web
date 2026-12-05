import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { createAskClaudeRequestHandler } from "../cloudflare/api/handlers/ask-claude.ts";
import { resolveProviderTokenPricing } from "../shared/providerTokenBilling.ts";
import { DEEPSEEK_V41_FLASH_MODEL } from "../shared/deepseekModels.ts";

const id = "11111111-1111-4111-8111-111111111111";
const baseRow = { ok: true, access_mode: "subscription", unlocked: false, plan_key: "pro", plan_label: "Pro",
  quota_limit: 400, quota_used: 10, remaining: 390, topup_balance: 0, topup_granted: 0, model_usage: {},
  period_ends_at: null, model_allowed: true, reason: null, used_topup: false };
const requestBody = { subject: "math", mode: "solve", modelKey: "default", messages: [{ role: "user", content: "Help with algebra" }] };
function fixture(options: {
  admission?: string; rpcError?: {code:string;message:string}; flag?: string; allFree?: boolean;
  banned?: boolean; pricingFails?: boolean; images?: number; callbacks?: boolean; maxCompletionTokens?: number; row?: Record<string,unknown>;
} = {}) {
  const log: string[] = [];
  const providerInputs: Record<string,unknown>[] = [];
  const rpcInputs: Record<string,unknown>[] = [];
  const env = { STUDY_ADMISSION_RPC: options.flag ?? "1", DEEPSEEK_API_KEY: "test-only" };
  const client = {
    auth: { getUser: async () => { log.push("auth"); return {data:{user:{id,user_metadata:{}}},error:null}; } },
    from(table: string) {
      log.push(`from:${table}`);
      const query = { select:()=>query,eq:()=>query,not:()=>query,limit:()=>query,maybeSingle:async()=>({
        data: table === "account_restrictions" && options.banned ? {reason:"test ban"} : null, error:null,
      }) }; return query;
    },
    async rpc(name: string, args: Record<string,unknown>) {
      log.push(name);
      const row = {...baseRow, reservation_key:args.p_reservation_key, reserved_credits:args.p_reserved_credits, ...options.row};
      if(name === "admit_study_answer") {
        rpcInputs.push(args);
        return options.rpcError ? {data:null,error:options.rpcError} : {data:[{...row,admission:options.admission || "ok",product_mode:options.allFree?"all_free":"subscriptions",provider_started:args.p_mark_started}],error:null};
      }
      if(name === "reserve_provider_token_usage") return {data:[row],error:null};
      if(name === "mark_deepseek_provider_started") return {data:[{ok:true,status:"provider_started"}],error:null};
      if(name === "record_deepseek_provider_usage") return {data:[{ok:true,status:"provider_completed"}],error:null};
      if(name === "settle_deepseek_token_usage") return {data:[{ok:true,status:"settled",charged_credits:1,released_credits:1,quota_used:11,topup_balance:0}],error:null};
      if(name === "release_deepseek_token_usage") return {data:[{ok:true,status:"released"}],error:null};
      throw new Error(`Unexpected RPC ${name}`);
    },
  };
  const fetchImpl: typeof fetch = async (_url,init) => {
    providerInputs.push(JSON.parse(String(init?.body)));
    log.push("provider");
    return Response.json({id:"provider-test",choices:[{message:{content:"Try isolating x."},finish_reason:"stop"}],usage:{prompt_tokens:3,completion_tokens:2}});
  };
  const body = options.images ? {...requestBody,messages:[{role:"user",content:[{type:"text",text:"Read these"},
    ...Array.from({length:options.images},()=>({type:"image",source:{type:"base64",media_type:"image/png",data:"aGVsbG8="}}))]}]} : requestBody;
  const answer = createAskClaudeHandler({env,getClient:()=>client,requireUser:async()=>({id,user_metadata:{}}),fetchImpl,
    getProductMode:async()=>{log.push("productMode");return options.allFree?"all_free":"subscriptions";},
    assertModeFeature:async()=>{log.push("feature");return {feature:null,planKey:null,basePlanKey:null,effectivePlanKey:null,pendingAdvanceApplied:false,entitlement:null};},
    loadPromptMemories:async()=>{log.push("memory");return {ids:{},used:[],text:"Student prefers short steps",contextText:"",tools:null,markUsed:()=>log.push("memory:used")};},
    tokenPricingForModel:()=>{if(options.pricingFails) throw new Error("pricing unavailable");return {...resolveProviderTokenPricing("deepseek",DEEPSEEK_V41_FLASH_MODEL),...(options.maxCompletionTokens?{maxCompletionTokens:options.maxCompletionTokens}:{})};},
    ...(options.callbacks ? {onTokenReservation:async()=>log.push("callback:reservation"),onProviderStarted:async()=>log.push("callback:start")} : {}),
  });
  const run = async () => {
    const result = await answer({httpMethod:"POST",headers:{},body:JSON.stringify(body)});
    return {...result,body:await new Response(result.body).text()};
  };
  return {log,rpcInputs,providerInputs,client,env,fetchImpl,run};
}

test("direct answers use one admission RPC, retain memory, and skip separate start marking",async()=>{
  const f=fixture(); const result=await f.run(); assert.equal(result.statusCode,200,result.body);
  assert.deepEqual(f.log.filter(x=>x!=="memory:used").slice(0,3),["memory","admit_study_answer","provider"]);
  assert.ok(!f.log.includes("productMode"));assert.ok(!f.log.includes("feature"));
  assert.ok(!f.log.some(x=>x.startsWith("from:")));assert.ok(!f.log.includes("mark_deepseek_provider_started"));
  assert.equal(f.rpcInputs[0]!.p_mark_started,true);
});

test("native request handler uses identity-only auth before admission",async()=>{
  const f=fixture();
  const handler=createAskClaudeRequestHandler({getClient:()=>f.client as unknown as SupabaseClient,fetchImpl:f.fetchImpl});
  const response=await handler(new Request("https://studywam.test/api/ask-claude",{method:"POST",headers:{authorization:"Bearer legacy-test-token"},body:JSON.stringify(requestBody)}),f.env as CloudflareEnv);
  assert.equal(response.status,200,await response.text());
  assert.equal(f.log[0],"auth");assert.ok(!f.log.some(x=>x.startsWith("from:")));
  assert.deepEqual(f.log.slice(0,3),["auth","admit_study_answer","provider"]);
});

for(const [admission,status,reason] of [
  ["account_missing",401,"invalid_session"],["account_banned",403,"account_banned"],
  ["entitlement_missing",503,"feature_access_unavailable"],["feature_locked",403,"feature_locked"],
  ["reservation_rejected",429,"quota_exhausted"],
] as const) test(`${admission} denies without calling the provider`,async()=>{
  const f=fixture({admission,row:{ok:false,reason:admission==="reservation_rejected"?"quota_exhausted":null}});
  const result=await f.run();assert.equal(result.statusCode,status);assert.equal(JSON.parse(result.body).reason,reason);
  assert.ok(!f.log.includes("provider"));assert.ok(!f.log.includes("reserve_provider_token_usage"));
  assert.ok(!f.log.includes("memory:used"));
});

test("all-free admission skips billing",async()=>{
  const f=fixture({admission:"billing_skipped",allFree:true});const result=await f.run();
  assert.equal(result.statusCode,200,result.body);assert.equal(JSON.parse(result.body).usage.accessMode,"site_free");
  assert.deepEqual(f.log.filter(x=>x.includes("token")||x.includes("admit")),["admit_study_answer"]);
});

test("all-free fallback survives missing pricing and restores account checks",async()=>{
  const f=fixture({pricingFails:true,allFree:true}); const result=await f.run();
  assert.equal(result.statusCode,200,result.body);assert.ok(f.log.includes("from:account_restrictions"));
  assert.ok(!f.log.includes("admit_study_answer"));assert.ok(!f.log.includes("reserve_provider_token_usage"));
});

test("pricing fallback cannot bypass a ban",async()=>{
  const f=fixture({pricingFails:true,allFree:true,banned:true});const result=await f.run();
  assert.equal(result.statusCode,403);assert.equal(JSON.parse(result.body).reason,"account_banned");assert.ok(!f.log.includes("provider"));
});

test("too many images after atomic start releases the reservation",async()=>{
  const f=fixture({images:7});const result=await f.run();assert.equal(result.statusCode,400,result.body);
  assert.equal(JSON.parse(result.body).reason,"image_limit_exceeded");assert.ok(f.log.includes("release_deepseek_token_usage"));assert.ok(!f.log.includes("provider"));
});

for(const code of ["PGRST202","XX000"]) test(`missing function ${code} falls back to the full legacy checks`,async()=>{
  const f=fixture({rpcError:{code,message:"Could not find the function public.admit_study_answer"}});
  const result=await f.run();assert.equal(result.statusCode,200,result.body);
  assert.deepEqual(f.log.filter(x=>x!=="memory"&&x!=="memory:used").slice(0,7),[
    "admit_study_answer","from:account_restrictions","productMode","feature","reserve_provider_token_usage","mark_deepseek_provider_started","provider",
  ]);
});

test("missing RPC fallback still refuses banned users",async()=>{
  const f=fixture({rpcError:{code:"PGRST202",message:"missing"},banned:true});const result=await f.run();
  assert.equal(result.statusCode,403);assert.ok(!f.log.includes("provider"));assert.ok(!f.log.includes("reserve_provider_token_usage"));
});

test("other RPC errors fail closed without a second reservation",async()=>{
  const f=fixture({rpcError:{code:"08000",message:"database unavailable"}});const result=await f.run();
  assert.equal(result.statusCode,500);assert.equal(JSON.parse(result.body).reason,"usage_service_error");
  assert.ok(!f.log.includes("provider"));assert.ok(!f.log.includes("reserve_provider_token_usage"));
});

test("disabled admission keeps the previous access-reserve-start order",async()=>{
  const f=fixture({flag:"0"});const result=await f.run();assert.equal(result.statusCode,200,result.body);
  assert.deepEqual(f.log.filter(x=>x!=="memory"&&x!=="memory:used").slice(0,5),["productMode","feature","reserve_provider_token_usage","mark_deepseek_provider_started","provider"]);
});

test("callbacks keep the job-start marker ahead of the billing marker",async()=>{
  const f=fixture({callbacks:true});const result=await f.run();assert.equal(result.statusCode,200,result.body);
  assert.equal(f.rpcInputs[0]!.p_mark_started,false);
  assert.ok(f.log.indexOf("callback:start")<f.log.indexOf("mark_deepseek_provider_started"));
  assert.ok(f.log.indexOf("callback:reservation")<f.log.indexOf("callback:start"));
});

test("identity-only helper is limited to explicitly approved admission entrypoints",async()=>{
  const root=new URL("../cloudflare/api/",import.meta.url);
  const allowed=new Set(["supabase.ts","handlers/ask-claude.ts","jobs/study-jobs.ts"]);
  for(const name of await readdir(root,{recursive:true})) {
    if(!/\.(ts|js)$/.test(name)||allowed.has(name)) continue;
    assert.doesNotMatch(await readFile(new URL(name,root),"utf8"),/requireVerifiedIdentity/,name);
  }
});

test("all-free admission preserves the legacy output budget despite billing pricing caps", async () => {
  const optimized=fixture({admission:"billing_skipped",allFree:true,maxCompletionTokens:100});
  const legacy=fixture({flag:"0",allFree:true,maxCompletionTokens:100});
  assert.equal((await optimized.run()).statusCode,200);
  assert.equal((await legacy.run()).statusCode,200);
  assert.equal(optimized.providerInputs[0]!.max_tokens,legacy.providerInputs[0]!.max_tokens);
});

test("request signal aborted during a non-stream tool turn stops the turn and releases the reservation",async()=>{
  const f=fixture();
  const controller=new AbortController();
  let providerCalls=0;
  const fetchImpl:typeof fetch=async()=>{
    providerCalls++;f.log.push("provider");controller.abort();
    const frames=[{id:"p1",choices:[{delta:{content:"Try isolating x."},finish_reason:"stop"}]}];
    return new Response(frames.map(x=>`data: ${JSON.stringify(x)}\n\n`).join("")+"data: [DONE]\n\n",{headers:{"Content-Type":"text/event-stream"}});
  };
  const answer=createAskClaudeHandler({env:f.env,getClient:()=>f.client,requireUser:async()=>({id,user_metadata:{}}),fetchImpl,
    requestSignal:controller.signal,
    getProductMode:async()=>"subscriptions",
    assertModeFeature:async()=>({feature:null,planKey:null,basePlanKey:null,effectivePlanKey:null,pendingAdvanceApplied:false,entitlement:null}),
    loadPromptMemories:async()=>null,
    loadSearchTools:async()=>({definitions:[{type:"function",function:{name:"web_search",description:"search",parameters:{type:"object",properties:{}}}}],
      execute:async()=>({forModel:{ok:true}}),billableCalls:()=>0}),
    tokenPricingForModel:()=>resolveProviderTokenPricing("deepseek",DEEPSEEK_V41_FLASH_MODEL),
  } as any);
  const result=await answer({httpMethod:"POST",headers:{},body:JSON.stringify({...requestBody,webSearch:true}),signal:controller.signal});
  assert.equal(result.statusCode,499);
  assert.equal(providerCalls,1);
  assert.ok(f.log.includes("release_deepseek_token_usage"));
  assert.ok(!f.log.includes("settle_deepseek_token_usage"));
  // 原生 handler 必须把请求的 signal 交给这条路径。
  assert.match(await readFile(new URL("../cloudflare/api/handlers/ask-claude.ts",import.meta.url),"utf8"),/requestSignal:\s*request\.signal/);
});
