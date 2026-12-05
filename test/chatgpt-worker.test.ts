import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { Miniflare,convertV4MiniflareOptions } from "miniflare";
import { alice, bob } from "./helpers/mcpHarness.ts";
import { learningStateHarness } from "./helpers/learningStateHarness.ts";
import { contentHash } from "../shared/conversationCloud.ts";

test("Native Worker MCP HTTP: authentication, image save/read and three persisted rounds, local R2 readback and no provider/billing requests",{timeout:30000},async(t)=>{
 const startedAt=performance.now();
 let phase="database fixture and Worker bundle";
 t.signal.addEventListener("abort",()=>{
  const elapsed=Math.round(performance.now()-startedAt);
  if(elapsed>=30000)t.diagnostic(`MCP Worker abort after deadline during ${phase}, elapsed ${elapsed}ms`);
 },{once:true});
 let database: Awaited<ReturnType<typeof learningStateHarness>>["db"] | undefined;
 let runtime: Miniflare | undefined;
 try {
 // Both cold-start operations are independent. Keep them inside the original
 // test deadline, while awaiting both outcomes before propagating an error so
 // a successfully opened database is always registered for cleanup.
 const [fixtureResult,bundleResult]=await Promise.allSettled([
  learningStateHarness(),
  build({entryPoints:["cloudflare/worker.ts"],bundle:true,write:false,format:"esm",platform:"node",mainFields:["module","main"],external:["node:*"],logLevel:"silent",banner:{js:'import { createRequire } from "node:module"; const require = createRequire("/studywam-test.js");'}}),
 ]);
 if(fixtureResult.status==="fulfilled") database=fixtureResult.value.db;
 if(fixtureResult.status==="rejected") throw fixtureResult.reason;
 if(bundleResult.status==="rejected") throw bundleResult.reason;
 const h=fixtureResult.value;
 const bundle=bundleResult.value;
 phase="test migrations and token";
 await h.db.exec("alter table study_records add column created_at timestamptz default now(); create unique index native_write_key on study_records(user_id,record_type,local_id);");
 await h.db.exec(await readFile(new URL("../supabase_mcp_learning_writes.sql",import.meta.url),"utf8"));
 let entitlementPlan="max",downgradeAtCall=false;
 const token="c".repeat(64);
 await h.db.query("insert into study_mcp_tokens values($1,$2,$3,$4,$5,$6,$7)",[await contentHash(token),alice,"https://chatgpt.com/oauth/client.json","https://study.test","https://study.test/mcp","study:read study:write",new Date(Date.now()+3600000).toISOString()]);
 phase="Worker construction";
 const png=Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=","base64"));
 const unexpected:string[]=[];
 const json=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status,headers:{"Content-Type":"application/json"}});
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:bundle.outputFiles[0].text,compatibilityDate:"2026-09-11",compatibilityFlags:["nodejs_compat"],cf:false,
 bindings:{STUDY_MCP_ENABLED:"1",STUDY_MCP_LEARNING_WRITES_MODE:"allowlist",STUDY_MCP_LEARNING_WRITES_USER_IDS:JSON.stringify([alice]),STUDY_MCP_ORIGIN:"https://study.test",STUDY_MCP_CLIENT_ID:"https://chatgpt.com/oauth/client.json",STUDY_MCP_REDIRECT_URIS:h.env.STUDY_MCP_REDIRECT_URIS,SUPABASE_URL:"https://database.invalid",SUPABASE_SERVICE_ROLE_KEY:"test-only"},
 r2Buckets:{R2_CONVERSATIONS:"mcp-local-test"},
 outboundService:async(request:Request)=>{
  const url=new URL(request.url);
  if(url.hostname==="files.oaiusercontent.com") return new Response(png,{headers:{"Content-Type":"image/png"}});
  if(url.hostname!=="database.invalid"){unexpected.push(url.hostname);return json({error:"unexpected"},500);}
  if(url.pathname.startsWith("/rest/v1/rpc/")){
   const name=url.pathname.split("/").at(-1)!;
   if(name==="write_mcp_learning_state") {
    const p=await request.json() as any;
    assert.equal(p.p_user_id,alice);
    const result=await h.db.query<any>("select write_mcp_learning_state($1,$2,$3,$4,$5) as value",[p.p_user_id,p.p_tool,p.p_operation_id,p.p_input_hash,p.p_input]);
    return json(result.rows[0].value);
   }
   if(!["limit_study_mcp","commit_study_conversation"].includes(name)){unexpected.push(name);return json({error:"unexpected RPC"},500);}
   const r=await h.client.rpc(name,await request.json());
   if(name==="limit_study_mcp" && downgradeAtCall) entitlementPlan="plus";
   return json(r.error?{message:r.error.message}:r.data,r.error?503:200);
  }
  const table=url.pathname.split("/").at(-1)!;
  // F12 P-3：接入仅对 Max 开放（2026-09-25 起由 Plus 改为 Max；Plus 会得到 403 mcp_plan_required）。
  if(table==="usage_entitlements")return json([{user_id:alice,plan_key:entitlementPlan,quota_limit:1000,quota_used:0,period_ends_at:"2099-01-01T00:00:00Z"}]);
  // app_settings：#220 起 mcpAccessAllowed 先读产品模式；无行即 subscriptions，由套餐决定。
  if(table==="payment_orders"||table==="admin_users"||table==="app_settings")return json([]);
  if(!["study_mcp_tokens","account_restrictions","study_conversations","study_records","learning_memories"].includes(table)){unexpected.push(table);return json({error:"unexpected table"},500);}
  let query=h.client.from(table).select(url.searchParams.get("select") || "*");
  if(table === "study_records" || table === "learning_memories") {
   for(const [key,value] of url.searchParams) {
    if(value === "is.null") query=query.is(key,null);
    if(value.startsWith("in.(")) query=query.in(key,value.slice(4,-1).split(","));
   }
   for(const part of (url.searchParams.get("order") || "").split(",").filter(Boolean)) {
    const [key,direction]=part.split(".");query=query.order(key,{ascending:direction!=="desc"});
   }
   const start=Number(url.searchParams.get("offset") || 0),limit=Number(url.searchParams.get("limit") || 1000);
   query=query.range(start,start+limit-1);
  }
  for(const [key,v] of url.searchParams)if(v.startsWith("eq."))query=query.eq(key,v.slice(3));
  const r=await query;return json(r.error?{message:r.error.message}:r.data,r.error?503:200);
 }
 } as any));
 runtime=mf;
  let seq=0;
  const rpc=async(method:string,params:unknown,authorized=true,locale?:string)=>{
   phase=`HTTP ${method}${method==="tools/call"?` ${(params as {name?:string}).name || ""}`:""}`;
   const response=await mf.dispatchFetch("https://study.test/mcp",{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream",...(authorized?{Authorization:`Bearer ${token}`} : {}),...(locale?{"X-StudyWAM-Locale":locale}:{})},body:JSON.stringify({jsonrpc:"2.0",id:++seq,method,params})});
   return {status:response.status,data:await response.json() as any};
  };
  const unauth=await rpc("initialize",{},false);assert.equal(unauth.status,401);
  const init=await rpc("initialize",{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"native-test",version:"1"}});assert.equal(init.status,200,JSON.stringify(init));assert.equal(init.data.result.serverInfo.name,"studywam");
  assert.deepEqual(init.data.result.capabilities.extensions["io.modelcontextprotocol/skills"],{});
  assert.equal((await rpc("skills/list",{},false)).status,401);
  const catalog=await rpc("skills/list",{});assert.equal(catalog.data.result.skills.length,1);
  const skill=catalog.data.result.skills[0];
  assert.deepEqual((await rpc("skills/get",{uri:skill.uri})).data.result.skill,skill);
  for(const resource of skill.resources){
   const fetched=await rpc("resources/read",{uri:resource.uri});
   assert.equal(fetched.data.result.contents.length,1);assert.equal(fetched.data.result.contents[0].uri,resource.uri);
   assert.equal(`sha256:${await contentHash(fetched.data.result.contents[0].text)}`,resource.digest);
  }
  assert.equal((await rpc("skills/get",{uri:"file:///etc/passwd"})).data.error.code,-32602);
  await h.db.query("insert into account_restrictions values($1,true,'test ban')",[alice]);
  assert.equal((await rpc("skills/list",{})).status,403);
  await h.db.query("delete from account_restrictions");
  const list=await rpc("tools/list",{});assert.equal(list.data.result.tools.length,14);assert.deepEqual(list.data.result.tools[0].securitySchemes,[{type:"oauth2",scopes:["study:write"]}]);
  assert.equal(list.data.result.tools[0].title,"Start a learning session");
  assert.equal((await rpc("tools/list",{},true,"zh")).data.result.tools[0].title,"开始一段学习");
  const call=async(name:string,args:unknown)=>{
   const result=await rpc("tools/call",{name,arguments:args});assert.equal(result.status,200);assert.notEqual(result.data.result.isError,true,JSON.stringify(result));return JSON.parse(result.data.result.content[0].text);
  };
  const first=await call("start_learning_session",{operationId:"native_start_0001",images:[{file_id:"file-question",download_url:"https://files.oaiusercontent.com/question"}],title:"函数",subject:"math",userText:"$x^2$ 的导数",assistantText:"先说说幂函数法则？"});
  const second=await call("append_learning_turn",{operationId:"native_second_02",conversationId:first.conversationId,expectedRevision:1,userText:"$nx^{n-1}$",assistantText:"这里的 $n$ 是多少？"});
  await call("append_learning_turn",{operationId:"native_third_003",conversationId:first.conversationId,expectedRevision:second.currentRevision,userText:"2，所以是 $2x$",assistantText:"正确。"});
  // No fourth round and no model/host callback. Read the independent local R2 binding.
  const index:any=(await h.db.query("select * from study_conversations where user_id=$1",[alice])).rows[0];assert.equal(index.revision,3);
  const bucket=await mf.getR2Bucket("R2_CONVERSATIONS");
  // Miniflare exposes a runtime proxy; verify its capability before invoking it.
  assert.ok("get" in bucket && typeof bucket.get === "function");
  const stored=await bucket.get(index.object_key);assert.ok(stored);const doc:any=await stored.json();assert.equal(doc.session.messages.length,6);assert.equal(doc.session.messages[5].displayText,"正确。");
  assert.equal(doc.assets.length,1);assert.equal(doc.session.messages[0].imageCount,1);
  const visual=await rpc("tools/call",{name:"read_learning_session",arguments:{conversationId:first.conversationId}});
  assert.equal(visual.data.result.content[1].type,"image");
  assert.equal(visual.data.result.content[1].data,Buffer.from(png).toString("base64"));
  assert.equal(visual.data.result.structuredContent.imageContents,undefined);
  const restored=await call("read_learning_session",{conversationId:first.conversationId});assert.deepEqual(restored.document,doc);
  const state=await call("get_learning_overview",{});assert.equal(state.totals.wrongQuestions,2);
  const question=await call("get_wrong_question",{questionId:"wrong"});assert.equal(question.question.problem,"Solve x + 2 = 5");
  const memories=await call("list_memories",{});assert.equal(memories.items[0].content,"Use short hints");
  assert.doesNotMatch(JSON.stringify([state,question,memories]),/PRIVATE_|DELETED_|BOB_|HISTORY_SECRET/);
  const bobToken="b".repeat(64);
  await h.db.query("insert into study_mcp_tokens values($1,$2,$3,$4,$5,$6,$7)",[await contentHash(bobToken),bob,"https://chatgpt.com/oauth/client.json","https://study.test","https://study.test/mcp","study:read",new Date(Date.now()+3600000).toISOString()]);
  const other=await mf.dispatchFetch("https://study.test/mcp",{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream",Authorization:`Bearer ${bobToken}`},body:JSON.stringify({jsonrpc:"2.0",id:++seq,method:"tools/call",params:{name:"read_learning_session",arguments:{conversationId:first.conversationId}}})});
  const otherResult:any=await other.json();assert.equal(otherResult.result.isError,true);assert.equal(otherResult.result.content.length,1);
  assert.ok("put" in bucket && typeof bucket.put === "function");
  await bucket.put(`${alice}/images/${doc.assets[0].hash}`,new Uint8Array([0,1,2]));
  const corrupt=await rpc("tools/call",{name:"read_learning_session",arguments:{conversationId:first.conversationId}});
  assert.equal(corrupt.data.result.isError,true);assert.equal(corrupt.data.result.content.length,1);
  const metadata=await call("read_learning_session",{conversationId:first.conversationId,includeImages:false});assert.equal(metadata.document.assets.length,1);
  const placement={notebookId:"book",sectionId:"section",subject:"math",chapter:"Equations",timeZone:"UTC"};
  const saved=await call("save_wrong_question",{...placement,operationId:"native_question_01",problem:"x + 1 = 2"});
  const written=await call("get_wrong_question",{questionId:saved.recordId});assert.equal(written.question.problem,"x + 1 = 2");
  const note=await call("record_stuck_point",{operationId:"native_note_00001",questionId:saved.recordId,expectedUpdatedAt:written.question.updatedAt,text:"Which operation comes first?"});
  assert.equal(note.status,"learning_state_saved");
  const card=await call("create_flashcard",{...placement,operationId:"native_card_00001",front:"Undo adding one",back:"Subtract one"});assert.equal(card.recordType,"flashcard");
  const input={...placement,operationId:"native_card_00001",front:"Undo adding one",back:"Subtract one"};
  assert.equal((await call("create_flashcard",input)).replayed,true);
  downgradeAtCall=true;
  const changed=await rpc("tools/call",{name:"create_flashcard",arguments:{...input,operationId:"native_gate_race_01"}});
  assert.equal(changed.status,200);assert.equal(changed.data.result.isError,true);
  assert.equal(JSON.parse(changed.data.result.content[0].text).reason,"mcp_plan_required");
  entitlementPlan="plus";
  assert.equal((await rpc("tools/call",{name:"create_flashcard",arguments:input})).status,403);
  assert.equal((await h.db.query("select * from study_mcp_learning_writes")).rows.length,3);
  assert.deepEqual(unexpected,[]);
 }finally{phase="Worker/database cleanup";try{await runtime?.dispose();}finally{await database?.close();}}
});
