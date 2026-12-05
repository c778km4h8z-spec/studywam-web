import test from "node:test";
import { studyAccessDecision } from "../cloudflare/api/ai/studyAdmission.ts";
import assert from "node:assert/strict";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { studyAdmissionUser } from "../cloudflare/api/jobs/study-jobs.ts";
import { queueRuntimeEnv } from "../cloudflare/api/jobs/legacy-runtime.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import type { SupabaseClient } from "@supabase/supabase-js";

const id = "11111111-1111-4111-8111-111111111111";
const payload = { jobId:id,subject:"math",mode:"solve",messages:[{role:"user",content:[{type:"image",source:{type:"base64",media_type:"image/png",data:"aGVsbG8="}}]}] };
function fixture(flag="1") {
  const log:string[]=[];
  let banned=false, missing=false;
  let job:Record<string,any>|null=null;
  const env={STUDY_ADMISSION_RPC:flag,DEEPSEEK_API_KEY:"test",BATCH_CHECK_WORKER_SECRET:"secret",URL:"https://example.test"};
  const client:any={
    auth:{getUser:async()=>({data:{user:{id,user_metadata:{}}},error:null})},
    from(table:string) {
      let change:Record<string,any>|null=null;
      const q:any={select:()=>q,eq:()=>q,is:()=>q,not:()=>q,limit:()=>q,in:()=>q,
        insert:(v:Record<string,any>)=>{change=v;return q;},update:(v:Record<string,any>)=>{change=v;return q;},maybeSingle:()=>q,
        then:(resolve:any,reject:any)=>Promise.resolve().then(()=>{
          if(table==="account_restrictions") {log.push("ban-check");return {data:banned?{reason:"ban"}:null,error:null};}
          if(table!=="study_reply_jobs") return {data:null,error:null};
          if(change) {
            if(change.reservation_key) log.push("job:reservation");
            if(change.provider_started_at) log.push("job:start");
            job={...job,...change};
          }
          return {data:job?{...job}:null,error:null};
        }).then(resolve,reject)};return q;
    },
    async rpc(name:string,args:Record<string,any>) {
      log.push(name);
      if(name==="study_access_decision") return missing?{error:{code:"PGRST202",message:"missing"}}:{data:[{admission:banned?"account_banned":"ok"}]};
      if(name==="claim_study_reply_job") {job={...job,status:"running",attempt_count:1};return {data:[{...job}]};}
      if(name==="admit_study_answer" || name==="reserve_provider_token_usage") {
        if(name==="admit_study_answer") assert.equal(args.p_mark_started,false);
        return {data:[{admission:banned?"account_banned":"ok",ok:true,access_mode:"subscription",plan_key:"pro",quota_limit:400,quota_used:0,remaining:400,topup_balance:0,model_usage:{},model_allowed:true,reservation_key:args.p_reservation_key,reserved_credits:args.p_reserved_credits,provider_started:false}]};
      }
      if(name==="mark_deepseek_provider_started") return {data:[{ok:true,status:"provider_started"}]};
      if(name==="release_study_reply_token_usage_if_owner") return {data:[{ok:true,status:"released"}]};
      return {data:job?[{...job}]:[]};
    },
  };
  const handlers=createStudyJobHandlers({getClient:()=>client,requireUser:async()=>({id}),env,
    assertActive:async()=>{log.push("active");if(banned) throw Object.assign(new Error("ban"),{statusCode:403,reason:"account_banned"});},
    getProductMode:async()=>{log.push("mode");return "subscriptions";},
    assertModeFeature:async()=>{log.push("feature");return {} as any;},
    fetchImpl:async()=>new Response("",{status:202}),
    makeAnswer:(options:any)=>createAskClaudeHandler({...options,env,
      loadPromptMemories:async()=>null,
      getProductMode:async()=>"subscriptions",assertModeFeature:async()=>({} as any),
      fetchImpl:async()=>{log.push("provider");return new Response("failure",{status:400});},
    }) as any,
  });
  return {log,client,env,handlers,setBanned:()=>{banned=true;},setMissing:()=>{missing=true;},
    submit:()=>handlers.submit({httpMethod:"POST",headers:{},body:JSON.stringify(payload)}),
    run:()=>handlers.worker({httpMethod:"POST",headers:{"x-study-worker-secret":"secret"},body:JSON.stringify({jobId:id})})};
}

