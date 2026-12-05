import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { createTestD1 } from "./support-d1.ts";
import { STUDY_TABLES,copyStudyDomain,d1StudyEndpoint,pgStudyEndpoint,pruneStudyDomain,verifyStudyDomain } from "../scripts/d1/studyDomainMigration.ts";
import { requireStudyOnlineApproval } from "../scripts/d1/studyDomainOnline.ts";
import { assertStudyCutoverReady } from "../scripts/d1/studyDomainOnline.ts";

const first="00000000-0000-4000-8000-000000000001";
const second="00000000-0000-4000-8000-000000000002";
const user="00000000-0000-4000-8000-000000000003";
const time="2026-10-20T01:02:03.123456Z";
const big='{"n":900719925474099312345678901234567890,"decimal":0.1234567890123456789012345}';
const sourceFiles:Record<string,string>={
  study_records:"supabase_cloud_backup.sql",study_backup_sync_state:"supabase_cloud_backup.sql",
  notebook_study_settings:"supabase_notebook_study.sql",notebook_study_conversation_placement:"supabase_notebook_study.sql",
  study_conversations:"supabase_conversations.sql",study_conversation_receipts:"supabase_conversations.sql",
  study_conversation_search_metadata:"supabase_conversation_search_metadata.sql",
  notebook_materials:"supabase_notebook_materials.sql",notebook_material_assets:"supabase_notebook_materials.sql",
  notebook_material_retention:"supabase_notebook_materials.sql",notebook_material_account_sweeps:"supabase_notebook_materials.sql",
  notebook_material_recognition_jobs:"supabase_notebook_material_recognition.sql",
  notebook_material_recognition_pages:"supabase_notebook_material_recognition.sql",
  study_mcp_learning_writes:"supabase_mcp_learning_writes.sql",study_mcp_review_grants:"supabase_mcp_review_widgets.sql",
};
async function realPgTable(name:string):Promise<string>{
  const source=await readFile(new URL(`../${sourceFiles[name]}`,import.meta.url),"utf8");
  const start=source.search(new RegExp(`create table if not exists public\\.${name}\\s*\\(`,"i"));
  if(start<0)throw new Error(`missing_real_pg_definition:${name}`);
  const open=source.indexOf("(",start);let depth=0,quoted=false;
  for(let i=open;i<source.length;i++){
    const char=source[i];
    if(char==="'"&&source[i-1]!=="\\")quoted=!quoted;
    if(quoted)continue;
    if(char==="(")depth++;
    if(char===")"&&--depth===0&&source[i+1]===";")return source.slice(start,i+2);
    if(char!==")")depth+=0;
  }
  throw new Error(`unterminated_real_pg_definition:${name}`);
}

