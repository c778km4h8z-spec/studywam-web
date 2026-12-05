import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { mount,window } from "./support-dom.ts";
import { isChatgptOAuthAuthorizationRequest, MCP_SCOPES, requestedMcpScopes } from "../shared/chatgptSubmission.ts";
import { SCOPES } from "../cloudflare/api/mcp/oauth.ts";

test("ChatGPT OAuth callback launch is recognized on the canonical path and the observed root-path fallback",()=>{
 const params=new URLSearchParams({response_type:"code",client_id:"client",redirect_uri:"https://chatgpt.com/callback",scope:"study:read study:write",code_challenge:"a".repeat(43),code_challenge_method:"S256",resource:"https://studywam.com/mcp",state:"opaque"});
 assert.equal(isChatgptOAuthAuthorizationRequest("/oauth/authorize",new URLSearchParams()),true);
 assert.equal(isChatgptOAuthAuthorizationRequest("/",params),true);
 params.delete("scope");params.delete("resource");
 assert.equal(isChatgptOAuthAuthorizationRequest("/",params),true);
 params.delete("state");
 assert.equal(isChatgptOAuthAuthorizationRequest("/",params),false);
 assert.equal(isChatgptOAuthAuthorizationRequest("/history",params),false);
});

test('authorization display uses the unchanged server scopes, including old clients that omit scope',()=>{
 assert.deepEqual(SCOPES,MCP_SCOPES);
 assert.deepEqual(requestedMcpScopes(new URLSearchParams()),['study:read','study:write']);
 assert.deepEqual(requestedMcpScopes(new URLSearchParams('scope=study:read')),['study:read']);
 assert.deepEqual(requestedMcpScopes(new URLSearchParams('scope=')),['']);
 assert.equal(requestedMcpScopes(new URLSearchParams('scope=study:writeOther')).includes('study:write'),false);
});

test('connection consent describes individual saves and cancellation makes only an explicit decline request',async()=>{
 const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',logLevel:'silent'});
 const originalFetch=globalThis.fetch;const calls:{path:string;approve:boolean}[]=[];
 try {
  const {ChatgptEntryContent}=await vite.ssrLoadModule('/src/chatgpt/ChatgptEntryContent.tsx');
  globalThis.fetch=async(input,init)=>{calls.push({path:String(input),approve:JSON.parse(String(init?.body)).approve});return Response.json({error:'Local decline fixture'},{status:400});};
  for(const [path,scope] of [['/oauth/authorize',null],['/oauth/authorize','study:read'],['/oauth/authorize','study:write'],['/',null]] as const) {
   const params=new URLSearchParams({client_id:'studywam-claude',response_type:'code',redirect_uri:'https://claude.ai/api/mcp/auth_callback',state:'local-state',code_challenge:'a'.repeat(43),code_challenge_method:'S256'});
   if(scope!==null)params.set('scope',scope);
   window.history.replaceState({},'',path+'?'+params);
   const view=await mount(()=>React.createElement(ChatgptEntryContent,{auth:{accessToken:'synthetic',user:{id:'alice'},refreshSession:async()=>null}}));
   try {
    const body=view.container.textContent||'';
    assert.equal(calls.length,0);
    assert.equal(body.includes('可保存学习会话及题目附件'),scope!=='study:read');
    assert.doesNotMatch(body,/关联账号不等于同意保存某项内容/);
    assert.equal(body.includes('已同步的错题文字'),scope!=='study:write');
    assert.doesNotMatch(body,/不能修改学习状态/);
    assert.equal(view.findAll('button').length,2);
    assert.doesNotMatch(body,/撤销全部插件授权/);
   } finally {view.unmount();}
  }
  window.history.replaceState({},'','/oauth/authorize?client_id=studywam-claude');
  const view=await mount(()=>React.createElement(ChatgptEntryContent,{auth:{accessToken:'synthetic',user:{id:'alice'},refreshSession:async()=>null}}));
  try {await view.click('button:nth-of-type(2)');assert.deepEqual(calls,[{path:'/oauth/authorize',approve:false}]);}
  finally {view.unmount();}
 } finally {globalThis.fetch=originalFetch;window.history.replaceState({},'','/');await vite.close();}
});

test("StudyWAM consent/readback UI: no automatic authorization or generation, storage detail visible, 403 does not refresh",async()=>{
 const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:"custom"});
 const originalFetch=globalThis.fetch;
 let refreshes=0;const calls:{path:string;body:any}[]=[];
 const auth={accessToken:"website-session",user:{id:"alice",email:"test@example.test"},refreshSession:async()=>{refreshes++;return {access_token:"renewed"};}};
 try{
  const {ChatgptEntryContent}=await vite.ssrLoadModule("/src/chatgpt/ChatgptEntryContent.tsx");
  window.history.replaceState({},"","/oauth/authorize?client_id=studywam&scope=study:read%20study:write");
  globalThis.fetch=async(input,init)=>{calls.push({path:String(input),body:JSON.parse(String(init?.body))});return Response.json({error:"账号已封禁"},{status:403});};
  const consent=await mount(()=>React.createElement(ChatgptEntryContent,{auth}));
  try{
   assert.equal(calls.length,0);assert.match(consent.container.textContent || "",/保存的是工具提交的用户文字和教学正文/);
   await consent.click("button");assert.equal(calls.length,1);assert.equal(calls[0].path,"/oauth/authorize");assert.equal(calls[0].body.approve,true);
   assert.equal(refreshes,0);assert.match(consent.find('[role="alert"]').textContent || "",/封禁/);
  }finally{consent.unmount();}
  window.history.replaceState({},"","/?studywam-record=chatgpt-test");calls.length=0;
  globalThis.fetch=async(input,init)=>{calls.push({path:String(input),body:JSON.parse(String(init?.body))});return Response.json({ok:true,document:{schemaVersion:1,imageMode:"text",session:{id:"chatgpt-test",title:"三轮记录",messages:[{id:"u1",role:"user",displayText:"学生完整文字"},{id:"a1",role:"assistant",displayText:"最后一轮教学正文"}]},assets:[]}});};
  const record=await mount(()=>React.createElement(ChatgptEntryContent,{auth}));
  try{
   assert.deepEqual(calls,[{path:"/api/conversations",body:{action:"get",conversationId:"chatgpt-test"}}]);
   assert.match(record.container.textContent || "",/最后一轮教学正文/);assert.match(record.find("details").textContent || "",/保存的是工具提交的用户文字和教学正文/);
   assert.equal(record.find('a[href="/history"]').textContent,"前往学习历史继续原会话");
  }finally{record.unmount();}
 }finally{globalThis.fetch=originalFetch;window.history.replaceState({},"","/");await vite.close();}
});
