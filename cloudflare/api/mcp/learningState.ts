import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildNotebookContext, learningText, projectLearningRecord, reviewDay, summarizeLearningState, wrongQuestionDetail,
  type LearningItem, type LearningRecord } from '../../../shared/learningStateSummary.ts';
import { mcpLearningStateCopy as copy } from '../../../shared/copy/mcpLearningState.ts';
import { reject } from '../feature-http.ts';
import { createSupabaseMemoryStore, type MemoryStore } from '../memory/service.ts';
import { mcpParameterCopy as params } from '../../../shared/copy/mcpTools.ts';
import { createSupabaseMcpLearningStore, type LearningReadSpec, type McpLearningStore } from '../studyDomain/mcp.ts';

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/);
const timeZone = z.string().max(80).refine(value=>{try{new Intl.DateTimeFormat('en-US',{timeZone:value});return true;}catch{return false;}}).default('UTC').describe(params.timeZone);
const pagination = { offset:z.number().int().min(0).max(15000).default(0).describe(params.offset),limit:z.number().int().min(1).max(50).default(20).describe(params.limit) };
const filters = { notebookId:identifier.optional().describe(params.notebookId),subject:z.string().min(1).max(80).optional().describe(params.subjectFilter) };
export const learningStateSchemas = {
  get_learning_overview:z.object({timeZone}).strict(),
  list_notebooks:z.object(pagination).strict(),
  get_notebook_context:z.object({notebookId:identifier.describe(params.notebookId),timeZone}).strict(),
  list_wrong_questions:z.object({...pagination,...filters}).strict(),
  get_wrong_question:z.object({questionId:identifier.describe(params.questionId)}).strict(),
  list_due_reviews:z.object({...pagination,...filters,timeZone}).strict(),
  list_memories:z.object({...pagination,subject:filters.subject}).strict(),
};
export type LearningStateTool = keyof typeof learningStateSchemas;
const descriptions:Record<LearningStateTool,string> = {
  get_learning_overview:copy.overview,list_notebooks:copy.notebooks,get_notebook_context:copy.context,
  list_wrong_questions:copy.wrongList,get_wrong_question:copy.wrongDetail,list_due_reviews:copy.due,list_memories:copy.memories,
};
export const learningStateTools = (Object.keys(learningStateSchemas) as LearningStateTool[]).map(name=>({name,schema:learningStateSchemas[name],description:descriptions[name]}));