test("image submission uses one access RPC without separate mode or feature reads",async()=>{
  const f=fixture();assert.equal((await f.submit()).statusCode,202);
  assert.deepEqual(f.log,["study_access_decision"]);
});
test("banned image submission creates no task",async()=>{
  const f=fixture();f.setBanned();const r=await f.submit();assert.equal(r.statusCode,403);assert.equal(JSON.parse(r.body).reason,"account_banned");
  assert.deepEqual(f.log,["study_access_decision"]);
});
test("ordinary submit starts owned lookup beside access and keeps delayed access rejection authoritative",async()=>{
  const f=fixture();
  const events:string[]=[];
  let releaseAccess!:()=>void;
  const accessGate=new Promise<void>(resolve=>{releaseAccess=resolve;});
  const originalRpc=f.client.rpc.bind(f.client);
  f.client.rpc=async(name:string,args:Record<string,unknown>)=>{
    if(name==="study_access_decision"){
      events.push("access:start");
      await accessGate;
      return {data:[{admission:"account_banned"}]};
    }
    return originalRpc(name,args);
  };
  const originalFrom=f.client.from.bind(f.client);
  f.client.from=(table:string)=>{
    const query=originalFrom(table);
    if(table!=="study_reply_jobs")return query;
    let inserted=false;
    const insert=query.insert;
    query.insert=(value:Record<string,unknown>)=>{inserted=true;events.push("insert");return insert(value);};
    const then=query.then;
    query.then=(resolve:any,reject:any)=>{
      if(!inserted){events.push("owned:start");return Promise.reject(new Error("owned lookup unavailable")).then(resolve,reject);}
      return then(resolve,reject);
    };
    return query;
  };
  const pending=f.submit();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(events,["owned:start","access:start"]);
  releaseAccess();
  const receipt=await pending;
  assert.equal(receipt.statusCode,403);
  assert.equal(JSON.parse(receipt.body).reason,"account_banned");
  assert.equal(events.includes("insert"),false);
});
test("missing submit RPC restores ban and legacy access checks",async()=>{
  const f=fixture();f.setMissing();assert.equal((await f.submit()).statusCode,202);
  assert.deepEqual(f.log,["study_access_decision","active","mode","feature"]);
});
test("missing submit RPC does not bypass a ban",async()=>{
  const f=fixture();f.setMissing();f.setBanned();assert.equal((await f.submit()).statusCode,403);
  assert.deepEqual(f.log,["study_access_decision","active"]);
});
test("disabled flag preserves original submission checks",async()=>{
  const f=fixture("0");assert.equal((await f.submit()).statusCode,202);assert.deepEqual(f.log,["mode","feature"]);
});
test("ban between submission and execution blocks provider without reserving or starting",async()=>{
  const f=fixture();await f.submit();f.setBanned();await f.run();
  assert.ok(f.log.includes("admit_study_answer"));assert.ok(!f.log.includes("active"));assert.ok(!f.log.includes("provider"));assert.ok(!f.log.includes("job:reservation"));
});
test("image execution saves reservation and job start before ledger start; provider failure releases usage",async()=>{
  const f=fixture();await f.submit();await f.run();
  const sequence=["admit_study_answer","job:reservation","job:start","mark_deepseek_provider_started","provider","release_study_reply_token_usage_if_owner"];
  let previous=-1;for(const step of sequence){const index=f.log.indexOf(step);assert.ok(index>previous,`${step}: ${f.log.join(",")}`);previous=index;}
  assert.ok(!f.log.includes("active"));assert.ok(!f.log.includes("reserve_provider_token_usage"));
});
test("image identity adapter checks bans when flag disabled and queue preserves flag",async()=>{
  for(const flag of ["0","1"]){const f=fixture(flag);f.setBanned();
    const env=f.env as unknown as CloudflareEnv;
    const call=()=>studyAdmissionUser(new Request("https://example.test",{headers:{authorization:"Bearer test"}}),env)({},f.client as SupabaseClient);
    if(flag==="0") await assert.rejects(call);else assert.equal((await call()).id,id);
    assert.equal(f.log.includes("ban-check"),flag==="0");assert.equal(queueRuntimeEnv(env).STUDY_ADMISSION_RPC,flag);
  }
});

for (const [admission, status] of [["ok",0],["billing_skipped",0],["account_missing",401],["account_banned",403],["entitlement_missing",503],["feature_locked",403]] as const) {
  test(`image access decision maps ${admission}`,async()=>{
    const client={rpc:async()=>({data:[{admission}],error:null})} as unknown as SupabaseClient;
    if(status) await assert.rejects(()=>studyAccessDecision(client,id,"solve"),{statusCode:status});
    else assert.equal(await studyAccessDecision(client,id,"solve"),admission);
  });
}
test("disabled image execution retains active check and separate reserve/start calls",async()=>{
  const f=fixture("0");await f.submit();await f.run();
  const steps=["active","reserve_provider_token_usage","job:reservation","job:start","mark_deepseek_provider_started","provider"];
  let previous=-1;for(const step of steps){const index=f.log.indexOf(step);assert.ok(index>previous,f.log.join(","));previous=index;}
  assert.ok(!f.log.includes("admit_study_answer"));
});
