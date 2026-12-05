import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mcpHarness,alice,bob } from "./helpers/mcpHarness.ts";
import { handleOAuth,authenticateMcp,pkce } from "../cloudflare/api/mcp/oauth.ts";
import { createLearningServer } from "../cloudflare/api/mcp/server.ts";
import { LearningService,type ConversationCall } from "../cloudflare/api/mcp/learning.ts";
import { createConversationHandler } from "../cloudflare/api/handlers/conversations.ts";
import { contentHash,canonicalSession } from "../shared/conversationCloud.ts";

function authorizeQuery(challenge:string) {return new URLSearchParams({client_id:"https://chatgpt.com/oauth/client.json",redirect_uri:"https://chatgpt.com/connector_platform_oauth_redirect",response_type:"code",resource:"https://study.test/mcp",scope:"study:read study:write",state:"opaque-test-state",code_challenge_method:"S256",code_challenge:challenge});}

test("MCP OAuth: existing identity, discovery, PKCE, one-use code, bound opaque token, scopes and revocation",async()=>{
 const h=await mcpHarness();
 const req=(path:string,init:RequestInit={})=>handleOAuth(new Request(`https://study.test${path}`,init),h.env,()=>h.client);
 try {
  const discovery:any=await(await req("/.well-known/oauth-authorization-server")).json();
  assert.deepEqual(discovery.code_challenge_methods_supported,["S256"]);assert.deepEqual(discovery.grant_types_supported,["authorization_code","refresh_token"]);
  h.env.STUDY_MCP_PERSISTENT_USER_EMAILS="alice@example.test";
  const verifier="a".repeat(64),q=authorizeQuery(await pkce(verifier));
  const consent=await req(`/oauth/authorize?${q}`); assert.equal(consent.status,200); assert.equal(consent.headers.get("X-Frame-Options"),"DENY");
  const bad=new URLSearchParams(q);bad.set("redirect_uri","https://evil.test");assert.equal((await req(`/oauth/authorize?${bad}`)).status,400);
  const weak=new URLSearchParams(q);weak.set("code_challenge_method","plain");assert.equal((await req(`/oauth/authorize?${weak}`)).status,400);
  const post=(query=q,token=`session-${alice}`,origin="https://study.test",approve=true)=>req("/oauth/authorize",{method:"POST",headers:{Origin:origin,Authorization:`Bearer ${token}`},body:JSON.stringify({query:query.toString(),approve})});
  assert.equal((await post(q,"expired")).status,401);
  assert.equal((await post(q,`session-${alice}`,"https://evil.test")).status,403);
  const denied:any=await(await post(q,`session-${alice}`,"https://study.test",false)).json();assert.equal(new URL(denied.redirect).searchParams.get("error"),"access_denied");
  const grant:any=await(await post()).json();const callback=new URL(grant.redirect);
  assert.equal(callback.searchParams.get("state"),"opaque-test-state");assert.equal(callback.searchParams.get("iss"),"https://study.test");
  const code=callback.searchParams.get("code")!;
  const exchange=(v=verifier,resource="https://study.test/mcp")=>req("/oauth/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"authorization_code",client_id:"https://chatgpt.com/oauth/client.json",redirect_uri:q.get("redirect_uri")!,resource,code,code_verifier:v})});
  assert.equal((await exchange("b".repeat(64))).status,400);
  assert.equal((await exchange(verifier,"https://other.test/mcp")).status,400);
  const exchanged=await exchange();assert.equal(exchanged.status,200);const result:any=await exchanged.json();assert.equal(result.expires_in,3600);assert.match(result.refresh_token,/^[a-f0-9]{64}$/);assert.equal(result.refresh_token_expires_in,undefined);assert.equal((await exchange()).status,400);
  const request=new Request("https://study.test/mcp",{headers:{Authorization:`Bearer ${result.access_token}`}});
  assert.equal((await authenticateMcp(request,h.env,h.client)).user.id,alice);
  await assert.rejects(()=>authenticateMcp(new Request(request.url),h.env,h.client));
  const tokenRow:any=(await h.db.query("select * from study_mcp_tokens")).rows[0];assert.equal(tokenRow.token_hash,await contentHash(result.access_token));assert.notEqual(tokenRow.token_hash,result.access_token);
  const refreshRow:any=(await h.db.query("select * from study_mcp_refresh_tokens")).rows[0];assert.equal(refreshRow.persistent,true);assert.equal(refreshRow.expires_at,null);
  const refreshed:any=await(await req("/oauth/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"refresh_token",client_id:"https://chatgpt.com/oauth/client.json",resource:"https://study.test/mcp",refresh_token:result.refresh_token})})).json();assert.equal(refreshed.expires_in,3600);assert.equal(refreshed.refresh_token,result.refresh_token);assert.notEqual(refreshed.access_token,result.access_token);
  assert.equal((await authenticateMcp(new Request("https://study.test/mcp",{headers:{Authorization:`Bearer ${refreshed.access_token}`}}),h.env,h.client)).user.id,alice);
  assert.equal((await req("/oauth/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"refresh_token",client_id:"https://chatgpt.com/oauth/client.json",resource:"https://other.test/mcp",refresh_token:result.refresh_token})})).status,400);
  for(const [field,value] of [["issuer","https://evil.test"],["audience","https://other.test/mcp"],["scope","admin"],["expires_at","2000-01-01"]]) {
   await h.db.query(`update study_mcp_tokens set ${field}=$1`,[value]);await assert.rejects(()=>authenticateMcp(request,h.env,h.client));await h.db.query(`update study_mcp_tokens set ${field}=$1`,[tokenRow[field]]);
  }
  await h.db.exec(`insert into account_restrictions values('${alice}',true,'test ban')`);await assert.rejects(()=>authenticateMcp(request,h.env,h.client));await h.db.exec("delete from account_restrictions");
  assert.equal((await req("/oauth/revoke-all",{method:"POST",headers:{Origin:"https://study.test",Authorization:`Bearer session-${alice}`},body:"{}"})).status,200);
  await assert.rejects(()=>authenticateMcp(request,h.env,h.client));
  await h.db.exec("set role authenticated");await assert.rejects(()=>h.db.query("select * from study_mcp_tokens"));await h.db.exec("reset role");
 }finally{await h.db.close();}
});

test("MCP OAuth: non-allowlisted refresh tokens are finite and expire",async()=>{
 const h=await mcpHarness();
 const req=(path:string,init:RequestInit={})=>handleOAuth(new Request(`https://study.test${path}`,init),h.env,()=>h.client);
 try {
  const verifier="d".repeat(64),q=authorizeQuery(await pkce(verifier));
  const post=await req("/oauth/authorize",{method:"POST",headers:{Origin:"https://study.test",Authorization:`Bearer session-${alice}`},body:JSON.stringify({query:q.toString(),approve:true})});
  const code=new URL((await post.json() as any).redirect).searchParams.get("code")!;
  const exchanged=await req("/oauth/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"authorization_code",client_id:"https://chatgpt.com/oauth/client.json",redirect_uri:q.get("redirect_uri")!,resource:"https://study.test/mcp",code,code_verifier:verifier})});
  const result:any=await exchanged.json();assert.equal(exchanged.status,200);assert.equal(result.refresh_token_expires_in,30*24*60*60);
  await h.db.query("update study_mcp_refresh_tokens set expires_at='2000-01-01'");
  const refreshed=await req("/oauth/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"refresh_token",client_id:"https://chatgpt.com/oauth/client.json",resource:"https://study.test/mcp",refresh_token:result.refresh_token})});
  assert.equal(refreshed.status,400);assert.equal((await refreshed.json() as any).error,"invalid_grant");
 } finally { await h.db.close(); }
});

test("Text learning: three SDK tool turns to actual P4 handler/SQL; last turn persists without another call; lost ACK, failures and conflicts",async()=>{
 const h=await mcpHarness();let writable=true,lostAck=false;
 const originalFetch=globalThis.fetch;let outbound=0;
 globalThis.fetch=async()=>{outbound++;throw new Error("No provider/network calls allowed in this harness");};
 const callFor=(userId:string):ConversationCall=>{
  const handler=createConversationHandler({getClient:()=>h.client,requireUser:async()=>({id:userId} as any),access:async()=>({writable,images:false})});
  return async body=>{const response=await handler(new Request("https://study.test/api/conversations",{method:"POST",body:JSON.stringify(body)}),h.env);const data:any=await response.json();if(!response.ok)throw Object.assign(new Error(data.error),{reason:data.reason});if(lostAck&&body.action==="put"){lostAck=false;throw Error("lost acknowledgement");}return data;};
 };
 const service=new LearningService(callFor(alice),"https://study.test");
 const server=createLearningServer(service,["study:read","study:write"],async()=>{});
 const client=new Client({name:"test",version:"1"});const [a,b]=InMemoryTransport.createLinkedPair();
 try {
  await server.connect(a);await client.connect(b);
  const list=await client.listTools();assert.equal(list.tools.length,4);assert.equal(list.tools.find(t=>t.name==="append_learning_turn")?.annotations?.readOnlyHint,false);
  const invoke=async(name:string,args:any)=>{const r=await client.callTool({name,arguments:args});const body=JSON.parse((r.content as any[])[0].text);assert.notEqual(r.isError,true,JSON.stringify(body));return body;};
  const first={operationId:"first_operation_001",title:"导数",subject:"math" as const,userText:"求导：$f(x)=x^2$\n  保留两个空格\n",assistantText:"先回忆幂函数的求导规则。$x^n$ 的导数是什么？"};
  const one=await invoke("start_learning_session",first);assert.equal(one.revision,1);assert.equal(one.displayVerification,"not_verified");assert.equal(one.status,"submitted_content_saved");
  const second={operationId:"second_operation_002",conversationId:one.conversationId,expectedRevision:1,userText:"$nx^{n-1}$",assistantText:"这里 $n$ 等于多少？"};
  const two=await invoke("append_learning_turn",second);
  const third={operationId:"third_operation_003",conversationId:one.conversationId,expectedRevision:two.currentRevision,userText:"$n=2$，所以是 $2x$。",assistantText:"对，你自己用幂函数法则得到了 $2x$。"};
  const three=await invoke("append_learning_turn",third);assert.equal(three.revision,3);
  await client.close();await server.close(); // leave immediately; no follow-up round/Stop hook
  const restored=await new LearningService(callFor(alice),"https://study.test").read(one.conversationId);
  assert.deepEqual(restored.document!.session.messages.map(m=>m.displayText),[first.userText,first.assistantText,second.userText,second.assistantText,third.userText,third.assistantText]);
  assert.deepEqual(canonicalSession(restored.document!.session),restored.document!.session);
  assert.equal(h.objects.size,3); // immutable documents; no generated provider artifacts
  const replay=await service.append(second);assert.equal(replay.revision,2);assert.equal(replay.currentRevision,3);assert.equal(replay.replayed,true);
  await assert.rejects(()=>service.append({...second,assistantText:"changed"}),/different|操作/);
  await assert.rejects(()=>service.append({...second,operationId:"stale_operation_004"}));
  await assert.rejects(()=>new LearningService(callFor(bob),"https://study.test").read(one.conversationId));
  await assert.rejects(()=>new LearningService(callFor(bob),"https://study.test").append({...third,expectedRevision:0}));
  const fourth={...third,operationId:"fourth_operation_004",expectedRevision:3,userText:"继续",assistantText:"试试 $x^3$。"};
  for(const failure of ["put","head","commit"] as const){h.fault[failure]=true;await assert.rejects(()=>service.append(fourth));h.fault[failure]=false;assert.equal((await service.read(one.conversationId)).row?.revision,3);}
  lostAck=true;await assert.rejects(()=>service.append(fourth));const recovered=await service.append(fourth);assert.equal(recovered.replayed,true);assert.equal(recovered.revision,4);
  const fifth={...fourth,operationId:"fifth_operation_005",expectedRevision:4};writable=false;await assert.rejects(()=>service.append(fifth));writable=true;
  const race=await Promise.allSettled([service.append(fifth),service.append({...fifth,operationId:"other_operation_005"})]);assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
  assert.equal((await service.read(one.conversationId)).document!.session.messages.length,10);
  assert.equal(outbound,0);
 }finally{globalThis.fetch=originalFetch;await client.close();await server.close();await h.db.close();}
});

test("MCP read-only scope cannot write, malformed image inputs rejected, unconfirmed reply never claims saved",async()=>{
 let calls=0;const service=new LearningService(async()=>{calls++;throw Error("storage failure");},"https://study.test");
 for(const scopes of [["study:read"],["study:read","study:write"]]) {
  const server=createLearningServer(service,scopes,async()=>{}),client=new Client({name:"scope-test",version:"1"});const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);
  try{
   const result=await client.callTool({name:"start_learning_session",arguments:{operationId:"operation_scope_001",title:"题",subject:"math",userText:"题目",assistantText:"提示"}});assert.equal(result.isError,true);assert.doesNotMatch(JSON.stringify(result),/submitted_content_saved/);
   const image=await client.callTool({name:"start_learning_session",arguments:{operationId:"operation_scope_001",title:"题",subject:"math",userText:"题目",assistantText:"提示",files:[{}]}});assert.equal(image.isError,true);
  }finally{await client.close();await server.close();}
 }
 assert.equal(calls,1);
});