test("15-table copy, strict JSONB and microseconds, reverse pruning and idempotence",async()=>{
  const pg=new PGlite();const d1=createTestD1();
  try {
    await pg.exec(`CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY);
      INSERT INTO auth.users VALUES('${user}');
      CREATE FUNCTION public.notebook_material_recognition_valid_pages(p_pages integer[]) RETURNS boolean
        LANGUAGE sql IMMUTABLE AS $$ SELECT cardinality(p_pages) BETWEEN 1 AND 300 $$;`);
    for(const n of [2,3,4,5,6,7]) {
      const name=String(n).padStart(4,"0");
      const file=(["0002_study_records","0003_notebook_study_settings","0004_study_conversations","0005_study_mcp",
        "0006_notebook_materials","0007_notebook_material_recognition"] as const)[n-2]!;
      assert.ok(file.startsWith(name));
      d1.sqlite.exec(await readFile(new URL(`../d1/${file}.sql`,import.meta.url),"utf8"));
    }
    for(const [name] of STUDY_TABLES) await pg.exec(await realPgTable(name));
    await pg.exec(await readFile(new URL("../supabase_notebooks.sql",import.meta.url),"utf8"));
    await pg.exec(`CREATE UNIQUE INDEX study_records_user_local ON study_records(user_id,record_type,local_id)`);
    await pg.query(`INSERT INTO study_records(id,user_id,record_type,local_id,subject,payload,deleted_at,updated_at,created_at)
      VALUES($1,$2,'flashcard','多字节-😀','math',$3::jsonb,NULL,$4,$4)`,[first,user,big,time]);
    const fromPg=pgStudyEndpoint(pg),fromD1=d1StudyEndpoint(d1);
    const material="00000000-0000-4000-8000-000000000004";
    const job="00000000-0000-4000-8000-000000000005";
    const page="00000000-0000-4000-8000-000000000006";
    const assetKey=`${user}/materials/${material}/pages/${"a".repeat(64)}`;
    const seed:Record<string,Record<string,unknown>>={
      study_backup_sync_state:{user_id:user,last_sync_at:time,created_at:time,updated_at:time},
      notebook_study_settings:{user_id:user,notebook_id:"book",brief:"中文",updated_at:time},
      study_conversations:{user_id:user,conversation_id:"对话",revision:1,content_hash:"a".repeat(64),object_key:"object",image_mode:"text",updated_at:time},
      study_conversation_receipts:{user_id:user,conversation_id:"对话",operation_id:"b".repeat(64),content_hash:"a".repeat(64),revision:1},
      notebook_study_conversation_placement:{user_id:user,conversation_id:"对话",notebook_id:"book",study_mode:"review",revision:1},
      study_conversation_search_metadata:{user_id:user,conversation_id:"对话",revision:1,metadata:'{"schemaVersion":1,"entries":[]}'},
      notebook_materials:{id:material,user_id:user,notebook_id:"book",section_id:null,kind:"image",title:"图片",byte_size:10,
        page_count:1,sha256:"a".repeat(64),content_type:"image/png",status:"ready",original_key:"original",pages_key:assetKey,
        outline:"[]",text_tokens:0,created_at:time,updated_at:time,deleted_at:null},
      notebook_material_assets:{user_id:user,material_id:material,part:"pages",object_key:assetKey,sha256:"a".repeat(64),byte_size:10,
        status:"ready",created_at:time,updated_at:time},
      notebook_material_retention:{user_id:user,access_lost_at:null,updated_at:time},
      notebook_material_account_sweeps:{user_id:user,not_before:time},
      notebook_material_recognition_jobs:{id:job,user_id:user,material_id:material,selected_pages:"[1]",expected_pages_sha256:"a".repeat(64),
        approval_hash:"b".repeat(64),user_approved_at:time,expires_at:"2026-10-20T01:10:03.123456Z",estimated_credits:0,
        per_page_credits:0,pricing:'{"provider":"deepseek","model":"deepseek-chat","rates":{}}',billing_policy:'{"ok":true,"billingSkipped":true}',
        max_tokens:100,created_at:time,updated_at:time},
      notebook_material_recognition_pages:{id:page,user_id:user,job_id:job,material_id:material,page_number:1,status:"succeeded",
        source_key:null,source_sha256:null,source_byte_size:null,attempt_count:1,call_generation:0,reservation_key:`scan:${page}:0`,
        token_reservation:'{"billingSkipped":true}',provider_started_at:time,provider_usage:null,provider_completed_at:time,
        approved_at:time,recognized_text:null,title:"题目",finish_reason:null,provider_request_id:null,failure_kind:null,billing_skipped:1,
        billing_status:"not_required",reserved_credits:0,charged_credits:0,last_heartbeat_at:time,last_dispatched_at:time,
        dispatch_attempt_count:1,created_at:time,updated_at:time},
      study_mcp_learning_writes:{user_id:user,operation_id:"operation",input_hash:"a".repeat(64),receipt:'{"score":90071992547409931234567890}'},
      study_mcp_review_grants:{user_id:user,operation_id:"1234567890abcdef",client_id:"client",card_id:"card",expected_updated_at:time,
        tz:"UTC",choice:"know",token_hash:"c".repeat(64),created_at:time,expires_at:time,receipt:'{"consumed":true,"n":90071992547409931234567890}'},
    };
    await fromPg.put(STUDY_TABLES[0]!,await fromPg.columns(STUDY_TABLES[0]!),{
      id:"00000000-0000-4000-8000-000000000007",user_id:user,record_type:"notebook",local_id:"book",subject:null,
      payload:'{"id":"book"}',deleted_at:null,updated_at:time,created_at:time});
    for(const table of STUDY_TABLES){const row=seed[table[0]];if(row)await fromPg.put(table,await fromPg.columns(table),row);}
    await copyStudyDomain(fromPg,fromD1,"forward");
    await copyStudyDomain(fromPg,fromD1,"forward");
    const copied=d1.sqlite.prepare("SELECT payload,payload_bytes,updated_at,revision FROM study_records WHERE id=?").get(first) as Record<string,unknown>;
    const pgPayload=(await pg.query<{payload:string}>(`SELECT payload::text AS payload FROM study_records WHERE id=$1`,[first])).rows[0]!.payload;
    assert.equal(copied.payload,pgPayload);
    assert.equal(copied.payload_bytes,Buffer.byteLength(pgPayload));
    assert.equal(copied.updated_at,time);
    assert.equal(copied.revision,1);
    assert.ok((await verifyStudyDomain(fromPg,fromD1)).every(row=>row.different===0));
    assert.ok(STUDY_TABLES.every(table=>(d1.sqlite.prepare(`SELECT count(*) AS n FROM "${table[0]}"`).get() as {n:number}).n>0));
    await pg.query(`INSERT INTO study_records(id,user_id,record_type,local_id,payload,updated_at,created_at)
      VALUES($1,$2,'mistake','recreated','{}'::jsonb,$3,$3)`,[second,user,time]);
    d1.sqlite.prepare(`INSERT INTO study_records(id,user_id,record_type,local_id,payload,payload_bytes,updated_at,created_at)
      VALUES(?,?,?,?,?,?,?,?)`).run("00000000-0000-4000-8000-000000000008",user,"mistake","recreated","{}",2,time,time);
    d1.sqlite.prepare("UPDATE study_records SET payload=?,payload_bytes=?,revision=revision+1 WHERE id=?")
      .run('{"n":900719925474099312345678901234567891}',Buffer.byteLength('{"n":900719925474099312345678901234567891}'),first);
    assert.ok((await verifyStudyDomain(fromPg,fromD1)).find(row=>row.table==='study_records')!.different>0,
      "one-unit change above JS safe integer remains visible to verification");
    await pruneStudyDomain(fromD1,fromPg);
    await copyStudyDomain(fromD1,fromPg,"reverse");
    assert.equal((await pg.query<{n:number}>("SELECT count(*)::int AS n FROM study_records")).rows[0]?.n,3);
    assert.equal((await pg.query<{id:string}>(`SELECT id::text AS id FROM study_records WHERE local_id='recreated'`)).rows[0]?.id,
      "00000000-0000-4000-8000-000000000008");
    assert.equal((await pg.query<{payload:string}>("SELECT payload::text AS payload FROM study_records WHERE id=$1",[first])).rows[0]?.payload,
      '{"n": 900719925474099312345678901234567891}');
    assert.ok((await verifyStudyDomain(fromPg,fromD1)).every(row=>row.different===0));
  } finally {await pg.close();d1.sqlite.close();}
});

