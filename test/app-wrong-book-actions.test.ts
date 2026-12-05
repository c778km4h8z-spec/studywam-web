import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { window } from "./support-dom.ts";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import type useWrongBookActions from "../src/wrongBook/useWrongBookActions.ts";
import type { WrongBookActionsDeps } from "../src/wrongBook/useWrongBookActions.ts";
import type useWrongBookReviewActions from "../src/wrongBook/useWrongBookReviewActions.ts";
import type { WrongBookReviewActionsDeps } from "../src/wrongBook/useWrongBookReviewActions.ts";
import type { WrongBookEntry } from "../src/study/runtimeTypes.ts";
import { sm2Update } from "../src/study/sm2.ts";

async function fixture(t: TestContext) {
  const events:string[]=[];let imageFailure=false, saved=true, confirmed=true;
  let next:WrongBookEntry[]=[];let deleted:WrongBookEntry[]=[];let wrote=false;
  const old:WrongBookEntry={id:'old',problem:'原题',imageIds:['old-image'],updatedAt:'2020-01-01T00:00:00Z',status:'active',easiness:2.5,repetition:2,interval:15,reviewCount:2,stuckPoint:{text:'易漏符号',source:'ai',confirmed:false,evidenceMessageId:'msg-123-ai',contentRevision:'original'}};
  const mocks={
    'src/localStudyStorage.ts':{
      saveWrongBookImages:async()=>{events.push('save-images');if(imageFailure)throw Error('image disk failure')},
      deleteWrongBookImages:async()=>{events.push('delete-local-images')},
    },
    'src/cloudWrongBookImages.ts':{deleteWrongBookCloudEntry:async()=>{events.push('delete-cloud-images');return true}},
    'src/images/imageCompression.ts':{readImagesAsCompressedBase64:async()=>({images:[],errors:[]})},
  };
  const edit=await loadRuntimeHook<typeof useWrongBookActions>('src/wrongBook/useWrongBookActions.ts',mocks);
  t.after(edit.close);
  const review=await loadRuntimeHook<typeof useWrongBookReviewActions>('src/wrongBook/useWrongBookReviewActions.ts',mocks);
  t.after(review.close);
  const shared={entries:[old],historyOwnerId:'owner',persist:(items:WrongBookEntry[]|((current:WrongBookEntry[])=>WrongBookEntry[]),options?:{deletedEntries?:WrongBookEntry[]})=>{events.push('persist');next=typeof items==='function'?items(wrote?next:shared.entries):items;wrote=true;deleted=options?.deletedEntries||[];return saved},refreshLocalStudyData:async()=>{events.push('refresh');return []},setLocalStorageError:()=>{},accessToken:'fixture',user:{id:'owner'} as WrongBookActionsDeps['user'],refreshSession:async()=>null,clearSession:()=>{},setClassificationEditorEntryId:()=>{},setContentEditorEntryId:()=>{}};
  const editing:WrongBookActionsDeps={...shared,customChaptersBySubject:{},persistCustomChapters:()=>true,chaptersFor:()=>[],subject:'math',localWrongBookImagesEnabled:true,solve:{getActiveSessionId:()=>'',linkActiveSessionToEntry:async()=>{},lastSavedEntryId:null,setSavedMsg:()=>{}},explain:{problem:'原题',images:[]},notebookPicker:{request:async()=>null,markSaved:()=>{}}};
  const reviewing:WrongBookReviewActionsDeps={...shared,solve:{setLastSavedEntryId:()=>{}}};
  window.confirm=()=>confirmed;
  return {old,events,editing,actions:edit.hook(editing),review:review.hook(reviewing),get next(){return next},get deleted(){return deleted},failImages:()=>{imageFailure=true},failStorage:()=>{saved=false},cancel:()=>{confirmed=false},close:async()=>{await edit.close();await review.close()}};
}

