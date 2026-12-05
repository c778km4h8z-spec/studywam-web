import test from "node:test";
import assert from "node:assert/strict";
import { projectDiagramMessage,restoreDiagramMarkers,createDiagramStreamFilter,validStoredDiagrams,preserveDiagramFields,persistedDiagrams } from "../shared/diagramMessage.ts";
import { canonicalSession,validateConversation } from "../shared/conversationCloud.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { requestContentFor } from "../src/solve/evaluationMarker.ts";
const spec={schemaVersion:1,type:"plot",title:"Line",alt:"A straight line",x:[0,2],fns:[{expr:"x+1",label:"Line",role:"student"}]} as const;
const source=`before<diagram>${JSON.stringify(spec)}</diagram>after`;
test("projection preserves exact placement and provider history",()=>{const message=projectDiagramMessage(source,{student:"x+1"});assert.equal(message.displayText,"beforeafter");assert.equal(message.diagrams?.[0].at,6);assert.equal(projectDiagramMessage(restoreDiagramMarkers(message.displayText,message.diagrams),{student:"x+1"}).displayText,"beforeafter");assert.ok(String(requestContentFor({...message,role:"assistant"})).includes("<diagram>"));});
test("stream at every chunk boundary validates diagrams and never leaks a fourth",()=>{for(let size=1;size<30;size++){const input=source.repeat(4);const filter=createDiagramStreamFilter({student:"x+1"});let output="";for(let i=0;i<input.length;i+=size)output+=filter.push(input.slice(i,i+size));output+=filter.finish();assert.equal((output.match(/<diagram>/g)||[]).length,3);assert.equal(projectDiagramMessage(output,{student:"x+1"}).displayText,"beforeafter".repeat(4));}});
test("pending diagram is visible immediately and interruption stores no raw JSON",()=>{const filter=createDiagramStreamFilter();assert.equal(filter.push('before<diagram>{"alt":"Unfinished'),"before<diagram>");const live=projectDiagramMessage('before<diagram>{"schemaVersion":',{},true);assert.ok(live.diagrams?.[0].pending);const history=buildHistoryMessageRecords([{id:"a",role:"assistant",displayText:'before<diagram>{"schemaVersion":'}]);assert.equal(history[0].displayText,"before");assert.equal(history[0].diagrams,undefined);assert.ok(!JSON.stringify(history).includes("schemaVersion"));});
test("closed rejected diagram without alt survives projection and safe canonical restoration",()=>{const raw='before<diagram>{"schemaVersion":9,"private":"never store me"}</diagram>after';const projected=projectDiagramMessage(raw);assert.equal(projected.displayText,"beforeafter");assert.deepEqual(projected.diagrams,[{at:6,rejected:true,alt:""}]);assert.deepEqual(persistedDiagrams(projected.diagrams),projected.diagrams);assert.ok(validStoredDiagrams(projected.diagrams,projected.displayText));const restored=restoreDiagramMarkers(projected.displayText,projected.diagrams);assert.equal(restored.includes("never store me"),false);assert.deepEqual(projectDiagramMessage(restored).diagrams,projected.diagrams);assert.ok(!JSON.stringify(projected).includes("private"));});
test("empty-alt failure is safe in canonical history and strict about extra fields",async()=>{
  const projected=projectDiagramMessage('A<diagram>{"schemaVersion":9,"secret":"discard"}</diagram>B');
  const session={id:"s",messages:[{id:"a",role:"assistant",...projected}]};
  const canonical=canonicalSession(session);
  validateConversation({schemaVersion:1,imageMode:"text",session:canonical,assets:[]});
  const restored=await restoreHistoryMessages(canonical,{getImage:async()=>null,readImage:async()=>{throw Error();}});
  assert.deepEqual(restored[0].diagrams,projected.diagrams);
  assert.equal(JSON.stringify(canonical).includes("secret"),false);
  const bad=[
    [{at:1,rejected:true,alt:"",spec}],
    [{at:1,rejected:true,alt:"",raw:"secret"}],
    [{at:3,rejected:true,alt:""}],
    [{at:1,rejected:true,alt:" "}],
  ];
  for(const value of bad)assert.equal(validStoredDiagrams(value,"AB"),false);
});
test("oversized JSON is rejected and retains following text",()=>{const filter=createDiagramStreamFilter();const output=filter.push('<diagram>'+" ".repeat(40000)+'</diagram>following')+filter.finish();assert.equal(projectDiagramMessage(output).displayText,"following");});
test("canonical round trip and local restoration retain diagrams",async()=>{const projected=projectDiagramMessage(source,{student:"x+1"});const session={id:"s",messages:[{id:"u",role:"user",displayText:"x+1"},{id:"a",role:"assistant",...projected}]};const canonical=canonicalSession(session);validateConversation({schemaVersion:1,imageMode:"text",session:canonical,assets:[]});const restored=await restoreHistoryMessages(canonical,{getImage:async()=>null,readImage:async()=>{throw Error();}});assert.deepEqual(restored[1].diagrams,projected.diagrams);assert.ok(validStoredDiagrams(projected.diagrams,projected.displayText,{student:"x+1"}));});
test("old client omission preserves local diagrams but explicit clearing is respected",()=>{const projected=projectDiagramMessage(source,{student:"x+1"});const current={messages:[{id:"a",...projected}]};const incoming={messages:[{id:"a",displayText:projected.displayText}]};assert.deepEqual((preserveDiagramFields(current,incoming).messages[0] as {diagrams?:unknown}).diagrams,projected.diagrams);assert.deepEqual(preserveDiagramFields(current,{messages:[{...incoming.messages[0],diagrams:[]}]}).messages[0].diagrams,[]);assert.throws(()=>preserveDiagramFields(current,{messages:[{id:"a",displayText:"changed"}]}),/diagram_context_conflict/);});
test("legacy and no-diagram message shapes remain unchanged",()=>{assert.deepEqual(projectDiagramMessage("Plain text"),{apiContent:"Plain text",displayText:"Plain text"});assert.deepEqual(preserveDiagramFields(null,{messages:[{id:"a",displayText:"text"}]}),{messages:[{id:"a",displayText:"text"}]});assert.equal(validStoredDiagrams([{at:99,spec}],"short"),false);});

test("cloud validates descriptor keys independently of JSON object ordering",()=>{const message=projectDiagramMessage(source,{student:"x+1"});const sorted=JSON.parse(JSON.stringify(message.diagrams),(key,value)=>value&&typeof value==="object"&&!Array.isArray(value)?Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])):value);assert.ok(validStoredDiagrams(sorted,message.displayText,{student:"x+1"}));});
