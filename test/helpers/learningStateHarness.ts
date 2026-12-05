import { mcpHarness, alice, bob } from './mcpHarness.ts';
export async function learningStateHarness() {
  const h=await mcpHarness();
  try {
  await h.db.exec(`create table study_records(user_id uuid,record_type text,local_id text,subject text,payload jsonb,deleted_at timestamptz,updated_at timestamptz default now());
    create table learning_memories(user_id uuid,id text,source text,kind text,subject text,content text,status text,updated_at timestamptz default now());`);
  const reads:{table:string;filters:unknown[];fields:string}[]=[];
  const original=h.client.from;
  let offline=false;
  h.client.from=(table:string)=>{
    if(!['study_records','learning_memories'].includes(table)) return original(table);
    const filters:{key:string;op:string;value:unknown}[]=[];
    let fields='*',start=0,end=999,orders:{key:string;ascending:boolean}[]=[];
    const run=async()=>{
      reads.push({table,filters:[...filters],fields});
      if(offline)return {data:null,error:new Error('database unavailable')};
      const values:unknown[]=[];
      const safe=(key:string)=>{
        if(/^[a-z_]+$/.test(key))return key;
        if(key==='payload->>notebookId')return "payload->>'notebookId'";
        throw new Error(`unexpected column ${key}`);
      };
      const where=filters.map(f=>{
        if(f.op==='is')return `${safe(f.key)} is null`;
        values.push(f.value);
        return `${safe(f.key)} ${f.op==='in'?'= any':'='}${f.op==='in'?'(' : ''}$${values.length}${f.op==='in'?'::text[])':''}`;
      }).join(' and ');
      const order=orders.map(o=>`${safe(o.key)} ${o.ascending?'asc':'desc'}`).join(',');
      const result=await h.db.query<Record<string,unknown>>(`select * from ${table}${where?' where '+where:''}${order?' order by '+order:''} limit ${end-start+1} offset ${start}`,values);
      const project=(row:Record<string,unknown>)=>Object.fromEntries(fields.split(',').map(field=>{
        const [alias,path]=field.split(':');
        if(!path)return [alias,row[alias] instanceof Date ? row[alias].toISOString() : row[alias]];
        return [alias,(row.payload as Record<string,unknown>)?.[path.split(/->>?/)[1]!]];
      }));
      return {data:fields==='*'?result.rows:result.rows.map(project),error:null};
    };
    const q={select:(s='*')=>{fields=s;return q;},eq:(key:string,value:unknown)=>{filters.push({key,op:'eq',value});return q;},
      is:(key:string,value:unknown)=>{filters.push({key,op:'is',value});return q;},in:(key:string,value:unknown)=>{filters.push({key,op:'in',value});return q;},
      order:(key:string,{ascending=true}={})=>{orders.push({key,ascending});return q;},range:(a:number,b:number)=>{start=a;end=b;return q;},
      abortSignal:()=>q,then:(resolve:(v:unknown)=>unknown,reject:(e:unknown)=>unknown)=>run().then(resolve,reject)};
    return q;
  };
  const seed=async(id:string,type:string,payload:unknown,user=alice,deleted:string|null=null)=>{
    await h.db.query('insert into study_records(user_id,record_type,local_id,subject,payload,deleted_at) values($1,$2,$3,$4,$5,$6)',[user,type,id,'math',JSON.stringify(payload),deleted]);
  };
  await seed('book','notebook',{id:'book',name:'Algebra',sections:[{id:'section',name:'Equations'}],cover:'private-cover'});
  await seed('wrong','mistake',{problem:'Solve x + 2 = 5',notebookId:'book',sectionId:'section',status:'active',nextReview:'2026-09-26',
    stuckPoint:{source:'student',confirmed:true,text:'Which side first?'},images:['PRIVATE_IMAGE'],imageIds:['PRIVATE_ID'],conversation:[{text:'PRIVATE_CONVERSATION'}]});
  await seed('card','flashcard',{front:'State the rule',back:'PRIVATE_BACK',notebookId:'book',nextReview:'2026-09-25',status:'active'});
  await seed('mastered','mistake',{problem:'Completed',nextReview:'2026-09-25',status:'mastered'});
  await seed('deleted','mistake',{problem:'DELETED_SECRET'},alice,'2026-09-25');
  await seed('wrong','mistake',{problem:'BOB_SECRET'},bob);
  await seed('history','history',{messages:[{text:'HISTORY_SECRET'}]});
  await h.db.query("insert into learning_memories(user_id,id,source,kind,subject,content,status) values($1,'memory','user','preference','math','Use short hints','active'),($1,'deleted-memory','user','preference','math','DELETED_MEMORY','deleted'),($2,'bob-memory','user','preference','math','BOB_MEMORY','active')",[alice,bob]);
  return {...h,seed,reads,setOffline:(value:boolean)=>{offline=value;}};
  } catch (cause) {
    try { await h.db.close(); } catch (cleanup) { throw new AggregateError([cause, cleanup], "Learning fixture setup and cleanup failed"); }
    throw cause;
  }
}
