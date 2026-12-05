import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { sm2Update } from '../src/study/sm2.ts';

const alice='00000000-0000-4000-8000-000000000001';
const bob='00000000-0000-4000-8000-000000000002';
const version='2026-10-13T10:00:00.000Z';
const hash='a'.repeat(64);
const client='https://chatgpt.com/oauth/client.json';
const operation='review_operation_001';
const source={id:'card',front:'Undo addition?',back:'Subtract',easiness:2.5,repetition:2,interval:6,reviewCount:4,
  nextReview:'2026-10-13',status:'active',updatedAt:version,unknownField:{keep:true},selfClaim:{source:'student'}};
type Binding={user:string;client:string;operation:string;card:string;version:string;zone:string;choice:'know'|'again';hash:string};
const binding:Binding={user:alice,client,operation,card:'card',version,zone:'UTC',choice:'know',hash};
type Receipt=Record<string,unknown>;

async function harness() {
  const db=new PGlite();
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema auth;create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    create table public.account_restrictions(user_id uuid primary key references auth.users(id) on delete cascade,
      banned boolean not null default false,reason text,updated_by uuid,banned_at timestamptz);
    create table public.admin_users(user_id uuid primary key);
    create table public.payment_orders(order_id text primary key,user_id uuid references auth.users(id) on delete cascade,
      amount_cents integer,currency text,created_at timestamptz,status text);`);
  await db.query('insert into auth.users(id) values($1),($2)',[alice,bob]);
  for (const file of ['supabase_cloud_backup.sql','supabase_notebooks.sql','supabase_account_deletion.sql',
    'supabase_mcp_review_widgets.sql','supabase_mcp_review_widgets.sql'])
    await db.exec(await readFile(new URL(`../${file}`,import.meta.url),'utf8'));
  const seed=async(id='card',user=alice,type='flashcard',payload:Record<string,unknown>={...source,id})=>{
    await db.query('insert into study_records(user_id,record_type,local_id,subject,payload,updated_at) values($1,$2,$3,$4,$5,$6)',
      [user,type,id,'math',payload,version]);
  };
  await seed();await seed('bob-card',bob);await seed('wrong',alice,'mistake');
  const args=(b:Binding)=>[b.user,b.client,b.operation,b.card,b.version,b.zone,b.choice,b.hash];
  const prepare=async(overrides:Partial<Binding>={})=>(await db.query<{result:Receipt}>(
    'select prepare_mcp_review($1,$2,$3,$4,$5,$6,$7,$8) as result',args({...binding,...overrides}))).rows[0]!.result;
  const patch=(choice:'know'|'again'='know')=>{
    const result=sm2Update(source,choice==='know'?3:0);
    const date=new Date();date.setUTCHours(0,0,0,0);date.setUTCDate(date.getUTCDate()+result.interval);
    return {...result,nextReview:date.toISOString().slice(0,10),status:result.interval>=60?'mastered':'active',reviewCount:source.reviewCount+1};
  };
  const grade=async(overrides:Partial<Binding>={},value:unknown=patch(overrides.choice??'know'))=>(await db.query<{result:Receipt}>(
    'select grade_mcp_review($1,$2,$3,$4,$5,$6,$7,$8,$9) as result',[...args({...binding,...overrides}),value])).rows[0]!.result;
  const row=async(id='card',user=alice)=>(await db.query<{payload:typeof source;updated_at:Date;deleted_at:Date|null}>(
    'select payload,updated_at,deleted_at from study_records where user_id=$1 and local_id=$2',[user,id])).rows[0];
  const grant=async(op=operation,user=alice)=>(await db.query<Record<string,unknown>>(
    'select * from study_mcp_review_grants where user_id=$1 and operation_id=$2',[user,op])).rows[0];
  return {db,seed,prepare,grade,patch,row,grant};
}

test('review migration reruns with RLS and server-only RPC execution, no direct capability access',async()=>{
  const h=await harness();
  try {
    // A rerun must remove unintended schema-default/direct grants too.
    await h.db.exec(`grant all on study_mcp_review_grants to public,anon,authenticated,service_role;
      grant execute on function prepare_mcp_review(uuid,text,text,text,timestamptz,text,text,text),
      grade_mcp_review(uuid,text,text,text,timestamptz,text,text,text,jsonb) to public,anon,authenticated;`);
    await h.db.exec(await readFile(new URL('../supabase_mcp_review_widgets.sql',import.meta.url),'utf8'));
    for(const role of ['anon','authenticated','service_role']) {
      const r=(await h.db.query<Record<string,boolean>>(`select
        has_table_privilege($1,'study_mcp_review_grants','select') as read,
        has_table_privilege($1,'study_mcp_review_grants','insert') as write,
        has_function_privilege($1,'prepare_mcp_review(uuid,text,text,text,timestamptz,text,text,text)','execute') as prepare,
        has_function_privilege($1,'grade_mcp_review(uuid,text,text,text,timestamptz,text,text,text,jsonb)','execute') as grade`,[role])).rows[0];
      assert.deepEqual(r,{read:false,write:false,prepare:role==='service_role',grade:role==='service_role'});
    }
    const r=(await h.db.query<{relrowsecurity:boolean}>("select relrowsecurity from pg_class where oid='study_mcp_review_grants'::regclass")).rows[0];
    assert.equal(r!.relrowsecurity,true);
    const functions=(await h.db.query<{prosecdef:boolean;proconfig:string[]}>(
      "select prosecdef,proconfig from pg_proc where proname in ('prepare_mcp_review','grade_mcp_review','protect_mcp_review_version')")).rows;
    assert.equal(functions.length,3);
    assert.ok(functions.every(f=>f.prosecdef&&f.proconfig.includes('search_path=""')));
    await h.db.exec('set role authenticated;');
    await assert.rejects(h.prepare(),/permission denied/);
    await assert.rejects(h.db.query('select * from study_mcp_review_grants'),/permission denied/);
    await h.db.exec('reset role;');
    await h.db.exec('set role service_role;');
    assert.equal((await h.prepare()).status,'review_ready');
    await assert.rejects(h.db.query('select * from study_mcp_review_grants'),/permission denied/);
    await h.db.exec('reset role;');
  } finally {await h.db.close();}
});

test('review prepare binds a five-minute hashed capability and rotates only identical unconsumed issuance',async()=>{
  const h=await harness();
  try {
    const first=await h.prepare();assert.equal(first.status,'review_ready');
    const expiry=Date.parse(String(first.expiresAt));
    assert.ok(expiry>Date.now()+290000&&expiry<=Date.now()+300100);
    const original=await h.grant();assert.equal(original!.token_hash,hash);assert.equal(original!.receipt,null);
    const nextHash='b'.repeat(64);
    assert.equal((await h.prepare({hash:nextHash})).status,'review_ready');
    assert.equal((await h.grant())!.token_hash,nextHash);
    assert.equal((await h.grade()).reason,'review_grant_invalid');
    assert.equal((await h.grade({hash:nextHash})).status,'review_saved');
    const saved=await h.grant();
    const replay=await h.prepare({hash:'c'.repeat(64)});
    assert.equal(replay.replayed,true);assert.equal(replay.status,'review_saved');
    assert.deepEqual(await h.grant(),saved);
    const stored=JSON.stringify(saved);
    assert.doesNotMatch(stored,/Undo addition|Subtract|unknownField|selfClaim/);
  } finally {await h.db.close();}
});

test('review prepare rejects reused binding, stale versions, tombstones, foreign cards and invalid data',async()=>{
  const h=await harness();
  try {
    await h.prepare();
    for(const value of [{client:'other-client'},{card:'bob-card'},{version:'2026-10-12T10:00:00Z'},
      {zone:'Asia/Shanghai'},{choice:'again' as const}]) assert.equal((await h.prepare(value)).reason,'operation_reused');
    assert.equal((await h.prepare({operation:'review_operation_002',card:'bob-card'})).reason,'learning_record_not_found');
    assert.equal((await h.prepare({operation:'review_operation_002',card:'wrong'})).reason,'learning_record_not_found');
    assert.equal((await h.prepare({operation:'review_operation_002',version:'2026-10-12T10:00:00Z'})).reason,'learning_version_conflict');
    for(const value of [{operation:'short'},{hash:'token-plaintext'},{zone:'Invalid/Zone'},{client:''},{card:"card' OR true --"}])
      assert.equal((await h.prepare(value)).reason,'invalid_review');
    await h.db.query('update study_records set deleted_at=clock_timestamp() where user_id=$1 and local_id=$2',[alice,'card']);
    assert.equal((await h.prepare({operation:'review_operation_002'})).reason,'learning_record_not_found');
    assert.equal((await h.grade()).reason,'learning_record_not_found');
    assert.equal((await h.grant())!.receipt,null);
  } finally {await h.db.close();}
});

test('review grade validates full capability before replay, rejecting cross-account, client, card and token',async()=>{
  const h=await harness();
  try {
    await h.prepare();
    const invalid=[{user:bob},{client:'other-client'},{card:'wrong'},{hash:'b'.repeat(64)},
      {version:'2026-10-12T10:00:00Z'},{zone:'Asia/Shanghai'},{choice:'again' as const}];
    for(const value of invalid) assert.equal((await h.grade(value)).reason,'review_grant_invalid');
    assert.equal((await h.row())!.payload.reviewCount,4);
    assert.equal((await h.grade()).status,'review_saved');
    for(const value of invalid) assert.equal((await h.grade(value)).reason,'review_grant_invalid');
  } finally {await h.db.close();}
});

test('review grade merges server SM2 fields, preserves unknown content and keeps timestamps strictly monotonic',async()=>{
  const h=await harness();
  try {
    const future='2090-01-01T00:00:00.123456Z';
    await h.db.query('update study_records set updated_at=$1 where user_id=$2 and local_id=$3',[future,alice,'card']);
    await h.prepare({version:future});
    const result=await h.grade({version:future}),row=await h.row();
    assert.equal(result.status,'review_saved');assert.equal(result.replayed,false);
    assert.equal(result.easiness,2.36);assert.equal(result.repetition,3);assert.equal(result.interval,15);assert.equal(result.reviewCount,5);
    assert.deepEqual(row!.payload,{...source,...h.patch(),updatedAt:result.updatedAt});
    assert.equal(row!.payload.updatedAt,row!.updated_at.toISOString());
    const delta=(await h.db.query<{ms:number}>('select extract(epoch from (updated_at-$1::timestamptz))*1000 as ms from study_records where user_id=$2 and local_id=$3',
      [future,alice,'card'])).rows[0]!.ms;
    assert.ok(Number(delta)>=1);
    assert.equal((await h.db.query('select * from study_backup_sync_state')).rows.length,0);
    const count=(await h.db.query<{count:number}>('select count(*)::integer as count from study_mcp_review_grants')).rows[0]!.count;
    assert.equal(count,1);
  } finally {await h.db.close();}
});

test('review lost-response replay survives expiry, newer edits and deletion without regrading or resurrection',async()=>{
  const h=await harness();
  try {
    await h.prepare();const first=await h.grade();
    const [a,b]=await Promise.all([h.grade(),h.grade()]);
    assert.deepEqual(a,{...first,replayed:true});assert.deepEqual(b,a);
    await h.db.query('update study_mcp_review_grants set expires_at=clock_timestamp()-interval \'1 minute\' where user_id=$1',[alice]);
    await h.db.query('update study_records set updated_at=updated_at+interval \'1 day\',payload=$1,deleted_at=clock_timestamp() where user_id=$2 and local_id=$3',
      [{id:'card',back:'Later edit'},alice,'card']);
    assert.deepEqual(await h.grade({},null),{...first,replayed:true});
    assert.deepEqual((await h.row())!.payload,{id:'card',back:'Later edit'});assert.ok((await h.row())!.deleted_at);
    await h.db.query('delete from study_records where user_id=$1 and local_id=$2',[alice,'card']);
    assert.deepEqual(await h.grade({},null),{...first,replayed:true});assert.equal(await h.row(),undefined);
  } finally {await h.db.close();}
});

test('review unconsumed expiry and competing same-version capabilities fail without overwriting the winner',async()=>{
  const h=await harness();
  try {
    await h.prepare();
    await h.db.query('update study_mcp_review_grants set expires_at=clock_timestamp()-interval \'1 millisecond\' where user_id=$1',[alice]);
    assert.equal((await h.grade()).reason,'review_grant_expired');assert.equal((await h.row())!.payload.reviewCount,4);
    await h.prepare();await h.prepare({operation:'review_operation_002'});
    const results=await Promise.all([h.grade(),h.grade({operation:'review_operation_002'})]);
    assert.equal(results.filter(r=>r.status==='review_saved').length,1);
    assert.equal(results.filter(r=>r.reason==='learning_version_conflict').length,1);
    assert.equal((await h.row())!.payload.reviewCount,5);
  } finally {await h.db.close();}
});

test('review patch rejects unknown fields, non-finite/bounded/fractional values, invalid dates and count/status tampering',async()=>{
  const h=await harness();
  try {
    await h.prepare();
    const patches:unknown[]=[null,[],{},...['updatedAt','front','selfClaim','userId','images'].map(key=>({...h.patch(),[key]:'injected'})),
      {...h.patch(),easiness:1.2},{...h.patch(),easiness:101},{...h.patch(),easiness:'NaN'},
      {...h.patch(),repetition:1.5},{...h.patch(),repetition:-1},{...h.patch(),interval:365001},
      {...h.patch(),interval:0},{...h.patch(),interval:1.5},{...h.patch(),nextReview:'2026-02-30'},
      {...h.patch(),nextReview:'2026-1-1'},{...h.patch(),reviewCount:6},{...h.patch(),status:'mastered'}];
    for(const patch of patches) assert.equal((await h.grade({},patch)).reason,'invalid_review',JSON.stringify(patch));
    assert.equal((await h.row())!.payload.reviewCount,4);assert.equal((await h.grant())!.receipt,null);
    assert.equal((await h.grade()).status,'review_saved');
  } finally {await h.db.close();}
});

test('review atomic receipt failure rolls back card and leaves original capability retryable',async()=>{
  const h=await harness();
  try {
    await h.prepare();const before=await h.row();
    await h.db.exec(`create function fail_review_receipt() returns trigger language plpgsql as $$
      begin raise exception 'test receipt unavailable'; end $$;
      create trigger fail_review_receipt before update on study_mcp_review_grants for each row
      when (new.receipt is not null) execute function fail_review_receipt();`);
    await assert.rejects(h.grade(),/test receipt unavailable/);
    assert.deepEqual(await h.row(),before);assert.equal((await h.grant())!.receipt,null);
    await h.db.exec('drop trigger fail_review_receipt on study_mcp_review_grants;');
    assert.equal((await h.grade()).status,'review_saved');
  } finally {await h.db.close();}
});

test('review account freeze denies issuance, consumption and replay; actual deletion cascades all grants',async()=>{
  const h=await harness();
  try {
    await h.prepare();await h.grade();
    await h.db.query('select begin_account_deletion($1)',[alice]);
    assert.equal((await h.prepare()).reason,'account_unavailable');assert.equal((await h.grade()).reason,'account_unavailable');
    await h.db.query('delete from auth.users where id=$1',[alice]);
    assert.equal((await h.db.query('select * from study_mcp_review_grants')).rows.length,0);
    assert.equal(await h.row(),undefined);assert.equal((await h.prepare()).reason,'account_unavailable');
    assert.equal((await h.grade()).reason,'account_unavailable');
    await h.db.query('insert into account_restrictions(user_id,banned,deleting) values($1,true,false)',[bob]);
    assert.equal((await h.prepare({user:bob,card:'bob-card'})).reason,'account_unavailable');
    await h.db.query('update account_restrictions set banned=false,deleting=true where user_id=$1',[bob]);
    assert.equal((await h.prepare({user:bob,card:'bob-card'})).reason,'account_unavailable');
  } finally {await h.db.close();}
});

test('review stale browser UPSERT cannot erase a committed grade; newer sync and unrelated records retain existing behavior',async()=>{
  const h=await harness();
  try {
    // Ungraded cards and other record types are unchanged by the additive trigger.
    await h.db.query('update study_records set payload=$1,updated_at=$2 where local_id=$3',[{...source,front:'Old website edit'},'2026-10-12','bob-card']);
    assert.equal((await h.row('bob-card',bob))!.payload.front,'Old website edit');
    await h.prepare();const saved=await h.grade(),after=await h.row();
    const upsert=async(stamp:string,payload:unknown)=>h.db.query(`insert into study_records(user_id,record_type,local_id,subject,payload,updated_at)
      values($1,'flashcard','card','math',$2,$3) on conflict(user_id,record_type,local_id)
      do update set payload=excluded.payload,updated_at=excluded.updated_at returning local_id`,[alice,payload,stamp]);
    assert.equal((await upsert(version,source)).rows.length,0);assert.deepEqual(await h.row(),after);
    assert.equal((await upsert(String(saved.updatedAt),source)).rows.length,0);assert.deepEqual(await h.row(),after);
    const newer=new Date(Date.parse(String(saved.updatedAt))+1000).toISOString();
    assert.equal((await upsert(newer,{...after!.payload,front:'New website edit',updatedAt:newer})).rows.length,1);
    assert.equal((await h.row())!.payload.front,'New website edit');
    await h.db.query('update study_records set payload=$1,updated_at=$2 where local_id=$3',[{problem:'Old mistake edit'},'2020-01-01','wrong']);
    assert.deepEqual((await h.row('wrong'))!.payload,{problem:'Old mistake edit'});
    await h.seed('history',alice,'history',{messages:[{text:'Existing history'}]});
    await h.db.query('update study_records set payload=$1,updated_at=$2 where local_id=$3',[{messages:[]},'2020-01-01','history']);
    assert.deepEqual((await h.row('history'))!.payload,{messages:[]});
  } finally {await h.db.close();}
});
