import test from "node:test";
import assert from "node:assert/strict";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import type useHistoryPersistence from "../src/history/useHistoryPersistence.ts";
import type { HistoryPersistenceDeps } from "../src/history/useHistoryPersistence.ts";

type Session = {id:string;createdAt:string;problem:string;title:string;baseMessageIds:[string,string]};
const session = ():Session => ({id:'session',createdAt:'2026-09-22T12:00:00Z',problem:'题目',title:'历史名称',baseMessageIds:['msg-1-user','msg-2-ai']});
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r});return {promise,resolve}}
async function fixture() {
 const image=deferred();const events:string[]=[];const records:Record<string,unknown>[]=[];let storageFailure=false;
 const loaded=await loadRuntimeHook<typeof useHistoryPersistence>('src/history/useHistoryPersistence.ts',{
  'src/history/historyImages.ts':{persistHistoryMessageImages:async()=>{events.push('images');await image.promise}},
  'src/localStudyStorage.ts':{reserveHistoryWrite:async(ownerId:string,sessionId:string)=>({ownerId,sessionId,version:1,token:'test'}),saveHistorySession:async(record:Record<string,unknown>)=>{events.push('save');if(storageFailure)throw Error('disk');records.push(record);return []}},
 });
 const deps:HistoryPersistenceDeps={historyOwnerId:'owner',historyOwnerRef:{current:'owner'},historyPruneAcknowledged:true,explainRouteKeyRef:{current:'context'},entries:[],flashcards:[],hasFeature:()=>true,scheduleHistoryDeletionTombstones:()=>events.push('tombstones'),refreshLocalStudyData:async()=>{events.push('refresh');return []},setLocalStorageError:(value)=>events.push(typeof value === 'function' ? 'clear-error' : 'error'),cloudRuntime:{schedule:()=>events.push('cloud')}};
 const actions=loaded.hook(deps);
 const calls={
  chat:()=>actions.persistChatHistory(session(),[{id:'msg-1-user',role:'user',content:'题目',apiContent:'题目'}],()=>true),
  solve:()=>actions.persistHistorySnapshot({session:session(),messages:[{id:'msg-1-user',role:'user',content:'题目',apiContent:'题目'}],subjectKey:'math',ownerId:'owner',isCurrent:()=>true}),
  explain:()=>actions.persistExplainHistory({session:session(),question:'题目',subjectKey:'math',explanation:'我的思路',feedback:'反馈',rawFeedback:'反馈',contextKey:'context',hadImage:false,images:[],followUps:[]}),
 };
 return {events,records,deps,image,calls,fail:()=>{storageFailure=true},close:loaded.close};
}
for(const kind of ['chat','solve','explain'] as const){
 test(`${kind} persistence checks owner again after image await`,async()=>{const f=await fixture();try{const pending=f.calls[kind]();await Promise.resolve();f.deps.historyOwnerRef.current='other';f.image.resolve();assert.equal(await pending,false);assert.deepEqual(f.events,['images'])}finally{await f.close()}});
 test(`${kind} persistence writes once and only then schedules cloud and pruning`,async()=>{const f=await fixture();try{f.image.resolve();assert.equal(await f.calls[kind](),true);assert.equal(f.records.length,1);assert.equal(f.records[0].ownerId,'owner');assert.deepEqual(f.events,['images','save','tombstones','cloud','refresh',...(kind==='solve'?['clear-error']:[])])}finally{await f.close()}});
}
test('history disk failure never schedules a cloud record',async()=>{const f=await fixture();try{f.fail();f.image.resolve();assert.equal(await f.calls.solve(),false);assert.deepEqual(f.events,['images','save','error'])}finally{await f.close()}});
test('explain route change discards a stale persistence callback',async()=>{const f=await fixture();try{const pending=f.calls.explain();await Promise.resolve();f.deps.explainRouteKeyRef.current='different';f.image.resolve();assert.equal(await pending,false);assert.deepEqual(f.events,['images'])}finally{await f.close()}});
