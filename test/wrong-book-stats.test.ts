import test from "node:test";
import assert from "node:assert/strict";
import { statsFor, topWithRest, topicLabelFor, reasonLabelFor, percentFor } from "../src/report/wrongBookStats.ts";
import type { GradedEntry } from "../src/study/runtimeTypes.ts";
import type { Notebook } from "../src/notebooks/notebookModel.ts";

const chart = {cat:['red','gray'],chapter:['ink','blue'],grid:'',tick:'',tickSize:12,tooltipBg:'',tooltipInk:'',qing:''};
const base: GradedEntry = {id:'',status:'active',nextReview:'2026-09-22',dateAdded:'2026-09-20',easiness:2.5,repetition:0,interval:1,reviewCount:0};
test("statistics preserve full notebook-aware result for fixed dates and mixed records", t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-09-22T12:00:00')});
  const a={...base,id:'due',category:'审题错误',sectionId:'algebra',reviewCount:3,easiness:1.4};
  const b={...base,id:'future',category:'其他',categoryDetail:' 单位换算 ',sectionId:'geometry',nextReview:'2026-09-24'};
  const c={...base,id:'unclassified',nextReview:'2026-09-21',dateAdded:'2026-08-01'};
  const d={...base,id:'mastered',status:'mastered',category:'计算错了',sectionId:'algebra',dateAdded:'2026-09-15'};
  const book:Notebook={id:'book',name:'数学',cover:'plain',sortOrder:0,createdAt:'',updatedAt:'',sections:[{id:'algebra',name:'代数',sortOrder:0},{id:'geometry',name:'几何',sortOrder:1}]};
  const chapters=[{name:'代数',count:1,fill:'ink'},{name:'几何',count:1,fill:'blue'}];
  const reasons=[{name:'单位换算',count:1,fill:'red'}];
  assert.deepEqual(statsFor([a,b,c,d],chart,[book]),{
    activeList:[a,b,c],masteredList:[d],dueList:[c,a],upcomingList:[b],dueCount:2,
    categoryData:[{name:'审题错误',count:1,fill:'red'},{name:'其他',count:1,fill:'red'}],
    chapterData:chapters,chapterRanking:chapters,reasonDetailData:reasons,reasonDetailRanking:reasons,
    unclassifiedTopicCount:1,unclassifiedReasonCount:1,totalCount:4,classifiedTopicCount:3,
    classifiedReasonCount:3,classifiedActiveTopicCount:2,classifiedActiveReasonCount:2,weekAdded:3,struggling:[a],
  });
});
test("labels, top-with-rest aggregation and empty denominators keep their contracts",()=>{
  assert.equal(topicLabelFor({id:'a',chapter:'其他',chapterDetail:' 圆锥 '}),'圆锥');
  assert.equal(topicLabelFor(null),'未分类');assert.equal(reasonLabelFor(null),'未填写');
  assert.equal(percentFor(1,3),33);assert.equal(percentFor(1,0),0);
  const rows=Array.from({length:7},(_,i)=>({name:String(i),count:7-i,fill:'ink'}));
  assert.deepEqual(topWithRest(rows),[...rows.slice(0,5),{name:'其余类型',count:3,fill:'#B0AEA5',aggregate:true,classCount:2}]);
});