test('wrong-book add image failure does not persist half a record',async(t)=>{
 const f=await fixture(t);try{f.failImages();await assert.rejects(()=>f.actions.addEntry('题','章','原因','math',[{blob:new Blob(['img'])}],false,{}, {notebookId:'book'}),/image disk failure/);assert.deepEqual(f.events,['save-images','delete-local-images']);assert.equal(f.next.length,0)}finally{await f.close()}
});
test('wrong-book local write failure removes only new images and never links the active session',async(t)=>{
 const f=await fixture(t);try{f.failStorage();await assert.rejects(()=>f.actions.addEntry('题','章','原因','math',[],true,{}, {notebookId:'book'}),/没有保存/);assert.deepEqual(f.events,['save-images','persist','delete-local-images'])}finally{await f.close()}
});
test('stuck-point confirm, clear and student edit update the record timestamp',async(t)=>{
 const f=await fixture(t);try{
 f.actions.confirmEntryStuckPoint('old');assert.equal((f.next[0].stuckPoint as {confirmed:boolean}).confirmed,true);assert.notEqual(f.next[0].updatedAt,f.old.updatedAt);
 f.actions.clearEntryStuckPoint('old');assert.equal((f.next[0].stuckPoint as {cleared:boolean}).cleared,true);assert.notEqual(f.next[0].updatedAt,f.old.updatedAt);
 f.actions.saveEntryStuckPoint('old','我漏掉条件');assert.equal((f.next[0].stuckPoint as {source:string}).source,'student');assert.notEqual(f.next[0].updatedAt,f.old.updatedAt);
 }finally{await f.close()}
});
test('editing question text invalidates old AI evidence and retains existing images',async(t)=>{
 const f=await fixture(t);try{await f.actions.saveWrongBookContent('old',{problem:'新题',retainedImageIds:['old-image']});assert.equal(f.next[0].problem,'新题');assert.deepEqual(f.next[0].imageIds,['old-image']);assert.equal((f.next[0].stuckPoint as {cleared:boolean}).cleared,true);assert.notEqual(f.next[0].updatedAt,f.old.updatedAt);assert.ok(!f.events.includes('delete-cloud-images'))}finally{await f.close()}
});
test('successful deletion passes removed records for provider tombstones before deleting either image copy',async(t)=>{
 const f=await fixture(t);try{assert.equal(await f.review.deleteEntry('old'),true);assert.deepEqual(f.deleted,[f.old]);assert.deepEqual(f.next,[]);assert.deepEqual(f.events,['persist','delete-cloud-images','delete-local-images','refresh'])}finally{await f.close()}
});
test('failed local deletion neither queues tombstones nor deletes local/cloud images',async(t)=>{
 const f=await fixture(t);try{f.failStorage();assert.equal(await f.review.deleteEntry('old'),false);assert.deepEqual(f.events,['persist']);assert.deepEqual(f.deleted,[f.old])}finally{await f.close()}
});
test('cancelled delete and reset do nothing',async(t)=>{
 const f=await fixture(t);try{f.cancel();assert.equal(await f.review.deleteEntry('old'),false);await f.review.resetAll();assert.deepEqual(f.events,[])}finally{await f.close()}
});
test('wrong-book review uses shared SM-2 result and reports local persistence failure',async(t)=>{
 const f=await fixture(t);try{assert.equal(f.review.updateReview('old',5),true);const {easiness,repetition,interval}=f.next[0];assert.deepEqual({easiness,repetition,interval},sm2Update({easiness:2.5,repetition:2,interval:15},5));assert.equal(f.next[0].reviewCount,3);f.failStorage();assert.equal(f.review.updateReview('old',0),false)}finally{await f.close()}
});

test('paper explain stores the full local process and updates the same book entry without changing review state', async (t) => {
 const f=await fixture(t);try {
  Object.assign(f.editing.explain,{text:'原讲解',feedback:JSON.stringify({verdict:'反馈',takeaway:'先核对等式两边'}),revisionHistory:[],bookEntryId:'old',sessionId:'explain-session'});
  assert.equal(await f.actions.saveExplainToBook(),'old');
  assert.equal(f.next[0].takeaway,'先核对等式两边');
  assert.equal((f.next[0].explainProcess as {original:string}).original,'原讲解');
  assert.deepEqual(f.next[0].imageIds,['old-image']);assert.equal(f.next[0].interval,15);assert.equal(f.next[0].repetition,2);
  f.failStorage();await assert.rejects(()=>f.actions.saveExplainToBook(),/没有保存成功/);
 }finally{await f.close()}
});

