import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { mount, window } from "./support-dom.ts";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import type useStudyBackupActions from "../src/backup/useStudyBackupActions.ts";
import type { StudyBackupActionsDeps } from "../src/backup/useStudyBackupActions.ts";

function deferred<T>() { let resolve!: (value:T)=>void, reject!: (error:Error)=>void; const promise=new Promise<T>((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}; }
const backup = {version:1,exportedAt:'2026-09-22T12:00:00Z',data:{notebooks:[],entries:[{id:'imported',problem:'备份题目'}],flashcards:[],customChaptersBySubject:{},historySessions:[]}};
const restored = {historyDeleted:[],history:0,images:0};

async function fixture() {
  Object.defineProperty(globalThis,"localStorage",{value:window.localStorage,configurable:true});
  const parse = deferred<typeof backup>(); const restore = deferred<typeof restored>();
  const events:string[]=[];let confirm=true;let replacement:unknown;let parsed=0;
  const mocks = {
    "src/studyBackup.ts": {
      parseStudyBackupFile: ()=>{parsed++;return parse.promise},
      studyBackupSummary: ()=>({entries:1,flashcards:0,history:0,images:0,notebooks:0}),
      persistStudyBackupLocalData: ()=>{events.push('persist');return ()=>events.push('rollback')},
      restoreStudyBackupRecords: ()=>{events.push('restore');return restore.promise},
    },
    "src/backup/newDeviceRecovery.ts": {markNewDeviceImportImported:()=>events.push('imported')},
  };
  const loaded=await loadRuntimeHook<typeof useStudyBackupActions>('src/backup/useStudyBackupActions.ts',mocks);
  const data:StudyBackupActionsDeps={
    user:{id:'owner'} as StudyBackupActionsDeps['user'],historyOwnerId:'owner',historyOwnerRef:{current:'owner'},
    historyPruneNoticeKey:()=>'',setHistoryPruneAcknowledged:()=>{},setHistoryPruneTotal:()=>{},historyPruneAcknowledged:true,
    notebooks:[],entries:[],flashcards:[],customChaptersBySubject:{},notebooksRef:{current:[]},entriesRef:{current:[]},flashcardsRef:{current:[]},customChaptersBySubjectRef:{current:{}},
    isCurrentOwner:()=>true,scheduleHistoryDeletionTombstones:()=>events.push('tombstones'),refreshLocalStudyData:async()=>[],
    replaceStudyCollections:next=>{events.push('replace');replacement=next;return true},cloudRuntime:{schedule:()=>events.push('cloud')},
  };
  window.confirm=()=>confirm;
  let actions!:ReturnType<typeof useStudyBackupActions>;
  function Probe(){actions=loaded.hook(data);return React.createElement('div',null,actions.backupError)}
  const view=await mount(()=>React.createElement(Probe));
  const start=async()=>{let pending!:Promise<void>;await act(async()=>{pending=actions.handleImportStudyBackup({} as File)});return {pending}};
  return {parse,restore,events,data,view,start,get actions(){return actions},get replacement(){return replacement},get parsed(){return parsed},cancel:()=>{confirm=false},close:async()=>{view.unmount();await loaded.close()}};
}

test('backup ignores a parsed import after account owner changes',async()=>{
 const f=await fixture();try{const {pending}=await f.start();f.data.historyOwnerRef.current='other';await act(async()=>{f.parse.resolve(backup);await pending});assert.deepEqual(f.events,[])}finally{await f.close()}
});
test('a newer import supersedes the earlier parse; only latest import is installed',async()=>{
 const f=await fixture();try{const one=await f.start();const two=await f.start();await act(async()=>{f.parse.resolve(backup);f.restore.resolve(restored);await Promise.all([one.pending,two.pending])});assert.equal(f.parsed,2);assert.equal(f.events.filter(x=>x==='replace').length,1);assert.equal(f.events.filter(x=>x==='imported').length,1)}finally{await f.close()}
});
test('backup merges the latest confirmed refs and rebases edits made while IndexedDB restores',async()=>{
 const f=await fixture();try{const {pending}=await f.start();f.data.entriesRef.current=[{id:'latest',problem:'确认前新增'}];await act(async()=>{f.parse.resolve(backup)});assert.ok(f.events.includes('restore'));f.data.entriesRef.current=[{id:'latest',problem:'恢复中编辑'}];await act(async()=>{f.restore.resolve(restored);await pending});const result=f.replacement as {nextEntries:{id:string;problem:string}[]};assert.ok(result.nextEntries.some(x=>x.id==='imported'));assert.equal(result.nextEntries.find(x=>x.id==='latest')?.problem,'恢复中编辑');assert.deepEqual(f.events,['persist','restore','persist','replace','tombstones','cloud','imported'])}finally{await f.close()}
});
test('failed restore rolls back unchanged data and never marks successful import',async()=>{
 const f=await fixture();try{const {pending}=await f.start();await act(async()=>{f.parse.resolve(backup)});await act(async()=>{f.restore.reject(new Error('disk'));await pending});assert.deepEqual(f.events,['persist','restore','rollback']);assert.ok(f.actions.backupError)}finally{await f.close()}
});
test('failed restore cannot roll back a later edit or touch another account',async()=>{
 for(const mode of ['edit','owner']){const f=await fixture();try{const {pending}=await f.start();await act(async()=>{f.parse.resolve(backup)});if(mode==='edit')f.data.entriesRef.current=[{id:'new'}];else f.data.historyOwnerRef.current='other';await act(async()=>{f.restore.reject(new Error('disk'));await pending});assert.deepEqual(f.events,['persist','restore'])}finally{await f.close()}}
});
test('cancelled import does no persistence and is not marked imported',async()=>{
 const f=await fixture();try{f.cancel();const {pending}=await f.start();await act(async()=>{f.parse.resolve(backup);await pending});assert.deepEqual(f.events,[])}finally{await f.close()}
});
