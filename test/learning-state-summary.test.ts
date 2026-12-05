import test from 'node:test';
import assert from 'node:assert/strict';
import { projectLearningRecord,summarizeLearningState,buildNotebookContext,wrongQuestionDetail,reviewDay,learningText } from '../shared/learningStateSummary.ts';
import { buildReviewQueue } from '../src/review/reviewQueue.ts';
import { visibleStuckPoint } from '../src/study/stuckPoint.ts';
const make=(id:string,payload:Record<string,unknown>,kind='mistake')=>({local_id:id,record_type:kind,subject:'math',payload});
test('learning state counts agree with due-review rules, include unassigned items and never infer mastery',()=>{
  const wrong=[{id:'w1',status:'active',nextReview:'2026-09-26',notebookId:'book',stuckPoint:{source:'student',confirmed:true,text:'Help'}},
    {id:'w2',status:'mastered',nextReview:'2026-09-25'}, {id:'w3',nextReview:'2026-09-27',notebookId:'removed'}, {id:'w4',nextReview:'invalid'}];
  const cards=[{id:'c1',nextReview:'2026-09-25',status:'active',notebookId:'book'}];
  const before=JSON.stringify([wrong,cards]);
  const items=[projectLearningRecord(make('book',{name:'Book',sections:[]},'notebook'))!,
    ...wrong.map(p=>projectLearningRecord(make(p.id,p))!),...cards.map(p=>projectLearningRecord(make(p.id,p,'flashcard'))!)];
  const summary=summarizeLearningState(items,'2026-09-26');
  assert.equal(summary.totals.dueReviews,buildReviewQueue({wrongEntries:wrong,flashcards:cards,now:'2026-09-26',timeZone:'UTC'}).dueItems.length);
  assert.deepEqual(summary.totals,{wrongQuestions:4,flashcards:1,dueReviews:2,unresolvedStuckPoints:1});
  assert.equal(summary.unassigned.wrongQuestions,3);
  assert.equal(buildNotebookContext(items,'book','2026-09-26')?.totals.wrongQuestions,1);
  assert.equal(buildNotebookContext(items,'missing','2026-09-26'),null);
  assert.equal(JSON.stringify([wrong,cards]),before);
});
test('stuck-point visibility matches the existing student/AI evidence contract',()=>{
  for(const value of [{source:'student',text:'Help',confirmed:true},{source:'ai',text:'Help'},
    {source:'ai',text:'Help',evidenceMessageId:'msg-1-valid',contentRevision:'r1'}, {source:'student',text:'x'.repeat(241)},
    {source:'student',text:'Help',cleared:true}]) {
    const result=projectLearningRecord(make('q',{stuckPoint:value}));
    assert.equal(Boolean(result && 'stuckPoint' in result && result.stuckPoint),Boolean(visibleStuckPoint(value)));
  }
});
test('date-only schedules remain local calendar days; timestamp dates follow requested timezone',()=>{
  assert.equal(reviewDay('2026-09-26','America/Los_Angeles'),'2026-09-26');
  assert.equal(reviewDay('2026-09-26T00:30:00Z','America/Los_Angeles'),'2026-09-25');
  assert.equal(reviewDay('2026-02-30'),null);
});
test('detail is allowlisted text, not a payload dump; media locations and tombstones never escape',()=>{
  const row=make('q',{problem:'Question ![photo](https://private.test/token) data:image/png;base64,SECRET',images:['IMAGE_SECRET'],
    messages:['CHAT_SECRET'],selfClaim:'CLAIM_SECRET',unknown:'UNKNOWN_SECRET',takeaway:'Use x'});
  const detail=wrongQuestionDetail(row);
  assert.equal(detail?.problem,'Question');
  assert.equal(detail?.takeaway,'Use x');
  assert.doesNotMatch(JSON.stringify(detail),/SECRET|private\.test|base64|selfClaim|messages/);
  assert.equal(projectLearningRecord({...row,deleted_at:'2026-09-26'}),null);
  assert.equal(wrongQuestionDetail(make('q',{problem:'Question 1 (see the original image)'}))?.hasQuestionText,false);
  assert.equal(learningText('<img src="https://private.test/x">text'),'text');
});