test('paper explain cancelled picker creates nothing; a saved new record remains the target for subsequent supplements', async (t) => {
 const f=await fixture(t);try {
  Object.assign(f.editing.explain,{text:'原讲解',feedback:JSON.stringify({verdict:'反馈'}),revisionHistory:[],sessionId:'explain-session',markBookSaved:(id:string)=>{f.editing.explain.bookEntryId=id;}});
  assert.equal(await f.actions.saveExplainToBook(),null);assert.deepEqual(f.events,[]);
  f.editing.notebookPicker.request=async()=>({notebookId:'book',sectionId:null,reason:'思路没想到'} as any);
  const first=await f.actions.saveExplainToBook();assert.ok(first);assert.equal(f.editing.explain.bookEntryId,first);
  f.editing.entries.splice(0,f.editing.entries.length,...f.next);
  f.editing.explain.feedback=JSON.stringify({verdict:'补充后的反馈'});
  assert.equal(await f.actions.saveExplainToBook(),first);assert.equal(f.next.length,2);
 }finally{await f.close()}
});

test("generated practice stores derived labels in the wrong book without the raw answer and prevents duplicate inserts", async (t) => {
  const f = await fixture(t);
  try {
    f.editing.notebookPicker.request = async () => ({ notebookId: "practice-book", notebookName: "Practice book", sectionId: null, reason: "" });
    const payload = {
      question: { generatedId: "practice-q", stem: "Find the vertex.", answer: "(1, 2)", explanation: "Private standard solution." },
      job: { id: "practice-job", status: "succeeded", questions: [] },
    };
    const result = await f.actions.addGeneratedPracticeQuestion(payload);
    const entry = f.next.find(item => item.id === result.entryId)!;
    assert.equal(entry.source, "generated_practice");
    assert.deepEqual(entry.diagramForbid, ["(1, 2)"]);
    assert.equal(entry.answer, undefined);
    assert.equal(entry.explanation, undefined);
    f.editing.entries.splice(0, f.editing.entries.length, ...f.next);
    assert.deepEqual(await f.actions.addGeneratedPracticeQuestion(payload), { entryId: entry.id, already: true });
    assert.equal(f.events.filter(event => event === "persist").length, 1);
  } finally { await f.close(); }
});

test("wrong-book metadata normalizes valid forbid lists and ignores invalid candidates", async (t) => {
  const f = await fixture(t);
  try {
    await f.actions.addEntry("Practice question.", "", "", "math", [], false, {}, {
      notebookId: "practice-book", diagramForbid: ["  x=1  "],
    });
    assert.deepEqual(f.next[0].diagramForbid, ["x=1"]);
    await f.actions.addEntry("Ordinary question.", "", "", "math", [], false, {}, {
      notebookId: "practice-book", diagramForbid: [7],
    });
    assert.equal(f.next[0].diagramForbid, undefined);
  } finally { await f.close(); }
});

test("editing a practice question clears old forbid metadata while an unchanged save keeps it", async (t) => {
  const f = await fixture(t);
  try {
    f.old.diagramForbid = ["x=1"];
    await f.actions.saveWrongBookContent("old", { problem: f.old.problem, retainedImageIds: ["old-image"] });
    assert.deepEqual(f.next[0].diagramForbid, ["x=1"]);
    await f.actions.saveWrongBookContent("old", { problem: "Different practice question.", retainedImageIds: ["old-image"] });
    assert.deepEqual(f.next[0].diagramForbid, []);
    await f.actions.saveWrongBookContent("old", { problem: f.old.problem, retainedImageIds: [] });
    assert.deepEqual(f.next[0].diagramForbid, []);
  } finally { await f.close(); }
});

test("saving the active practice from Solve keeps its metadata only for the matching question", async (t) => {
  const f = await fixture(t);
  try {
    const matchingQuestion = "Find the vertex.";
    f.editing.solve.getActiveDiagramForbid = problem => problem?.trim() === matchingQuestion ? ["(1, 2)"] : undefined;
    const save = (problem: string, source: string, diagramForbid?: unknown) => f.actions.addEntry(
      problem, "", "", "math", [], true, {}, { notebookId: "practice-book", source, ...(diagramForbid !== undefined ? { diagramForbid } : {}) },
    );
    await save(matchingQuestion, "generated_practice");
    assert.deepEqual(f.next[0].diagramForbid, ["(1, 2)"]);
    await save("Changed question.", "generated_practice");
    assert.equal(f.next[0].diagramForbid, undefined);
    await save(matchingQuestion, "manual");
    assert.equal(f.next[0].diagramForbid, undefined);
    await save(matchingQuestion, "generated_practice", []);
    assert.deepEqual(f.next[0].diagramForbid, []);
    await save(matchingQuestion, "generated_practice", [7]);
    assert.equal(f.next[0].diagramForbid, undefined);
  } finally { await f.close(); }
});