// Counts read the thin projection: no question bodies, image metadata or conversation histories.
const MAX_SCAN = 15000;
const PAGE = 200;
type Filter = { notebookId?:string;subject?:string };
export class LearningStateService {
  private deadlineAt = 0;
  private client:SupabaseClient;
  private userId:string;
  private now:()=>Date;
  private memories:MemoryStore;
  private records:McpLearningStore;
  /** `memories` is the learning-memory store chosen by LEARNING_MEMORY_STORE (selectMemoryStore); `records` the study-record
   * store chosen by STUDY_RECORDS_STORE (selectMcpLearningStore). Both default to Supabase. */
  constructor(client:SupabaseClient,userId:string,now=()=>new Date(),memories?:MemoryStore,records?:McpLearningStore) {
    this.client=client;this.userId=userId;this.now=now;this.memories=memories||createSupabaseMemoryStore(client);this.records=records||createSupabaseMcpLearningStore(client);
  }
  private spec(types:string[],thin:boolean,filters:Filter,offset:number,limit:number,localId?:string):LearningReadSpec {
    return {types,thin,offset,limit,...(filters.notebookId?{notebookId:filters.notebookId}:{}),...(filters.subject?{subject:filters.subject}:{}),...(localId?{localId}:{})};
  }
  private async rows(spec:LearningReadSpec):Promise<Record<string,unknown>[]> {
    const remaining=this.deadlineAt-Date.now();
    if(remaining<=0) reject(503,'learning_state_unavailable',copy.unavailable);
    let data:Record<string,unknown>[]|undefined;
    try { data=await this.records.readPage(this.userId,spec,AbortSignal.timeout(Math.min(8000,remaining))); } catch { /* answered below */ }
    if(!Array.isArray(data)) reject(503,'learning_state_unavailable',copy.unavailable);
    return data;
  }
  private record(row:Record<string,unknown>,isThin=false):LearningRecord {
    return {record_type:String(row.record_type),local_id:String(row.local_id),subject:typeof row.subject==='string'?row.subject:null,
      updated_at:typeof row.updated_at==='string'?row.updated_at:'',deleted_at:row.deleted_at,
      payload:isThin?{notebookId:row.notebookId,sectionId:row.sectionId,status:row.status,nextReview:row.nextReview,stuckPoint:row.stuckPoint,
        name:row.name,sections:row.sections,title:row.title}:row.payload};
  }
  private async scan(timeZone:string,filters:Filter={},includeBooks=true):Promise<LearningItem[]> {
    const items:LearningItem[]=[];
    for(let offset=0;offset<=MAX_SCAN;offset+=PAGE) {
      const rows=await this.rows(this.spec(includeBooks?['mistake','flashcard','notebook']:['mistake','flashcard'],true,filters,offset,PAGE));
      if(offset===MAX_SCAN && rows.length) reject(503,'learning_state_too_large',copy.tooLarge);
      for(const row of rows) {const item=projectLearningRecord(this.record(row,true),timeZone);if(item)items.push(item);}
      if(rows.length<PAGE) return items;
    }
    return items;
  }
  private async getRecord(type:string,localId:string) {
    const rows=await this.rows(this.spec([type],false,{},0,1,localId));
    if(!rows[0]) reject(404,'learning_record_not_found',copy.notFound);
    return this.record(rows[0]);
  }
  async call(name:LearningStateTool,raw:unknown):Promise<Record<string,unknown>> {
    this.deadlineAt=Date.now()+20_000;
    const args=learningStateSchemas[name].parse(raw) as {timeZone?:string;offset?:number;limit?:number;notebookId?:string;subject?:string;questionId?:string};
    const observedAt=this.now().toISOString(),tz=args.timeZone||'UTC',today=reviewDay(observedAt,tz)!;
    const provenance={source:'cloud_synced',observedAt,timeZone:tz,notice:copy.cloudOnly,imagesIncluded:false,readOnly:true};
    const offset=args.offset||0,limit=args.limit||20;
    if(name==='get_learning_overview') return {...provenance,...summarizeLearningState(await this.scan(tz),today)};
    if(name==='get_wrong_question') {
      const question=wrongQuestionDetail(await this.getRecord('mistake',args.questionId!),tz);
      if(!question) reject(404,'learning_record_not_found',copy.notFound);
      return {...provenance,question};
    }
    if(name==='get_notebook_context') {
      const book=projectLearningRecord(await this.getRecord('notebook',args.notebookId!),tz);
      if(!book) reject(404,'learning_record_not_found',copy.notFound);
      const items=[book,...await this.scan(tz,{notebookId:args.notebookId},false)];
      const context=buildNotebookContext(items,args.notebookId!,today);
      if(!context) reject(404,'learning_record_not_found',copy.notFound);
      const recent=await Promise.all(context.recentWrongQuestions.map(async item=>
        projectLearningRecord(await this.getRecord('mistake',item.id),tz)));
      return {...provenance,...context,recentWrongQuestions:recent};
    }
    if(name==='list_memories') {
      let data;
      try { data=await this.memories.listPage(this.userId,{subject:args.subject,offset,limit}); }
      catch { reject(503,'learning_state_unavailable',copy.unavailable); }
      const items=data.slice(0,limit).filter(r=>r.status==='active').map(r=>({id:learningText(r.id,80),source:learningText(r.source,20),
        kind:learningText(r.kind,30),subject:learningText(r.subject,80)||null,content:learningText(r.content,200),updatedAt:learningText(r.updated_at,40)}));
      return {...provenance,items,nextOffset:data.length>limit?offset+limit:null};
    }
    if(name==='list_due_reviews') {
      const items=(await this.scan(tz,args,false)).filter((i):i is Exclude<LearningItem,{kind:'notebook'}>=>i.kind!=='notebook' && i.status!=='mastered' && i.nextReview!==null && i.nextReview<=today)
        .sort((a,b)=>String(a.nextReview).localeCompare(String(b.nextReview))||(a.kind===b.kind?0:a.kind==='mistake'?-1:1)||a.id.localeCompare(b.id));
      const selected=await Promise.all(items.slice(offset,offset+limit).map(async i=>projectLearningRecord(await this.getRecord(i.kind,i.id),tz)));
      return {...provenance,today,items:selected,nextOffset:items.length>offset+limit?offset+limit:null};
    }
    const type=name==='list_notebooks'?'notebook':'mistake';
    const rows=await this.rows(this.spec([type],type==='notebook',args,offset,limit+1));
    const items=rows.slice(0,limit).map(row=>projectLearningRecord(this.record(row,type==='notebook'),tz)).filter(Boolean)
      .map(item=>item?.kind==='notebook'?{id:item.id,name:item.name,updatedAt:item.updatedAt}:item);
    return {...provenance,items,nextOffset:rows.length>limit?offset+limit:null};
  }
}