test("migration CLI is offline by default",()=>{
  for(const op of ["copy","verify","reverse"] as const) {
    assert.throws(()=>requireStudyOnlineApproval([],op),/offline_by_default/);
    assert.throws(()=>requireStudyOnlineApproval(["--confirm-online",`--confirm-${op}`],op),/queues-drained/);
    assert.throws(()=>requireStudyOnlineApproval(["--confirm-online",`--confirm-${op}`,"--queues-drained"],op),/offline_by_default/);
    assert.doesNotThrow(()=>requireStudyOnlineApproval(["--confirm-online",`--confirm-${op}`,"--queues-drained",
      "--confirm-learning-writes-frozen"],op));
  }
});

test("preflight rejects unknown work, unregistered old scan charges and invalid freeze/source",async()=>{
  const pg=new PGlite(),d1=createTestD1();
  try{
    await pg.exec(`CREATE TABLE study_domain_write_gate(id integer PRIMARY KEY,state text);
      INSERT INTO study_domain_write_gate VALUES(1,'frozen');
      CREATE TABLE notebook_material_recognition_pages(status text,approved_at timestamptz,billing_status text);
      CREATE TABLE notebook_material_assets(status text);
      CREATE TABLE notebook_materials(status text);
      CREATE TABLE token_usage_ledger(reservation_key text PRIMARY KEY,user_id text,status text);
      CREATE TABLE notebook_scan_billing_receipts(reservation_key text PRIMARY KEY,user_id text,reserve_result jsonb);`);
    d1.sqlite.exec(`CREATE TABLE study_domain_runtime(id integer PRIMARY KEY,active_source text);
      INSERT INTO study_domain_runtime VALUES(1,'supabase');
      CREATE TABLE notebook_material_recognition_pages(status text,approved_at text,billing_status text);
      CREATE TABLE notebook_material_assets(status text); CREATE TABLE notebook_materials(status text);`);
    await assertStudyCutoverReady(pg,d1,"copy");
    await pg.exec(`INSERT INTO token_usage_ledger VALUES('scan:old:0','u','provider_started')`);
    await assert.rejects(assertStudyCutoverReady(pg,d1,"copy"),/preflight_not_drained:supabase_scan_ledger/);
    await pg.exec(`UPDATE token_usage_ledger SET status='settled'`);
    await pg.exec(`INSERT INTO notebook_scan_billing_receipts VALUES('scan:registered:0','u',NULL)`);
    await assert.rejects(assertStudyCutoverReady(pg,d1,"copy"),/preflight_not_drained:supabase_unreserved_receipts/);
    await pg.exec(`UPDATE notebook_scan_billing_receipts SET reserve_result='{"ok":false,"reason":"quota_exhausted"}'::jsonb`);
    await assertStudyCutoverReady(pg,d1,"copy");
    await pg.exec(`DELETE FROM notebook_scan_billing_receipts`);
    await pg.exec(`INSERT INTO notebook_material_recognition_pages VALUES('unknown',NULL,'none')`);
    await assert.rejects(assertStudyCutoverReady(pg,d1,"copy"),/preflight_not_drained:supabase_recognition/);
    await pg.exec(`DELETE FROM notebook_material_recognition_pages`);
    d1.sqlite.exec(`INSERT INTO notebook_material_recognition_pages VALUES('provider_completed','${time}','settled')`);
    await assert.rejects(assertStudyCutoverReady(pg,d1,"copy"),/preflight_not_drained:d1_recognition/);
    d1.sqlite.exec(`DELETE FROM notebook_material_recognition_pages;UPDATE study_domain_runtime SET active_source='d1'`);
    await assert.rejects(assertStudyCutoverReady(pg,d1,"copy"),/active_source_mismatch/);
    await assertStudyCutoverReady(pg,d1,"reverse");
    await pg.exec(`UPDATE study_domain_write_gate SET state='open'`);
    await assert.rejects(assertStudyCutoverReady(pg,d1,"reverse"),/supabase_gate_not_frozen/);
  }finally{await pg.close();d1.sqlite.close();}
});
