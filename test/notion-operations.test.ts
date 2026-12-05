import test from 'node:test';
import assert from 'node:assert/strict';
import { A, B, TOKEN_KEY, fullD1 } from './support-notion.ts';
import { createNotionStore } from '../cloudflare/api/notion/store.ts';
import { signPreviewToken, verifyApplyItems, applyNotionImport } from '../cloudflare/api/notion/import.ts';
import { createStudentPlanStore } from '../cloudflare/api/studentPlan/store.ts';
import { createMemoryService } from '../cloudflare/api/memory/service.ts';
import { createD1MemoryStore } from '../cloudflare/api/memory/d1Store.ts';
import { runNotionExport, recoverNotionExport } from '../cloudflare/api/notion/export.ts';
import { exportNeedsRecovery, notionGeneration, runImportCandidate } from '../cloudflare/api/notion/operationStore.ts';
import { openNotionMcp } from '../cloudflare/api/notion/client.ts';
import { createNotionHandler } from '../cloudflare/api/handlers/notion.ts';
import { fakeNotion, RESOURCE_URL } from './support-notion.ts';
import { clearNotionMetadataCache } from '../cloudflare/api/notion/oauth.ts';
import { deleteNotionData } from '../cloudflare/api/notion/store.ts';
import { memoryStore } from './support-memory-store.ts';
import { readFile } from 'node:fs/promises';
import type { D1DatabaseLike } from '../cloudflare/api/types.ts';
import type { NotionImportCandidate } from '../shared/notionImport.ts';
import type { NotionExportInput } from '../shared/notionExport.ts';

const NOW=Date.parse('2026-11-04T00:00:00Z'),PAGE='0123456789abcdef0123456789abcdef';
const INPUT:NotionExportInput={generatedAt:new Date(NOW).toISOString(),timeZone:'UTC',counts:{wrongQuestions:0,flashcards:0,dueReviews:0,unresolvedStuckPoints:0},subjects:[],exams:[],tasks:[],dueReviews:[],wrongQuestions:[],memories:[]};
const CANDIDATES:NotionImportCandidate[]=[{id:'m1',type:'memory',kind:'goal',subject:'math',content:'Studies geometry weekly'},
  {id:'e1',type:'exam',title:'Geometry final',subject:'math',examDate:'2026-12-01',scope:null},
  {id:'t1',type:'task',title:'Finish geometry chapter',subject:'math',dueDate:'2026-11-10'}];
const deferred=<T>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve};};
async function setup() {
  const db=await fullD1({notion:true});let now=NOW;
  const store=createNotionStore(db,{tokenKey:TOKEN_KEY,now:()=>now});
  const connect=()=>store.saveConnection(A,{workspaceId:'workspace',workspaceName:'Workspace',notionUserId:'notion-user',accessToken:'access',refreshToken:'refresh',accessExpiresAt:now+3600000,refreshCapAt:now+86400000});
  await connect();
  const signed=await signPreviewToken('secret',{userId:A,candidates:CANDIDATES,now});
  const selected=()=>verifyApplyItems('secret',{userId:A,now,token:signed.token,items:CANDIDATES});
  const plan=(database:D1DatabaseLike)=>createStudentPlanStore(database,{now:()=>new Date(now)});
  const memory=(database:D1DatabaseLike)=>createMemoryService(createD1MemoryStore(database,{now:()=>new Date(now)}));
  const apply=async()=>applyNotionImport({db,userId:A,items:await selected(),memory:{service:memory,limit:50},plan,now:new Date(now)});
  const run=(mcp:Parameters<typeof runNotionExport>[0]['mcp'])=>runNotionExport({db,store,userId:A,input:INPUT,locale:'en',mcp,now});
  return {db,store,connect,plan,memory,apply,run,tick:(ms:number)=>{now+=ms;}};
}

