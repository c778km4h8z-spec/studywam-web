import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { learningStateHarness } from './helpers/learningStateHarness.ts';
import { alice,bob } from './helpers/mcpHarness.ts';
import { LearningStateService,learningStateTools } from '../cloudflare/api/mcp/learningState.ts';
import { createLearningServer,handleMcp } from '../cloudflare/api/mcp/server.ts';
import { LearningService } from '../cloudflare/api/mcp/learning.ts';
import { contentHash } from '../shared/conversationCloud.ts';
const now=()=>new Date('2026-09-26T12:00:00Z');
test('seven read tools expose cloud-only, owner-filtered projections with paginated lists',async()=>{
  const h=await learningStateHarness(),service=new LearningStateService(h.client,alice,now);
  try {
    const overview:any=await service.call('get_learning_overview',{});
    assert.deepEqual(overview.totals,{wrongQuestions:2,flashcards:1,dueReviews:2,unresolvedStuckPoints:1});
    const context:any=await service.call('get_notebook_context',{notebookId:'book'});assert.equal(context.totals.wrongQuestions,1);
    assert.equal(context.sections[0].counts.wrongQuestions,1);
    const books:any=await service.call('list_notebooks',{});assert.equal(books.items[0].name,'Algebra');
    const page:any=await service.call('list_wrong_questions',{limit:1});assert.equal(page.items.length,1);assert.equal(page.nextOffset,1);
    const page2:any=await service.call('list_wrong_questions',{offset:page.nextOffset,limit:1});assert.notEqual(page2.items[0].id,page.items[0].id);assert.equal(page2.nextOffset,null);
    const question:any=await service.call('get_wrong_question',{questionId:'wrong'});assert.equal(question.question.problem,'Solve x + 2 = 5');
    const due:any=await service.call('list_due_reviews',{});assert.equal(due.items.length,2);assert.equal(due.items[0].kind,'flashcard');
    const memories:any=await service.call('list_memories',{});assert.equal(memories.items.length,1);assert.equal(memories.items[0].content,'Use short hints');
    assert.doesNotMatch(JSON.stringify([overview,context,books,page,page2,question,due,memories]),/PRIVATE_|DELETED_|BOB_|HISTORY_SECRET|user_id/);
    for(const read of h.reads) assert.ok(read.filters.some((v:any)=>v.key==='user_id'&&v.value===alice));
    assert.ok(h.reads.some(r=>r.fields.includes('notebookId:payload')&&!r.fields.includes('problem')));
    await assert.rejects(service.call('get_wrong_question',{questionId:'deleted'}));
    await assert.rejects(new LearningStateService(h.client,bob,now).call('get_notebook_context',{notebookId:'book'}));
  }finally{await h.db.close();}
});
test('reads are fresh after deletion and read failures are never disguised as an empty list',async()=>{
  const h=await learningStateHarness(),service=new LearningStateService(h.client,alice,now);
  try {
    await service.call('list_memories',{});
    await h.db.query("update learning_memories set status='deleted' where user_id=$1",[alice]);
    assert.deepEqual((await service.call('list_memories',{})).items,[]);
    await h.db.query("update study_records set deleted_at=now() where user_id=$1 and local_id='wrong'",[alice]);
    await assert.rejects(service.call('get_wrong_question',{questionId:'wrong'}));
    h.setOffline(true);
    await assert.rejects(service.call('list_notebooks',{}),(e:any)=>e.reason==='learning_state_unavailable');
    await assert.rejects(service.call('list_memories',{}),(e:any)=>e.reason==='learning_state_unavailable');
  }finally{await h.db.close();}
});
test('overview scans beyond one database page; filters, stable pagination and date boundaries hold',async()=>{
  const h=await learningStateHarness(),service=new LearningStateService(h.client,alice,()=>new Date('2026-09-26T00:30:00Z'));
  try {
    for(let i=0;i<205;i++) await h.seed(`extra-${i}`,'mistake',{problem:'Extra',nextReview:'2026-09-26'});
    assert.equal((await service.call('get_learning_overview',{}) as any).totals.wrongQuestions,207);
    assert.equal((await service.call('list_due_reviews',{timeZone:'America/Los_Angeles'}) as any).items.length,1);
    assert.equal((await service.call('list_wrong_questions',{notebookId:'book'}) as any).items.length,1);
    assert.equal((await service.call('list_wrong_questions',{subject:'physics'}) as any).items.length,0);
    for(const args of [{userId:bob},{limit:500},{offset:-1},{timeZone:'bad/timezone'}])
      await assert.rejects(service.call('get_learning_overview',args));
  }finally{await h.db.close();}
});
test('MCP SDK advertises all seven tools as read-only; scope and before-call guards precede storage',async()=>{
  const h=await learningStateHarness();let blocked=false;
  const service=new LearningStateService(h.client,alice,now);
  const server=createLearningServer(new LearningService(async()=>{throw new Error('no writes');},'https://study.test'),['study:read'],async()=>{if(blocked)throw new Error('blocked');},service);
  const client=new Client({name:'state-test',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a);await client.connect(b);
  try {
    const list=await client.listTools();assert.equal(list.tools.length,11);
    for(const t of learningStateTools){const descriptor=list.tools.find(tool=>tool.name===t.name)!;assert.equal(descriptor.annotations?.readOnlyHint,true);}
    const result=await client.callTool({name:'get_wrong_question',arguments:{questionId:'wrong'}});assert.notEqual(result.isError,true);
    assert.match(JSON.stringify(result),/Solve x/);
    const invalid=await client.callTool({name:'get_wrong_question',arguments:{questionId:'wrong',userId:bob}});assert.equal(invalid.isError,true);
    blocked=true;const before=h.reads.length;
    const denied=await client.callTool({name:'list_memories',arguments:{}});assert.equal(denied.isError,true);assert.equal(h.reads.length,before);
  }finally{await client.close();await server.close();await h.db.close();}
});
test('authenticated HTTP MCP reads stay account-scoped; bans, revocation and missing read scope stop access',async()=>{
  const h=await learningStateHarness(),token='d'.repeat(64);
  await h.db.query('insert into study_mcp_tokens values($1,$2,$3,$4,$5,$6,$7)',[await contentHash(token),alice,h.env.STUDY_MCP_CLIENT_ID,'https://study.test','https://study.test/mcp','study:read',new Date(Date.now()+3600000).toISOString()]);
  let seq=0;
  const call=()=>handleMcp(new Request('https://study.test/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:`Bearer ${token}`},body:JSON.stringify({jsonrpc:'2.0',id:++seq,method:'tools/call',params:{name:'get_wrong_question',arguments:{questionId:'wrong'}}})}),h.env,()=>h.client);
  try {
    let response=await call();assert.equal(response.status,200);assert.match(await response.text(),/Solve x/);
    await h.db.query("update study_mcp_tokens set scope='study:write'");const before=h.reads.length;
    response=await call();assert.equal((await response.json() as any).result.isError,true);assert.equal(h.reads.length,before);
    await h.db.query("update study_mcp_tokens set scope='study:read'");
    await h.db.query("insert into account_restrictions values($1,true,'test ban')",[alice]);response=await call();assert.equal(response.status,403);
    await h.db.query('delete from account_restrictions');await h.db.query('delete from study_mcp_tokens');response=await call();assert.equal(response.status,401);
  }finally{await h.db.close();}
});

test('native flashcard source flow reads selected full text without mutating study or review records',async()=>{
  const h=await learningStateHarness();
  await h.seed('complex-source','mistake',{problem:'For z = 3 + 4i, find the modulus and the complex conjugate.',notebookId:'book',takeaway:'Use the real and imaginary parts.',nextReview:'2026-10-01'});
  await h.seed('image-source','mistake',{problem:'![diagram](https://private.test/diagram.png)',notebookId:'book'});
  const snapshot=()=>h.db.query('select * from study_records order by user_id,record_type,local_id');
  const before=await snapshot();let writes=0;
  const server=createLearningServer(new LearningService(async()=>{writes++;throw new Error('Unexpected archive write');},'https://study.test'),['study:read'],async()=>{},new LearningStateService(h.client,alice,now));
  const client=new Client({name:'native-card-source-test',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a);await client.connect(b);
  try {
    const listed=await client.callTool({name:'list_wrong_questions',arguments:{notebookId:'book'}});
    assert.notEqual(listed.isError,true);
    assert.match(JSON.stringify(listed),/complex-source/);
    const result=await client.callTool({name:'get_wrong_question',arguments:{questionId:'complex-source'}});
    assert.notEqual(result.isError,true);
    const data=result.structuredContent as any;
    assert.equal(data.question.problem,'For z = 3 + 4i, find the modulus and the complex conjugate.');
    assert.equal(data.question.hasQuestionText,true);
    assert.equal(data.question.problemTextModified,false);
    assert.equal(data.readOnly,true);
    assert.equal(data.imagesIncluded,false);
    const missing=await client.callTool({name:'get_wrong_question',arguments:{questionId:'image-source'}});
    assert.equal((missing.structuredContent as any).question.hasQuestionText,false);
    assert.equal((missing.structuredContent as any).question.problemTextModified,true);
    assert.equal(writes,0);
    assert.deepEqual((await snapshot()).rows,before.rows);
    // This verifies source delivery only, not native host rendering or model behavior.
  }finally{await client.close();await server.close();await h.db.close();}
});
