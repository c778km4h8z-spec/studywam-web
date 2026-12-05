import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { learningStateHarness } from './helpers/learningStateHarness.ts';
import { alice, bob } from './helpers/mcpHarness.ts';
import { LearningWriteService, learningWriteSchemas, learningWriteTools } from '../cloudflare/api/mcp/learningWrites.ts';
import { LearningStateService } from '../cloudflare/api/mcp/learningState.ts';
import { LearningService } from '../cloudflare/api/mcp/learning.ts';
import { createLearningServer, handleMcp } from '../cloudflare/api/mcp/server.ts';
import { contentHash } from '../shared/conversationCloud.ts';
import { mergeCloudStudyRecords } from '../src/cloudStudySync.ts';
import { PGlite } from '@electric-sql/pglite';
import { learningWritesAllowed } from '../cloudflare/api/mcp/learningWriteGate.ts';

const createdAt='2026-09-26T12:00:00.000Z';
const placement={notebookId:'book',sectionId:'section',subject:'math',chapter:'Equations',timeZone:'Asia/Shanghai'};
const wrong={...placement,operationId:'write_wrong_00001',problem:'Solve x + 2 = 5'};
const card={...placement,operationId:'write_card_000001',front:'Inverse of adding 2?',back:'Subtract 2'};
async function harness() {
  const h=await learningStateHarness();
  await h.db.exec('drop table study_records; create function auth.uid() returns uuid language sql as $$ select null::uuid $$;');
  for (const file of ['supabase_cloud_backup.sql','supabase_notebooks.sql','supabase_mcp_learning_writes.sql','supabase_mcp_learning_writes.sql'])
    await h.db.exec(await readFile(new URL(`../${file}`,import.meta.url),'utf8'));
  await h.seed('book','notebook',{id:'book',name:'Algebra',sections:[{id:'section',name:'Equations',sortOrder:0}]});
  const preserved={id:'wrong',problem:'x + 2 = 5',subject:'math',notebookId:'book',nextReview:'2026-10-20',easiness:2.7,repetition:4,interval:20,status:'mastered',reviewCount:5,selfClaim:{source:'student'},images:['PRIVATE'],updatedAt:createdAt};
  await h.seed('wrong','mistake',preserved);
  await h.seed('bob-only','mistake',{problem:'BOB_PRIVATE'},bob);
  await h.db.query('update study_records set updated_at=$1',[createdAt]);
  const original=h.client.rpc;
  let rpcCalls=0,loseResponse=false,offline=false;
  const rpc=async(p:Record<string,unknown>)=>{
    rpcCalls++;
    if(offline) return {data:null,error:new Error('offline')};
    try {
      const result=await h.db.query<{value:Record<string,unknown>}>('select write_mcp_learning_state($1,$2,$3,$4,$5) as value',[p.p_user_id,p.p_tool,p.p_operation_id,p.p_input_hash,p.p_input]);
      if(loseResponse) {loseResponse=false;return {data:null,error:new Error('response lost after commit')};}
      return {data:result.rows[0]!.value,error:null};
    } catch(error) {return {data:null,error};}
  };
  h.client.rpc=(name:string,p:Record<string,unknown>)=>{
    if(name!=='write_mcp_learning_state')return original(name,p);
    const promise=rpc(p);
    return Object.assign(promise,{abortSignal:()=>promise});
  };
  const row=async(id:string,user=alice)=>(await h.db.query<any>('select *,updated_at::text as exact_stamp from study_records where user_id=$1 and local_id=$2',[user,id])).rows[0];
  return {...h,preserved,row,rpcCalls:()=>rpcCalls,loseResponse:()=>{loseResponse=true;},setWriteOffline:(v:boolean)=>{offline=v;},service:new LearningWriteService(h.client,alice)};
}