test('concurrent confirmation writes each real D1 domain record once; retry returns original receipts',async()=>{
  const h=await setup();await Promise.allSettled([h.apply(),h.apply()]);
  const again=await h.apply();assert.deepEqual(again.imported,{memories:1,exams:1,tasks:1});
  const plan=await h.plan(h.db).getPlan(A);assert.equal(plan.exams.length,1);assert.equal(plan.tasks.length,1);
  const memories=await h.memory(h.db).list(A);assert.equal(memories.length,1);
  await h.plan(h.db).deleteExam(A,plan.exams[0]!.id);await h.plan(h.db).deleteTask(A,plan.tasks[0]!.id);await h.memory(h.db).remove(A,memories[0]!.id,'user');
  assert.deepEqual((await h.apply()).imported,again.imported);
  assert.equal((await h.plan(h.db).getPlan(A)).tasks.length,0);assert.equal((await h.memory(h.db).list(A)).length,0);
});

test('a receipt failure rolls back the same D1 write and a partially applied preview resumes',async()=>{
  const h=await setup();
  h.db.sqlite.exec(`CREATE TRIGGER fail_receipt BEFORE UPDATE OF outcome ON notion_import_receipts WHEN NEW.candidate_id='e1' AND NEW.outcome IS NOT NULL BEGIN SELECT RAISE(ABORT,'receipt_failure'); END;`);
  await assert.rejects(h.apply());
  assert.equal((await h.memory(h.db).list(A)).length,1);assert.equal((await h.plan(h.db).getPlan(A)).exams.length,0);
  assert.equal((h.db.sqlite.prepare("SELECT outcome FROM notion_import_receipts WHERE candidate_id='m1'").get() as any).outcome,'{"imported":true}');
  h.db.sqlite.exec('DROP TRIGGER fail_receipt');await h.apply();
  assert.equal((await h.memory(h.db).list(A)).length,1);assert.equal((await h.plan(h.db).getPlan(A)).exams.length,1);assert.equal((await h.plan(h.db).getPlan(A)).tasks.length,1);
});

test('external memory response loss followed by a user deletion cannot resurrect the fingerprint',async()=>{
  const h=await setup();let fail=true,calls=0;const external=memoryStore();
  const service=createMemoryService({...external.store,add:async(...args)=>{calls++;return external.store.add(...args);}});
  const broken:D1DatabaseLike={...h.db,prepare(sql){const p=h.db.prepare(sql);if(!sql.includes('SET outcome=?5'))return p;const wrap=(stmt:typeof p):typeof p=>({...stmt,bind:(...args)=>wrap(stmt.bind(...args)),run:async()=>{if(fail){fail=false;throw new Error('lost receipt');}return stmt.run();}});return wrap(p);}};
  const selected=[CANDIDATES[0]!];const signed=await signPreviewToken('external',{userId:A,candidates:selected,now:NOW});
  const apply=async()=>applyNotionImport({db:broken,userId:A,items:await verifyApplyItems('external',{userId:A,now:NOW,token:signed.token,items:selected}),memory:{service:()=>service,limit:50},plan:null,now:new Date(NOW)});
  await assert.rejects(apply(),/lost receipt/);const memories=await service.list(A);assert.equal(memories.length,1);
  await service.remove(A,memories[0]!.id,'user');
  const retried=await apply();assert.equal(retried.imported.memories,0);assert.equal(retried.skipped.duplicate,1);
  assert.equal((await service.list(A)).length,0);assert.equal(external.rows.length,1);assert.equal(external.rows[0]!.status,'deleted');assert.equal(calls,2);
  await apply();assert.equal(calls,2);
});

test('the strict rolling window admits only three; reconnect does not reset it and the 600-second boundary frees slots',async()=>{
  const h=await setup();assert.deepEqual(await Promise.all(Array.from({length:8},()=>h.store.takeExportSlot(A))),[true,true,true,false,false,false,false,false]);
  h.tick(200000);assert.equal(await h.store.takeExportSlot(A),false);h.tick(200000);assert.equal(await h.store.takeExportSlot(A),false);
  await h.store.deleteConnection(A);await h.connect();assert.equal(await h.store.takeExportSlot(A),false);assert.equal(await h.store.takeExportSlot(B),true);
  h.tick(199999);assert.equal(await h.store.takeExportSlot(A),false);h.tick(1);assert.equal(await h.store.takeExportSlot(A),true);
});

