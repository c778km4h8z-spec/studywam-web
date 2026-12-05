import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { D1PreparedStatementLike } from "../cloudflare/api/types.ts";
import { createTestD1 } from "./support-d1.ts";
import { createD1RecognitionStore,selectRecognitionStore } from "../cloudflare/api/studyDomain/recognition.ts";
import { runMaterialRecognitionPage } from "../cloudflare/api/notebookStudy/recognitionEngine.ts";
import { contentHash } from "../shared/conversationCloud.ts";

const user="00000000-0000-4000-8000-000000000001";
const material="00000000-0000-4000-8000-000000000002";
const job="00000000-0000-4000-8000-000000000003";
const sha="a".repeat(64),scanSha="b".repeat(64),approval="c".repeat(64);
const at="2026-10-20T00:00:00.000000Z",future="2026-10-20T00:05:00.000000Z";
const pricing={provider:"deepseek",model:"deepseek-chat",rates:{input:1,output:1}};

async function fixture(options:{lostReserve?:boolean;lostMark?:boolean;lostRecord?:boolean;lostSettle?:boolean;free?:boolean}={}) {
  const d1=createTestD1();
  for(const file of ["0002_study_records","0003_notebook_study_settings","0004_study_conversations","0005_study_mcp",
    "0006_notebook_materials","0007_notebook_material_recognition","0008_study_domain_lifecycle"])
    d1.sqlite.exec(await readFile(new URL(`../d1/${file}.sql`,import.meta.url),"utf8"));
  d1.sqlite.prepare(`INSERT INTO study_records(id,user_id,record_type,local_id,payload,payload_bytes,updated_at,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).run("00000000-0000-4000-8000-000000000004",user,"notebook","book",'{"id":"book"}',13,at,at);
  const pagesKey=`${user}/materials/${material}/pages/${sha}`;
  d1.sqlite.prepare(`INSERT INTO notebook_materials(id,user_id,notebook_id,kind,title,byte_size,page_count,sha256,content_type,
    status,original_key,pages_key,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(material,user,"book","image","book image",10,1,sha,"image/png","ready","original",pagesKey,at,at);
  const receipts=new Map<string,{status:string;reserve_result:Record<string,unknown>;charged_credits:number}>();
  const calls:string[]=[];
  let lostReserve=options.lostReserve===true,lostMark=options.lostMark===true,
    lostRecord=options.lostRecord===true,lostSettle=options.lostSettle===true;
  let canWrite=true;
  const policy={ok:true,version:1,billingSkipped:options.free===true,productMode:options.free?"all_free":"subscriptions",policy:options.free?"all_free":"subscriptions"};
  const client={
    rpc:async(name:string,args:Record<string,any>)=>{
      calls.push(name);
      if(name==="notebook_material_can_write")return {data:canWrite,error:null};
      if(name==="notebook_material_recognition_billing_policy")return {data:policy,error:null};
      const key=args.p_reservation_key??`scan:${args.p_page_id}:${args.p_call_generation}`;
      if(name==="scan_billing_read") {
        const receipt=receipts.get(key);
        return {data:receipt?{...receipt,reservation_key:key}:null,error:null};
      }
      if(name==="scan_billing_reserve") {
        const result={ok:true,reservation_key:key,reserved_credits:10,used_topup:false};
        if(!receipts.has(key))receipts.set(key,{status:"reserved",reserve_result:result,charged_credits:0});
        if(lostReserve){lostReserve=false;return {data:null,error:{message:"lost reserve response"}};}
        return {data:result,error:null};
      }
      if(name==="scan_billing_mark_started") {
        const receipt=receipts.get(key)!;
        receipt.status="provider_started";
        if(lostMark){lostMark=false;return {data:null,error:{message:"lost mark response"}};}
        return {data:{ok:true,status:"provider_started"},error:null};
      }
      if(name==="scan_billing_release") {const receipt=receipts.get(key)!;receipt.status="released";return {data:{ok:true,status:"released"},error:null};}
      if(name==="scan_billing_record") {receipts.get(key)!.status="provider_completed";
        if(lostRecord){lostRecord=false;return {data:null,error:{message:"lost record response"}};}
        return {data:{ok:true,status:"provider_completed"},error:null};}
      if(name==="scan_billing_settle") {const r=receipts.get(key)!;r.status="settled";r.charged_credits=8;
        if(lostSettle){lostSettle=false;return {data:null,error:{message:"lost settlement response"}};}
        return {data:{ok:true,status:"settled"},error:null};}
      throw new Error(`unexpected_rpc:${name}`);
    },
    from:(name:string)=>{if(name!=="account_restrictions")throw new Error(`unexpected_supabase_read:${name}`);
      const builder:any={select:()=>builder,eq:()=>builder,maybeSingle:async()=>({data:null,error:null})};return builder;},
  } as unknown as SupabaseClient;
  const store=createD1RecognitionStore(d1,client,{now:()=>new Date(at)});
  const created=await store.rpc("create_notebook_material_recognition_estimate",{p_user_id:user,p_job_id:job,p_material_id:material,
    p_pages:[1],p_expected_pages_sha256:sha,p_approval_hash:approval,p_estimated_credits:10,p_per_page_credits:10,p_pricing:pricing,
    p_max_tokens:100,p_expires_at:future});
  assert.equal(created.error,null);
  assert.equal(created.data.ok,true,JSON.stringify(created.data));
  return {d1,client,store,receipts,calls,created,setFree:()=>{policy.billingSkipped=true;policy.productMode="all_free";policy.policy="all_free";},
    setCanWrite:(value:boolean)=>{canWrite=value;}};
}

async function ready(f:Awaited<ReturnType<typeof fixture>>) {
  const approved=await f.store.rpc("approve_notebook_material_recognition",{p_user_id:user,p_job_id:job,p_approval_hash:approval,p_consent:true});
  assert.equal(approved.data.ok,true,JSON.stringify(approved));
  const page=approved.data.pages[0];
  const key=`${user}/materials/${material}/scan-1/${scanSha}`;
  f.d1.sqlite.prepare(`INSERT INTO notebook_material_assets(user_id,material_id,part,object_key,sha256,byte_size,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,'ready',?,?)`).run(user,material,"scan-1",key,scanSha,10,at,at);
  const attached=await f.store.rpc("attach_notebook_material_recognition_source",{p_user_id:user,p_job_id:job,p_page_number:1,
    p_source_key:key,p_sha256:scanSha,p_byte_size:10});
  assert.equal(attached.data.ok,true,JSON.stringify(attached));
  const claimed=await f.store.rpc("claim_notebook_material_recognition_page",{p_page_id:page.id});
  assert.equal(claimed.data.status,"running",JSON.stringify(claimed));
  return claimed.data;
}

test("D1 quote idempotency compares immutable inputs and never reads migrated S tables",async()=>{
  const f=await fixture();
  try{
    const replay=await f.store.rpc("create_notebook_material_recognition_estimate",{p_user_id:user,p_job_id:job,p_material_id:material,
      p_pages:[1],p_expected_pages_sha256:sha,p_approval_hash:approval,p_estimated_credits:10,p_per_page_credits:10,p_pricing:pricing,
      p_max_tokens:100,p_expires_at:future});
    assert.equal(replay.data.ok,true);
    const changed=await f.store.rpc("create_notebook_material_recognition_estimate",{p_user_id:user,p_job_id:job,p_material_id:material,
      p_pages:[1],p_expected_pages_sha256:sha,p_approval_hash:approval,p_estimated_credits:10,p_per_page_credits:10,p_pricing:pricing,
      p_max_tokens:101,p_expires_at:future});
    assert.equal(changed.data.reason,"conflict");
    assert.ok(!f.calls.some(name=>name.startsWith("scan_billing_")));
  }finally{f.d1.sqlite.close();}
});

test("lost S reserve response recovers the same key, then one D1 CAS grants the provider",async()=>{
  const f=await fixture({lostReserve:true});
  try{
    const page=await ready(f);
    const args={p_page_id:page.id,p_execution_attempt:page.attempt_count,p_pricing:pricing,p_estimate:{reservedCredits:10},p_max_tokens:100};
    const reserved=await f.store.rpc("reserve_notebook_material_recognition_usage",args);
    assert.equal(reserved.data.ok,true,JSON.stringify(reserved));
    assert.equal(f.receipts.size,1);
    const authorized=await f.store.rpc("authorize_notebook_material_recognition_provider",{p_page_id:page.id,p_execution_attempt:page.attempt_count});
    assert.equal(authorized.data,true,JSON.stringify(authorized));
    const duplicate=await f.store.rpc("authorize_notebook_material_recognition_provider",{p_page_id:page.id,p_execution_attempt:page.attempt_count});
    assert.equal(duplicate.data,false);
    assert.equal(f.calls.filter(name=>name==="scan_billing_mark_started").length,1);
  }finally{f.d1.sqlite.close();}
});

test("lost mark response becomes unknown without a second paid call",async()=>{
  const f=await fixture({lostMark:true});
  try{
    const page=await ready(f);
    const reserved=await f.store.rpc("reserve_notebook_material_recognition_usage",{p_page_id:page.id,p_execution_attempt:page.attempt_count,
      p_pricing:pricing,p_estimate:{reservedCredits:10},p_max_tokens:100});
    assert.equal(reserved.data.ok,true);
    const first=await f.store.rpc("authorize_notebook_material_recognition_provider",{p_page_id:page.id,p_execution_attempt:page.attempt_count});
    const second=await f.store.rpc("authorize_notebook_material_recognition_provider",{p_page_id:page.id,p_execution_attempt:page.attempt_count});
    assert.equal(first.data,false);assert.equal(second.data,false);
    assert.equal((await f.store.page(page.id)).data.status,"unknown");
    assert.equal(f.calls.filter(name=>name==="scan_billing_mark_started").length,1);
  }finally{f.d1.sqlite.close();}
});

test("lost D1 authorize CAS response never grants a second provider call",async()=>{
  const f=await fixture();
  try{
    const page=await ready(f),args={p_page_id:page.id,p_execution_attempt:page.attempt_count};
    assert.equal((await f.store.rpc("reserve_notebook_material_recognition_usage",{...args,p_pricing:pricing,
      p_estimate:{reservedCredits:10},p_max_tokens:100})).data.ok,true);
    const flaky={...f.d1,prepare(sql:string){
      const original=f.d1.prepare(sql);
      if(!sql.includes("UPDATE notebook_material_recognition_pages AS p SET provider_started_at"))return original;
      const wrap=(stmt:any):any=>({...stmt,bind:(...values:unknown[])=>wrap(stmt.bind(...values)),
        run:async()=>{await stmt.run();throw new Error("lost_d1_cas_response");}});
      return wrap(original);
    }};
    const first=await createD1RecognitionStore(flaky,f.client,{now:()=>new Date(at)}).rpc("authorize_notebook_material_recognition_provider",args);
    assert.match(first.error?.message??"",/lost_d1_cas_response/);
    assert.ok((await f.store.page(page.id)).data.provider_started_at);
    assert.equal((await f.store.rpc("authorize_notebook_material_recognition_provider",args)).data,false);
    assert.equal(f.calls.filter(name=>name==="scan_billing_mark_started").length,1);
  }finally{f.d1.sqlite.close();}
});

test("material revision changed after S mark prevents the D1 provider grant",async()=>{
  const f=await fixture();
  try{
    const page=await ready(f),args={p_page_id:page.id,p_execution_attempt:page.attempt_count};
    assert.equal((await f.store.rpc("reserve_notebook_material_recognition_usage",{...args,p_pricing:pricing,
      p_estimate:{reservedCredits:10},p_max_tokens:100})).data.ok,true);
    const originalRpc=f.client.rpc.bind(f.client);
    const racingClient={...f.client,rpc:async(name:string,values:any)=>{
      const answer=await originalRpc(name,values);
      if(name==="scan_billing_mark_started") f.d1.sqlite.prepare("UPDATE notebook_materials SET revision=revision+1 WHERE id=?").run(material);
      return answer;
    }} as unknown as SupabaseClient;
    const grant=await createD1RecognitionStore(f.d1,racingClient,{now:()=>new Date(at)})
      .rpc("authorize_notebook_material_recognition_provider",args);
    assert.equal(grant.data,false);
    assert.equal((await f.store.page(page.id)).data.status,"unknown");
    assert.equal(f.calls.filter(name=>name==="scan_billing_mark_started").length,1);
  }finally{f.d1.sqlite.close();}
});

test("free grant calls no ledger; paid reservation converts to free by releasing the original key",async()=>{
  const free=await fixture({free:true});
  try{
    const page=await ready(free);
    const reserved=await free.store.rpc("reserve_notebook_material_recognition_usage",{p_page_id:page.id,p_execution_attempt:page.attempt_count,
      p_pricing:pricing,p_estimate:{reservedCredits:0},p_max_tokens:100});
    assert.equal(reserved.data.ok,true,JSON.stringify(reserved));
    assert.equal((await free.store.rpc("authorize_notebook_material_recognition_provider",{p_page_id:page.id,p_execution_attempt:page.attempt_count})).data,true);
    assert.equal((await free.store.rpc("authorize_notebook_material_recognition_provider",{p_page_id:page.id,p_execution_attempt:page.attempt_count})).data,false);
    assert.equal(free.receipts.size,0);
  }finally{free.d1.sqlite.close();}
  const paid=await fixture();
  try{
    const page=await ready(paid),args={p_page_id:page.id,p_execution_attempt:page.attempt_count};
    assert.equal((await paid.store.rpc("reserve_notebook_material_recognition_usage",{...args,p_pricing:pricing,
      p_estimate:{reservedCredits:10},p_max_tokens:100})).data.ok,true);
    paid.setFree();
    assert.equal((await paid.store.rpc("authorize_notebook_material_recognition_provider",args)).data,true);
    assert.equal([...paid.receipts.values()][0]?.status,"released");
    assert.equal((await paid.store.page(page.id)).data.billing_status,"not_required");
    assert.equal((await paid.store.page(page.id)).data.reserved_credits,0);
  }finally{paid.d1.sqlite.close();}
});

test("old attempt is fenced; complete receipt survives lost settlement response and downgrade",async()=>{
  const f=await fixture({lostSettle:true});
  try{
    const page=await ready(f),args={p_page_id:page.id,p_execution_attempt:page.attempt_count};
    assert.equal((await f.store.rpc("reserve_notebook_material_recognition_usage",{...args,p_pricing:pricing,
      p_estimate:{reservedCredits:10},p_max_tokens:100})).data.ok,true);
    assert.equal((await f.store.rpc("authorize_notebook_material_recognition_provider",args)).data,true);
    assert.equal((await f.store.rpc("persist_notebook_material_recognition_result",{p_page_id:page.id,p_execution_attempt:0,
      p_text:"wrong",p_title:"wrong",p_provider_usage:{},p_finish_reason:"stop",p_provider_request_id:"old",p_failure_kind:null})).data,null);
    const saved=await f.store.rpc("persist_notebook_material_recognition_result",{...args,p_text:"new text",p_title:"title",
      p_provider_usage:{prompt_tokens:100,completion_tokens:20},p_finish_reason:"stop",p_provider_request_id:"req",p_failure_kind:null});
    assert.equal(saved.data.status,"provider_completed",JSON.stringify(saved));
    const billing={p_job_id:page.id,p_execution_attempt:page.attempt_count,p_target_user_id:user,
      p_reservation_key:`scan:${page.id}:0`,p_input_tokens:100,p_output_tokens:20,p_reasoning_tokens:0,p_image_tokens:0,
      p_provider_usage_available:true,p_image_tokens_reported:false,p_calculated_credits:8,p_charged_credits:8};
    assert.equal((await f.store.rpc("record_notebook_material_recognition_usage_if_owner",billing)).data.status,"provider_completed");
    const lost=await f.store.rpc("settle_notebook_material_recognition_usage_if_owner",billing);
    assert.ok(lost.error);
    f.setCanWrite(false);
    const replay=await f.store.rpc("settle_notebook_material_recognition_usage_if_owner",billing);
    assert.equal(replay.data.status,"settled",JSON.stringify(replay));
    assert.equal((await f.store.page(page.id)).data.billing_status,"settled");
    assert.equal(f.calls.filter(name=>name==="scan_billing_reserve").length,1);
  }finally{f.d1.sqlite.close();}
});

test("persist and S record response loss recover a saved receipt without another provider grant",async()=>{
  const f=await fixture({lostRecord:true});
  try{
    const page=await ready(f),args={p_page_id:page.id,p_execution_attempt:page.attempt_count};
    assert.equal((await f.store.rpc("reserve_notebook_material_recognition_usage",{...args,p_pricing:pricing,
      p_estimate:{reservedCredits:10},p_max_tokens:100})).data.ok,true);
    assert.equal((await f.store.rpc("authorize_notebook_material_recognition_provider",args)).data,true);
    let persistBatch=false;
    const flaky={...f.d1,prepare(sql:string){
      if(sql.includes("UPDATE notebook_material_recognition_pages SET status='provider_completed'"))persistBatch=true;
      return f.d1.prepare(sql);
    },async batch<T = Record<string,unknown>>(statements:D1PreparedStatementLike[]){const result=await f.d1.batch<T>(statements);
      if(persistBatch)throw new Error("lost_d1_persist_response");return result;}};
    const save={...args,p_text:"saved text",p_title:"saved title",p_provider_usage:{prompt_tokens:100,completion_tokens:20},
      p_finish_reason:"stop",p_provider_request_id:"req",p_failure_kind:null};
    const lost=await createD1RecognitionStore(flaky,f.client,{now:()=>new Date(at)})
      .rpc("persist_notebook_material_recognition_result",save);
    assert.match(lost.error?.message??"",/lost_d1_persist_response/);
    assert.equal((await f.store.page(page.id)).data.status,"provider_completed");
    assert.equal((await f.store.rpc("persist_notebook_material_recognition_result",save)).data.recognized_text,"saved text");
    assert.equal((await f.store.rpc("authorize_notebook_material_recognition_provider",args)).data,false);
    const billing={p_job_id:page.id,p_execution_attempt:page.attempt_count,p_target_user_id:user,
      p_reservation_key:`scan:${page.id}:0`,p_input_tokens:100,p_output_tokens:20,p_reasoning_tokens:0,p_image_tokens:0,
      p_provider_usage_available:true,p_image_tokens_reported:false,p_calculated_credits:8,p_charged_credits:8};
    assert.ok((await f.store.rpc("record_notebook_material_recognition_usage_if_owner",billing)).error);
    assert.equal([...f.receipts.values()][0]?.status,"provider_completed");
    assert.equal((await f.store.rpc("record_notebook_material_recognition_usage_if_owner",billing)).data.status,"provider_completed");
    assert.equal((await f.store.rpc("settle_notebook_material_recognition_usage_if_owner",billing)).data.status,"settled");
    assert.equal(f.calls.filter(name=>name==="scan_billing_mark_started").length,1);
  }finally{f.d1.sqlite.close();}
});

test("readonly completion follows durable active_source while ordinary reads remain S",async()=>{
  const f=await fixture();
  try{
    f.d1.sqlite.exec(`UPDATE study_domain_runtime SET active_source='d1' WHERE id=1`);
    const completion=selectRecognitionStore({STUDY_RECORDS_STORE:"readonly",STUDY_DB:f.d1},f.client,{completion:true});
    assert.equal((await completion.job(user,job)).data.id,job);
    await assert.rejects(selectRecognitionStore({STUDY_RECORDS_STORE:"readonly",STUDY_DB:f.d1},f.client).job(user,job),
      /unexpected_supabase_read/);
    assert.throws(()=>selectRecognitionStore({STUDY_RECORDS_STORE:"broken",STUDY_DB:f.d1},f.client),
      (error:any)=>error.statusCode===503);
  }finally{f.d1.sqlite.close();}
});

test("readonly D1 source publishes a settled paid result to R2 after entitlement downgrade",async()=>{
  const f=await fixture();
  try{
    const page=await ready(f),args={p_page_id:page.id,p_execution_attempt:page.attempt_count};
    assert.equal((await f.store.rpc("reserve_notebook_material_recognition_usage",{...args,p_pricing:pricing,
      p_estimate:{reservedCredits:10},p_max_tokens:100})).data.ok,true);
    assert.equal((await f.store.rpc("authorize_notebook_material_recognition_provider",args)).data,true);
    assert.equal((await f.store.rpc("persist_notebook_material_recognition_result",{...args,p_text:"A scanned page",p_title:"Chapter A",
      p_provider_usage:{prompt_tokens:100,completion_tokens:20},p_finish_reason:"stop",p_provider_request_id:"req",p_failure_kind:null})).data.status,"provider_completed");
    const billing={p_job_id:page.id,p_execution_attempt:page.attempt_count,p_target_user_id:user,
      p_reservation_key:`scan:${page.id}:0`,p_input_tokens:100,p_output_tokens:20,p_reasoning_tokens:0,p_image_tokens:0,
      p_provider_usage_available:true,p_image_tokens_reported:false,p_calculated_credits:8,p_charged_credits:8};
    assert.equal((await f.store.rpc("record_notebook_material_recognition_usage_if_owner",billing)).data.status,"provider_completed");
    assert.equal((await f.store.rpc("settle_notebook_material_recognition_usage_if_owner",billing)).data.status,"settled");
    f.d1.sqlite.exec("UPDATE study_domain_runtime SET active_source='d1' WHERE id=1");
    f.setCanWrite(false);
    const documents=new Map<string,Uint8Array<ArrayBuffer>>();
    const sourceKey=(f.d1.sqlite.prepare("SELECT pages_key FROM notebook_materials WHERE id=?").get(material) as {pages_key:string}).pages_key;
    documents.set(sourceKey,new TextEncoder().encode(JSON.stringify({version:1,pages:[{page:1,text:"",source:"scan",status:"pending"}],outline:[]})));
    (globalThis as any).FixedLengthStream=class extends TransformStream {constructor(_bytes:number){super();}};
    const bucket:any={
      async get(key:string){const bytes=documents.get(key);return bytes?{size:bytes.length,body:new Blob([bytes]).stream()}:null;},
      async head(key:string){const bytes=documents.get(key);return bytes?{size:bytes.length,
        checksums:{sha256:await crypto.subtle.digest("SHA-256",bytes)},customMetadata:{account_id:user},
        httpMetadata:{contentType:"application/json"}}:null;},
      async put(key:string,body:ReadableStream){const bytes=new Uint8Array(await new Response(body).arrayBuffer());documents.set(key,bytes);return {key};},
      async delete(key:string){documents.delete(key);},
    };
    const env:any={STUDY_RECORDS_STORE:"readonly",STUDY_DB:f.d1,R2_NOTEBOOK_MATERIALS:bucket,NOTEBOOK_STUDY_ENABLED:"false"};
    const result=await runMaterialRecognitionPage(f.client,env,page.id,{generate:async()=>{throw new Error("provider_called_twice");}});
    assert.deepEqual(result,{statusCode:200,body:'{"status":"succeeded"}'});
    assert.equal((await f.store.page(page.id)).data.status,"succeeded");
    const newKey=(f.d1.sqlite.prepare("SELECT pages_key FROM notebook_materials WHERE id=?").get(material) as {pages_key:string}).pages_key;
    assert.notEqual(newKey,sourceKey);
    assert.equal(JSON.parse(new TextDecoder().decode(documents.get(newKey))).pages[0].text,"A scanned page");
    assert.equal(f.calls.filter(name=>name==="scan_billing_mark_started").length,1);
  }finally{f.d1.sqlite.close();}
});