async function httpRpc(h:Awaited<ReturnType<typeof harness>>,token:string,method:string,params:unknown,headers:Record<string,string>={}) {
  return handleMcp(new Request('https://study.test/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:`Bearer ${token}`,...headers},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),h.env,()=>h.client);
}
async function seedToken(h:Awaited<ReturnType<typeof harness>>,token:string,user=alice,scope='study:read study:write') {
  await h.db.query('insert into study_mcp_tokens values($1,$2,$3,$4,$5,$6,$7)',[await contentHash(token),user,h.env.STUDY_MCP_CLIENT_ID,'https://study.test','https://study.test/mcp',scope,new Date(Date.now()+3600000).toISOString()]);
}

test('learning writes atomically create approved text with website defaults and converge through browser sync',async()=>{
  const h=await harness();
  try {
    const receipt=await h.service.call('save_wrong_question',wrong);
    const c=await h.service.call('create_flashcard',card);
    assert.equal(receipt.status,'learning_state_saved'); assert.equal(receipt.replayed,false);
    const question=await h.row(String(receipt.recordId)),flash=await h.row(String(c.recordId));
    for(const r of [question,flash]) {
      assert.equal(r.payload.id,r.local_id); assert.equal(r.payload.notebookId,'book'); assert.equal(r.payload.sectionId,'section');
      assert.equal(r.payload.easiness,2.5); assert.equal(r.payload.repetition,0); assert.equal(r.payload.status,'active');
      assert.equal(r.payload.selfClaim,undefined); assert.equal(r.payload.updatedAt,new Date(r.updated_at).toISOString());
    }
    assert.equal(flash.payload.nextReview,flash.payload.dateAdded);
    assert.equal(Date.parse(question.payload.nextReview)-Date.parse(question.payload.dateAdded),86400000);
    const merged=mergeCloudStudyRecords({entries:[],flashcards:[],historySessions:[]},[question,flash].map(r=>({recordType:r.record_type,localId:r.local_id,subject:r.subject,payload:r.payload,updatedAt:r.payload.updatedAt,deletedAt:null})));
    assert.equal(merged.entries[0]?.problem,wrong.problem); assert.equal(merged.flashcards[0]?.back,card.back);
    assert.equal((await h.db.query('select * from study_backup_sync_state')).rows.length,0);
  } finally {await h.db.close();}
});

test('lost response, concurrent retries and replay after deletion never duplicate or resurrect records',async()=>{
  const h=await harness();
  try {
    h.loseResponse(); await assert.rejects(h.service.call('save_wrong_question',wrong));
    const [a,b]=await Promise.all([h.service.call('save_wrong_question',wrong),h.service.call('save_wrong_question',wrong)]);
    assert.equal(a.recordId,b.recordId); assert.equal(a.replayed,true);
    assert.equal((await h.db.query("select * from study_records where local_id like 'mcp-mistake-%'")).rows.length,1);
    await assert.rejects(h.service.call('save_wrong_question',{...wrong,problem:'different'}),(e:any)=>e.reason==='operation_reused');
    await assert.rejects(h.service.call('create_flashcard',{...card,operationId:wrong.operationId}),(e:any)=>e.reason==='operation_reused');
    await h.db.query('update study_records set deleted_at=now(),payload=$2 where local_id=$1',[a.recordId,{}]);
    const replay=await h.service.call('save_wrong_question',wrong); assert.equal(replay.replayed,true);
    assert.ok((await h.row(String(a.recordId))).deleted_at);
    assert.deepEqual((await h.row(String(a.recordId))).payload,{});
    const receipt=JSON.stringify((await h.db.query('select * from study_mcp_learning_writes')).rows);
    assert.doesNotMatch(receipt,/Solve x|Subtract 2/);
  } finally {await h.db.close();}
});

test('stuck-point write uses the exact read version and preserves scheduling, mastery, selfClaim and other data',async()=>{
  const h=await harness();
  try {
    const read:any=await new LearningStateService(h.client,alice).call('get_wrong_question',{questionId:'wrong'});
    const args={operationId:'write_stuck_00001',questionId:'wrong',expectedUpdatedAt:read.question.updatedAt,text:'I am unsure which operation to undo.'};
    const receipt=await h.service.call('record_stuck_point',args);
    const row=await h.row('wrong');
    assert.deepEqual(row.payload,{...h.preserved,updatedAt:receipt.updatedAt,stuckPoint:{text:args.text,source:'student',confirmed:true}});
    await assert.rejects(h.service.call('record_stuck_point',{...args,operationId:'write_stuck_00002'}),(e:any)=>e.reason==='learning_version_conflict');
    await h.db.query("update study_records set payload=jsonb_set(payload,'{stuckPoint}','{\"cleared\":true,\"source\":\"student\",\"confirmed\":false,\"text\":\"\"}') where local_id='wrong'");
    assert.equal((await h.service.call('record_stuck_point',args)).replayed,true);
    assert.equal((await h.row('wrong')).payload.stuckPoint.cleared,true);
    await assert.rejects(h.service.call('record_stuck_point',{...args,operationId:'write_stuck_00003',expectedUpdatedAt:receipt.updatedAt}),(e:any)=>e.reason==='stuck_point_cleared');
  } finally {await h.db.close();}
});

test('write schemas and SQL allowlists reject model-authored review state, ownership, images and arbitrary payloads',async()=>{
  const h=await harness();
  try {
    for(const key of ['userId','payload','selfClaim','nextReview','interval','repetition','status','easiness','reviewCount','images','stuckPoint']) {
      assert.equal(learningWriteSchemas.save_wrong_question.safeParse({...wrong,[key]:'injected'}).success,false);
      const result=await h.client.rpc('write_mcp_learning_state',{p_user_id:alice,p_tool:'save_wrong_question',p_operation_id:wrong.operationId,p_input_hash:'a'.repeat(64),p_input:{...wrong,[key]:'injected'}});
      assert.equal(result.data.reason,'invalid_learning_write');
    }
    await assert.rejects(h.service.call('create_flashcard',{...card,front:'data:image/png;base64,AAA'}));
    assert.equal((await h.db.query('select * from study_mcp_learning_writes')).rows.length,0);
    const privileges=await h.db.query<any>("select has_function_privilege('authenticated','write_mcp_learning_state(uuid,text,text,text,jsonb)','execute') as execute, has_table_privilege('authenticated','study_mcp_learning_writes','select') as read, has_function_privilege('service_role','write_mcp_learning_state(uuid,text,text,text,jsonb)','execute') as service");
    assert.deepEqual(privileges.rows[0],{execute:false,read:false,service:true});
  } finally {await h.db.close();}
});

test('competing notes cannot overwrite a changed version and first creation cannot replace an existing tombstone',async()=>{
  const h=await harness();
  try {
    const args={questionId:'wrong',expectedUpdatedAt:createdAt,text:'Keep the approved note'};
    const results=await Promise.allSettled([
      h.service.call('record_stuck_point',{...args,operationId:'competing_note_01'}),
      h.service.call('record_stuck_point',{...args,text:'Other note',operationId:'competing_note_02'}),
    ]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(results.filter(r=>r.status==='rejected').length,1);
    await h.seed(`mcp-mistake-${wrong.operationId}`,'mistake',{},alice,createdAt);
    await assert.rejects(h.service.call('save_wrong_question',wrong),(e:any)=>e.reason==='learning_record_exists');
    assert.ok((await h.row(`mcp-mistake-${wrong.operationId}`)).deleted_at);
    await h.seed('book','notebook',{sections:[{id:'section'}]},bob);
    const b=await new LearningWriteService(h.client,bob).call('save_wrong_question',wrong);
    assert.equal((await h.row(String(b.recordId),bob)).payload.problem,wrong.problem);
    assert.ok((await h.row(String(b.recordId),alice)).deleted_at);
  } finally {await h.db.close();}
});

test('receipt storage failure rolls back the record mutation in the same transaction',async()=>{
  const h=await harness();
  try {
    await h.db.exec("create function fail_test_receipt() returns trigger language plpgsql as $$ begin raise exception 'test receipt failure'; end $$; create trigger fail_test_receipt before insert on study_mcp_learning_writes for each row execute function fail_test_receipt();");
    await assert.rejects(h.service.call('save_wrong_question',wrong),(e:any)=>e.reason==='learning_write_unavailable');
    assert.equal(await h.row(`mcp-mistake-${wrong.operationId}`),undefined);
    await h.db.exec('drop trigger fail_test_receipt on study_mcp_learning_writes;');
    assert.equal((await h.service.call('save_wrong_question',wrong)).replayed,false);
  } finally {await h.db.close();}
});

test('cross-account, missing/deleted destinations and tombstones fail without writes or misleading receipts',async()=>{
  const h=await harness();
  try {
    const bobService=new LearningWriteService(h.client,bob);
    await assert.rejects(bobService.call('save_wrong_question',wrong),(e:any)=>e.reason==='learning_notebook_not_found');
    await assert.rejects(h.service.call('record_stuck_point',{operationId:'other_owner_00001',questionId:'bob-only',expectedUpdatedAt:createdAt,text:'note'}),(e:any)=>e.reason==='learning_record_not_found');
    await assert.rejects(h.service.call('save_wrong_question',{...wrong,sectionId:'missing'}),(e:any)=>e.reason==='learning_section_not_found');
    await h.db.query("update study_records set deleted_at=now() where local_id='book'");
    await assert.rejects(h.service.call('save_wrong_question',wrong),(e:any)=>e.reason==='learning_notebook_not_found');
    await h.db.query("update study_records set deleted_at=now() where local_id='wrong'");
    await assert.rejects(h.service.call('record_stuck_point',{operationId:'deleted_note_0001',questionId:'wrong',expectedUpdatedAt:createdAt,text:'note'}),(e:any)=>e.reason==='learning_record_not_found');
    assert.equal((await h.db.query('select * from study_mcp_learning_writes')).rows.length,0);
    h.setWriteOffline(true); await assert.rejects(h.service.call('save_wrong_question',wrong),(e:any)=>e.reason==='learning_write_unavailable');
  } finally {await h.db.close();}
});

test('MCP writes advertise consent and write scope, omit fileParams, and check access before storage',async()=>{
  for(const locale of ['zh','en'] as const) {
    const h=await harness();let blocked=false,pilot=true;
    const scopes=['study:read'];
    const server=createLearningServer(new LearningService(async()=>({}),'https://study.test'),scopes,async()=>{if(blocked)throw Error('access revoked');},new LearningStateService(h.client,alice),locale,h.service,{isAllowed:()=>pilot,beforeWrite:async()=>{if(blocked)throw Error('access revoked');}});
    const client=new Client({name:'write-test',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();
    await server.connect(a);await client.connect(b);
    try {
      assert.equal((await client.listTools()).tools.length,11);
      let result=await client.callTool({name:'save_wrong_question',arguments:wrong});assert.equal(result.isError,true);assert.equal(h.rpcCalls(),0);
      scopes.push('study:write');
      const list=await client.listTools(); assert.equal(list.tools.length,14);
      for(const tool of learningWriteTools) {
        const d=list.tools.find(t=>t.name===tool.name)!;
        assert.equal(d.annotations?.readOnlyHint,false); assert.equal(d.annotations?.idempotentHint,true);
        assert.equal(d._meta?.['openai/fileParams'],undefined);
        assert.deepEqual(d._meta?.securitySchemes,[{type:'oauth2',scopes:['study:write']}]);
        assert.match(d.description!,locale==='zh'?/同意/:/explicitly agrees/);
        for(const p of Object.values(d.inputSchema.properties||{}) as {description?:string}[])assert.ok(p.description);
      }
      blocked=true;
      result=await client.callTool({name:'save_wrong_question',arguments:wrong});assert.equal(result.isError,true);assert.equal(h.rpcCalls(),0);
      blocked=false;result=await client.callTool({name:'save_wrong_question',arguments:wrong});assert.notEqual(result.isError,true);
      pilot=false;assert.equal((await client.listTools()).tools.length,11);
      result=await client.callTool({name:'save_wrong_question',arguments:wrong});assert.equal(result.isError,true);
      assert.match(JSON.parse((result.content as {text:string}[])[0].text).retry,locale==='zh'?/不要自动重试/:/Do not retry automatically/);
      assert.equal(h.rpcCalls(),1);
    } finally {await client.close();await server.close();await h.db.close();}
  }
});

test('HTTP write path enforces token identity, revoked tokens and account restrictions',async()=>{
  const h=await harness(),token='e'.repeat(64);
  h.env.STUDY_MCP_LEARNING_WRITES_MODE='allowlist';h.env.STUDY_MCP_LEARNING_WRITES_USER_IDS=JSON.stringify([alice]);
  await h.db.query('insert into study_mcp_tokens values($1,$2,$3,$4,$5,$6,$7)',[await contentHash(token),alice,h.env.STUDY_MCP_CLIENT_ID,'https://study.test','https://study.test/mcp','study:write',new Date(Date.now()+3600000).toISOString()]);
  const call=()=>handleMcp(new Request('https://study.test/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:`Bearer ${token}`},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'save_wrong_question',arguments:wrong}})}),h.env,()=>h.client);
  try {
    const response=await call(); assert.equal(response.status,200);assert.equal((await response.json() as any).result.structuredContent.status,'learning_state_saved');
    await h.db.query("insert into account_restrictions values($1,true,'test')",[alice]);assert.equal((await call()).status,403);
    await h.db.query('delete from account_restrictions');await h.db.query('delete from study_mcp_tokens');assert.equal((await call()).status,401);
    assert.equal(h.rpcCalls(),1);
    await h.db.query('delete from auth.users where id=$1',[alice]);assert.equal((await h.db.query('select * from study_mcp_learning_writes')).rows.length,0);
  } finally {await h.db.close();}
});

test('release SQL checks detect missing prerequisites, pass after installation and remain read-only',async()=>{
  const h=await harness();
  try {
    const preflight=await readFile(new URL('../supabase_mcp_learning_writes_preflight.sql',import.meta.url),'utf8');
    const verify=await readFile(new URL('../supabase_mcp_learning_writes_verify.sql',import.meta.url),'utf8');
    for(const sql of [preflight,verify]) {
      const result=await h.db.query<{check_name:string;passed:boolean}>(sql);
      assert.ok(result.rows.length>10);assert.deepEqual(result.rows.filter(r=>!r.passed),[]);
    }
    assert.equal((await h.db.query('select * from study_mcp_learning_writes')).rows.length,0);
    await h.db.exec('alter table study_records drop constraint study_records_record_type_check;');
    assert.equal((await h.db.query<{check_name:string;passed:boolean}>(preflight)).rows.find(r=>r.check_name==='notebook type migration installed')?.passed,false);
    await h.db.exec('drop function write_mcp_learning_state(uuid,text,text,text,jsonb);');
    assert.equal((await h.db.query<{check_name:string;passed:boolean}>(verify)).rows.find(r=>r.check_name==='RPC exists')?.passed,false);
  } finally {await h.db.close();}
});

test('service role can execute the definer RPC but cannot directly read or forge receipts, even after a broad-grant rerun',async()=>{
  const h=await harness();
  try {
    await h.db.exec('grant all on study_mcp_learning_writes to anon,authenticated,service_role; grant execute on function write_mcp_learning_state(uuid,text,text,text,jsonb) to public;');
    await h.db.exec(await readFile(new URL('../supabase_mcp_learning_writes.sql',import.meta.url),'utf8'));
    const checked=await h.db.query<{passed:boolean}>(await readFile(new URL('../supabase_mcp_learning_writes_verify.sql',import.meta.url),'utf8'));
    assert.ok(checked.rows.every(r=>r.passed));
    for(const role of ['anon','authenticated','service_role']) {
      await h.db.exec(`set role ${role};`);
      try {
        await assert.rejects(h.db.query('select receipt from study_mcp_learning_writes'),/permission denied/);
        await assert.rejects(h.db.query("insert into study_mcp_learning_writes values($1,'forged_receipt_001',$2,'{}')",[alice,'a'.repeat(64)]),/permission denied/);
        if(role==='service_role') assert.equal((await h.service.call('save_wrong_question',wrong)).status,'learning_state_saved');
        else await assert.rejects(h.service.call('save_wrong_question',wrong),(e:any)=>e.reason==='learning_write_unavailable');
      } finally {await h.db.exec('reset role;');}
    }
    assert.equal((await h.db.query('select * from study_mcp_learning_writes')).rows.length,1);
  } finally {await h.db.close();}
});

test('migration preserves old browser records and a write-only emergency stop preserves records, receipts and old read access',async()=>{
  const h=await harness();
  try {
    const before=await h.row('wrong');
    const oldRead:any=await new LearningStateService(h.client,alice).call('get_wrong_question',{questionId:'wrong'});
    await h.db.exec(await readFile(new URL('../supabase_mcp_learning_writes.sql',import.meta.url),'utf8'));
    assert.deepEqual(await h.row('wrong'),before);
    const afterRead:any=await new LearningStateService(h.client,alice).call('get_wrong_question',{questionId:'wrong'});
    assert.deepEqual(afterRead.question,oldRead.question);
    assert.equal(afterRead.readOnly,true);
    const receipt=await h.service.call('save_wrong_question',wrong);
    await h.db.exec('revoke execute on function write_mcp_learning_state(uuid,text,text,text,jsonb) from service_role; set role service_role;');
    try {
      await assert.rejects(h.service.call('save_wrong_question',wrong),(e:any)=>e.reason==='learning_write_unavailable');
      assert.equal((await h.db.query('select payload from study_records where user_id=$1 and local_id=$2',[alice,'wrong'])).rows.length,1);
      await h.db.query("insert into study_records(user_id,record_type,local_id,subject,payload) values($1,'mistake','old-browser-record','math',$2)",[alice,{problem:'Old client still saves'}]);
    } finally {await h.db.exec('reset role;');}
    assert.ok(await h.row(String(receipt.recordId)));
    assert.equal((await h.db.query('select * from study_mcp_learning_writes')).rows.length,1);
    await h.db.exec(await readFile(new URL('../supabase_mcp_learning_writes.sql',import.meta.url),'utf8'));
    assert.equal((await h.service.call('save_wrong_question',wrong)).replayed,true);
    assert.equal((await h.db.query('select * from study_mcp_learning_writes')).rows.length,1);
  } finally {await h.db.close();}
});

test('missing write migration fails closed without breaking old learning-state reads',async()=>{
  const h=await harness();
  try {
    await h.db.exec('drop function write_mcp_learning_state(uuid,text,text,text,jsonb);');
    await assert.rejects(h.service.call('create_flashcard',card),(e:any)=>e.reason==='learning_write_unavailable');
    assert.equal((await h.db.query('select * from study_mcp_learning_writes')).rows.length,0);
    const old:any=await new LearningStateService(h.client,alice).call('get_wrong_question',{questionId:'wrong'});
    assert.equal(old.question.problem,h.preserved.problem);
  } finally {await h.db.close();}
});

test('missing base schema aborts installation atomically without leaving a receipt table or RPC',async()=>{
  const db=new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role; create schema auth; create table auth.users(id uuid primary key);');
    await assert.rejects(db.exec(await readFile(new URL('../supabase_mcp_learning_writes.sql',import.meta.url),'utf8')),/study_records/);
    await db.exec('rollback;');
    const result=await db.query<{table_name:unknown;rpc:unknown}>("select to_regclass('public.study_mcp_learning_writes') as table_name,to_regprocedure('public.write_mcp_learning_state(uuid,text,text,text,jsonb)') as rpc");
    assert.deepEqual(result.rows[0],{table_name:null,rpc:null});
  } finally {await db.close();}
});

test('HTTP discovery and cached calls close all three new tools for absent or broken gate configuration while old reads and archives work',async()=>{
  const h=await harness(),token='a'.repeat(64);await seedToken(h,token);
  const proposals={save_wrong_question:wrong,create_flashcard:card,record_stuck_point:{operationId:'gate_note_000001',questionId:'wrong',expectedUpdatedAt:createdAt,text:'Approved synthetic note'}};
  try {
    for(const [mode,list] of [[undefined,undefined],['off',JSON.stringify([alice])],['unknown',JSON.stringify([alice])],['allowlist',undefined],['allowlist','[]'],['allowlist','broken'],['allowlist',JSON.stringify([alice,'*'])],['allowlist',JSON.stringify([bob])],['all','[]']] as const) {
      h.env.STUDY_MCP_LEARNING_WRITES_MODE=mode;h.env.STUDY_MCP_LEARNING_WRITES_USER_IDS=list;
      const tools=(await (await httpRpc(h,token,'tools/list',{})).json() as any).result.tools;
      assert.equal(tools.length,11);assert.ok(tools.some((t:any)=>t.name==='start_learning_session'));assert.ok(tools.some((t:any)=>t.name==='get_wrong_question'));
      for(const [name,args] of Object.entries(proposals)) {
        const response=await httpRpc(h,token,'tools/call',{name,arguments:args});
        const result=(await response.json() as any).result;
        assert.equal(result.isError,true);const failure=JSON.parse(result.content[0].text);
        assert.equal(failure.reason,'learning_writes_disabled');assert.match(failure.retry,/Do not retry automatically/);
      }
    }
    const read=(await (await httpRpc(h,token,'tools/call',{name:'get_wrong_question',arguments:{questionId:'wrong'}})).json() as any).result;
    assert.equal(read.structuredContent.question.problem,h.preserved.problem);
    // The admin fixture still exercises the real archive handler; billing tables
    // are outside this harness, so provide its two harmless empty projections.
    const originalFrom=h.client.from,originalRpc=h.client.rpc;
    // 没有权益行时 loadEffectiveEntitlement 会先走赠送投影 RPC（并链式 abortSignal）；空投影即无权益，管理员仍视同开发者。
    h.client.rpc=(name:string,p:any)=>name==='max_gift_project_entitlement'?{abortSignal:async()=>({data:null,error:null})}:originalRpc(name,p);
    h.client.from=(table:string)=>{
      if(!['usage_entitlements','payment_orders'].includes(table))return originalFrom(table);
      const q:any={select:()=>q,eq:()=>q,not:()=>q,limit:()=>q,abortSignal:()=>q,maybeSingle:async()=>({data:null,error:null})};return q;
    };
    const archive=(await (await httpRpc(h,token,'tools/call',{name:'start_learning_session',arguments:{operationId:'gate_old_archive_01',title:'Synthetic',subject:'math',userText:'x+1=2',assistantText:'Subtract one.'}})).json() as any).result;
    assert.notEqual(archive.isError,true,JSON.stringify(archive));assert.equal((await h.db.query('select * from study_conversations')).rows.length,1);
    assert.equal(h.rpcCalls(),0);assert.equal((await h.db.query('select * from study_mcp_learning_writes')).rows.length,0);
  } finally {await h.db.close();}
});

test('HTTP pilot, explicit all and off transitions preserve scope, receipts, and deletion-safe replay without automatic promotion',async()=>{
  const h=await harness(),token='a'.repeat(64);await seedToken(h,token);
  const list=async()=>((await (await httpRpc(h,token,'tools/list',{})).json()) as any).result.tools;
  const call=async()=>((await (await httpRpc(h,token,'tools/call',{name:'save_wrong_question',arguments:wrong})).json()) as any).result;
  try {
    h.env.STUDY_MCP_LEARNING_WRITES_MODE='allowlist';h.env.STUDY_MCP_LEARNING_WRITES_USER_IDS=JSON.stringify([alice]);
    assert.equal((await list()).length,14);const saved=await call();assert.equal(saved.structuredContent.replayed,false);
    h.env.STUDY_MCP_LEARNING_WRITES_USER_IDS='[]';assert.equal((await list()).length,11);assert.equal((await call()).isError,true);assert.equal(h.rpcCalls(),1);
    h.env.STUDY_MCP_LEARNING_WRITES_MODE='all';assert.equal((await list()).length,11);
    delete h.env.STUDY_MCP_LEARNING_WRITES_USER_IDS;assert.equal((await list()).length,14);
    await h.db.query('update study_records set deleted_at=now(),payload=$2 where local_id=$1',[saved.structuredContent.recordId,{}]);
    assert.equal((await call()).structuredContent.replayed,true);assert.ok((await h.row(saved.structuredContent.recordId)).deleted_at);
    await h.db.query("update study_mcp_tokens set scope='study:read'");assert.equal((await list()).length,11);assert.equal((await call()).isError,true);assert.equal(h.rpcCalls(),2);
    await h.db.query("update study_mcp_tokens set scope='study:write custom:all'");assert.equal((await httpRpc(h,token,'tools/list',{})).status,401);
    assert.equal((await h.db.query('select * from study_mcp_learning_writes')).rows.length,1);
  } finally {await h.db.close();}
});

test('pilot access uses only authenticated identity, never forged headers or model userId, and does not expose another account',async()=>{
  const h=await harness(),aliceToken='a'.repeat(64),bobToken='b'.repeat(64);await seedToken(h,aliceToken);await seedToken(h,bobToken,bob);
  h.env.STUDY_MCP_LEARNING_WRITES_MODE='allowlist';h.env.STUDY_MCP_LEARNING_WRITES_USER_IDS=JSON.stringify([alice]);
  try {
    const list=(await (await httpRpc(h,bobToken,'tools/list',{}, {'X-StudyWAM-User-Id':alice})).json() as any).result.tools;
    assert.equal(list.length,11);
    for(const args of [wrong,{...wrong,userId:alice}]) {
      const result=(await (await httpRpc(h,bobToken,'tools/call',{name:'save_wrong_question',arguments:args},{'X-StudyWAM-User-Id':alice})).json() as any).result;
      assert.equal(result.isError,true);
    }
    const forged=(await (await httpRpc(h,aliceToken,'tools/call',{name:'save_wrong_question',arguments:{...wrong,userId:bob}})).json() as any).result;
    assert.equal(forged.isError,true);assert.equal(h.rpcCalls(),0);
    const cross=(await (await httpRpc(h,aliceToken,'tools/call',{name:'record_stuck_point',arguments:{operationId:'gate_cross_note_01',questionId:'bob-only',expectedUpdatedAt:createdAt,text:'Synthetic note'}})).json() as any).result;
    assert.equal(cross.isError,true);assert.equal(JSON.parse(cross.content[0].text).reason,'learning_record_not_found');
    assert.equal((await h.row('bob-only',bob)).payload.problem,'BOB_PRIVATE');assert.equal((await h.db.query('select * from study_mcp_learning_writes')).rows.length,0);
  } finally {await h.db.close();}
});

test('write authorization is rechecked after request authentication and before the RPC on gate, token, scope, account or identity changes',async()=>{
  for(const change of ['mode','list','token','scope','ban','identity'] as const) {
    const h=await harness(),token='a'.repeat(64);await seedToken(h,token);
    h.env.STUDY_MCP_LEARNING_WRITES_MODE='allowlist';h.env.STUDY_MCP_LEARNING_WRITES_USER_IDS=JSON.stringify([alice]);
    const original=h.client.rpc;
    h.client.rpc=(name:string,p:any)=>name!=='limit_study_mcp'?original(name,p):(async()=>{
      const result=await original(name,p);
      if(change==='mode')h.env.STUDY_MCP_LEARNING_WRITES_MODE='off';
      if(change==='list')h.env.STUDY_MCP_LEARNING_WRITES_USER_IDS='[]';
      if(change==='token')await h.db.exec('delete from study_mcp_tokens;');
      if(change==='scope')await h.db.exec("update study_mcp_tokens set scope='study:read';");
      if(change==='ban')await h.db.query("insert into account_restrictions values($1,true,'synthetic')",[alice]);
      if(change==='identity')await h.db.query('update study_mcp_tokens set user_id=$1',[bob]);
      return result;
    })();
    try {
      const response=await httpRpc(h,token,'tools/call',{name:'save_wrong_question',arguments:wrong});
      assert.equal(response.status,200);const result=(await response.json() as any).result;
      assert.equal(result.isError,true,change);assert.equal(h.rpcCalls(),0,change);assert.equal((await h.db.query('select * from study_mcp_learning_writes')).rows.length,0);
    } finally {
      // 拒绝路径（封禁）可能在响应返回后仍有账号查询在途；PGlite 在查询进行中 close() 会永久挂起，先排空（查询按序执行）。
      await h.db.query('select 1');
      await h.db.close();
    }
  }
});

test('SDK cached write calls re-evaluate the gate before and after asynchronous access checks and factory defaults stay closed',async()=>{
  const h=await harness();let allowed=true,revokeAt='none',checks=0;
  const server=createLearningServer(new LearningService(async()=>({}),'https://study.test'),['study:read','study:write'],async()=>{if(revokeAt==='beforeCall')allowed=false;},new LearningStateService(h.client,alice),'en',h.service,{isAllowed:()=>allowed,beforeWrite:async()=>{checks++;if(revokeAt==='beforeWrite')allowed=false;}});
  const client=new Client({name:'gate-cache',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);
  try {
    assert.equal((await client.listTools()).tools.length,14);
    for(const phase of ['cached','beforeCall','beforeWrite']) {
      allowed=phase!=='cached';revokeAt=phase;
      const result=await client.callTool({name:'save_wrong_question',arguments:wrong});assert.equal(result.isError,true);assert.equal(h.rpcCalls(),0);
    }
    assert.equal(checks,1);assert.equal((await client.listTools()).tools.length,11);
  } finally {await client.close();await server.close();}
  const closed=createLearningServer(new LearningService(async()=>({}),'https://study.test'),['study:read','study:write'],async()=>{},new LearningStateService(h.client,alice),'en',h.service);
  const other=new Client({name:'default-gate',version:'1'}),[c,d]=InMemoryTransport.createLinkedPair();await closed.connect(c);await other.connect(d);
  try {assert.equal((await other.listTools()).tools.length,11);assert.equal((await other.callTool({name:'save_wrong_question',arguments:wrong})).isError,true);assert.equal(h.rpcCalls(),0);}
  finally {await other.close();await closed.close();await h.db.close();}
});