test('concurrent first exports are serialized across separate operation stores',async()=>{
  const h=await setup(),entered=deferred<void>(),finish=deferred<string>();let created=0,updated=0;
  const mcp={createPage:async()=>{created++;entered.resolve();return finish.promise;},updatePage:async()=>{updated++;return 'ok';}};
  const first=h.run(mcp);await entered.promise;
  await assert.rejects(h.run(mcp),(e:any)=>e.code==='notion_refresh_busy');
  finish.resolve(JSON.stringify({id:PAGE}));await first;await h.run(mcp);
  assert.equal(created,1);assert.equal(updated,1);assert.equal((await h.store.getSummary(A))?.exportPageId,PAGE);
});

test('unknown creation result blocks blind retries and accepts a student-selected accessible page',async()=>{
  const h=await setup();let creates=0,reads=0,updates=0;
  const mcp={createPage:async()=>{creates++;throw new Error('response lost');},updatePage:async()=>{updates++;return 'ok';},fetchPage:async()=>{reads++;return 'page';}};
  await assert.rejects(h.run(mcp),(e:any)=>e.code==='notion_export_recovery');assert.equal(await exportNeedsRecovery(h.db,A,NOW),true);
  await assert.rejects(h.run(mcp),(e:any)=>e.code==='notion_export_recovery');assert.equal(creates,1);
  await recoverNotionExport({db:h.db,userId:A,mcp,pageId:`https://www.notion.so/${PAGE}`,now:NOW});
  assert.equal(reads,1);assert.equal(await exportNeedsRecovery(h.db,A,NOW),false);await h.run(mcp);assert.equal(updates,1);assert.equal(creates,1);
});

test('student confirmation of no created page enables a new attempt; no recovery creates anything itself',async()=>{
  const h=await setup();let creates=0;
  const mcp={createPage:async()=>{creates++;return creates===1?'unreadable':JSON.stringify({id:PAGE});},updatePage:async()=>'',fetchPage:async()=>''};
  await assert.rejects(h.run(mcp));await recoverNotionExport({db:h.db,userId:A,mcp,confirmMissing:true,now:NOW});assert.equal(creates,1);
  await h.run(mcp);assert.equal(creates,2);
});

test('an expired creating lease requires reconciliation rather than creating another page',async()=>{
  const h=await setup(),generation=await notionGeneration(h.db,A);
  h.db.sqlite.prepare("INSERT INTO notion_export_operations VALUES(?,?,?,?,?)").run(A,generation,'dead-worker',NOW-1,'creating');
  assert.equal(await exportNeedsRecovery(h.db,A,NOW),true);
  await assert.rejects(h.run({createPage:async()=>{assert.fail('must not create');},updatePage:async()=>''}));
});

test('reauthorization during a token refresh blocks the real external call and old page writeback',async()=>{
  const h=await setup();let calls=0;
  const mcp=openNotionMcp({oauth:{getAccessToken:async()=>{await h.store.deleteConnection(A);await h.connect();return 'new-token';}} as never,
    callTool:async()=>{calls++;return {text:JSON.stringify({id:PAGE}),isError:false};}},A);
  await assert.rejects(h.run(mcp));assert.equal(calls,0);assert.equal((await h.store.getSummary(A))?.exportPageId,null);
  assert.equal(await exportNeedsRecovery(h.db,A,NOW),false);
});

test('late create response cannot attach its page to a reauthorized connection',async()=>{
  const h=await setup(),entered=deferred<void>(),finish=deferred<string>();
  const pending=h.run({createPage:async()=>{entered.resolve();return finish.promise;},updatePage:async()=>''});await entered.promise;
  await h.store.deleteConnection(A);await h.connect();finish.resolve(JSON.stringify({id:PAGE}));await assert.rejects(pending);
  assert.equal((await h.store.getSummary(A))?.exportPageId,null);
});

test('normal token rotation keeps its authorization epoch; reconnect creates a new one and clears page binding',async()=>{
  const h=await setup(),epoch=await notionGeneration(h.db,A),lease=await h.store.acquireRefreshLease(A);
  assert.ok(lease);
  assert.equal(await h.store.commitRefreshedTokens(A,lease,{accessToken:'rotated',refreshToken:'rotated-r',accessExpiresAt:NOW+999999,refreshCapAt:NOW+86400000}),true);
  assert.equal(await notionGeneration(h.db,A),epoch);
  await h.store.setExportPage(A,PAGE);await h.connect();assert.notEqual(await notionGeneration(h.db,A),epoch);
  assert.equal((await h.store.getSummary(A))?.exportPageId,null);
});

test('a delayed old disconnect revokes only its captured token and cannot remove a new authorization',async()=>{
  const h=await setup(),entered=deferred<void>(),finish=deferred<Response>();clearNotionMetadataCache();
  await h.store.saveOAuthClient({clientId:'client',clientSecret:null,redirectUri:'https://app.test/api/notion/callback'});
  const base=fakeNotion(),revoked:string[]=[];
  const handle=createNotionHandler({getClient:()=>({}) as never,requireUser:async()=>({id:A}),fetch:async(input,init)=>{
    const url=String(input);
    if(url.endsWith('/revoke')){revoked.push(new URLSearchParams(String(init?.body)).get('token')||'');entered.resolve();return finish.promise;}
    return base.fetch(url==='https://mcp.notion.com/.well-known/oauth-protected-resource'?RESOURCE_URL:input,init);
  }});
  const pending=handle(new Request('https://app.test/api/notion/disconnect',{method:'POST',body:'{}'}),{NOTION_MCP_ENABLED:'true',NOTION_TOKEN_KEY:TOKEN_KEY,STUDY_DB:h.db} as never);
  await entered.promise;await h.connect();const epoch=await notionGeneration(h.db,A);finish.resolve(new Response(null,{status:200}));await pending;
  assert.equal(await notionGeneration(h.db,A),epoch);assert.equal((await h.store.getTokens(A))?.accessToken,'access');assert.deepEqual(revoked,['refresh']);
});

test('the account fence guards all new operation tables and account cleanup deletes only that owner',async()=>{
  const h=await setup();await h.apply();await h.store.takeExportSlot(A);await h.run({createPage:async()=>JSON.stringify({id:PAGE}),updatePage:async()=>''});
  const tables=['notion_connection_epochs','notion_import_receipts','notion_export_operations','notion_export_window'];
  for(const table of tables)assert.ok((h.db.sqlite.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id=?`).get(A) as any).n>0,table);
  h.db.sqlite.prepare("INSERT INTO notion_connection_epochs(user_id,generation) VALUES(?,'b')").run(B);
  h.db.sqlite.prepare("INSERT INTO notion_import_receipts VALUES(?,'p','c','d',NULL,'l',1,2)").run(B);
  h.db.sqlite.prepare("INSERT INTO notion_export_operations VALUES(?,'b','l',0,'idle')").run(B);
  h.db.sqlite.prepare("INSERT INTO notion_export_window VALUES(?,'request',0)").run(B);
  h.db.sqlite.prepare("INSERT INTO study_domain_account_fences(user_id,reason,created_at) VALUES(?,'deleting','t')").run(A);
  for (const table of tables) {
    const column=table==='notion_import_receipts'?'digest':table==='notion_export_window'?'request_id':'generation';
    await assert.rejects(h.db.prepare(`UPDATE ${table} SET ${column}=${column} WHERE user_id=?1`).bind(A).run(),/study_account_fenced/,table);
    await assert.rejects(h.db.prepare(`INSERT OR REPLACE INTO ${table} SELECT * FROM ${table} WHERE user_id=?1`).bind(A).run(),/study_account_fenced/,table);
  }
  await assert.rejects(h.store.takeExportSlot(A),/study_account_fenced/);
  await assert.rejects(h.connect(),/study_account_fenced/);
  await deleteNotionData(h.db,A);
  for(const table of tables){assert.equal((h.db.sqlite.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id=?`).get(A) as any).n,0,table);assert.equal((h.db.sqlite.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id=?`).get(B) as any).n,1,table);}
});

test('0019 is rerunnable and does not replace a live authorization generation',async()=>{
  const h=await setup(),epoch=await notionGeneration(h.db,A);
  const migration=await readFile(new URL('../d1/0019_notion_operations.sql',import.meta.url),'utf8');
  h.db.sqlite.exec(migration);h.db.sqlite.exec(migration);
  assert.equal(await notionGeneration(h.db,A),epoch);
});
