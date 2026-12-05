import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { admissionDatabase,admissionUser } from "./study-admission-support.ts";
import { createTestD1 } from "./support-d1.ts";
import { assertStudyCutoverReady } from "../scripts/d1/studyDomainOnline.ts";

test("real Postgres scan bridge replays one immutable reservation and settles one ledger charge",async()=>{
  const db=await admissionDatabase();
  try{
    const user=await admissionUser(db,"max");
    await db.exec("ALTER TABLE public.account_restrictions ADD COLUMN IF NOT EXISTS deleting boolean NOT NULL DEFAULT false");
    await db.exec(await readFile(new URL("../supabase_notebook_material_recognition_billing_bridge.sql",import.meta.url),"utf8"));
    const page="00000000-0000-4000-8000-000000000099",key=`scan:${page}:0`,hash="a".repeat(64);
    const reserve=async(priceHash=hash)=>db.query<{r:any}>(`SELECT public.scan_billing_reserve($1,$2,0,10,'deepseek','deepseek-chat',$3) AS r`,[user,page,priceHash]);
    const initial=await reserve();
    assert.equal(initial.rows[0]?.r.ok,true,JSON.stringify(initial.rows[0]?.r));
    assert.equal((await reserve()).rows[0]?.r.reservation_key,key);
    assert.equal((await reserve("b".repeat(64))).rows[0]?.r.reason,"receipt_conflict");
    assert.equal((await reserve("")).rows[0]?.r.reason,"invalid");
    assert.equal((await db.query<{n:number}>(`SELECT count(*)::int AS n FROM token_usage_ledger WHERE reservation_key=$1`,[key])).rows[0]?.n,1);
    const usedAfterReserve=(await db.query<{quota_used:number}>(`SELECT quota_used FROM usage_entitlements WHERE user_id=$1`,[user])).rows[0]!.quota_used;
    assert.equal(usedAfterReserve,10);
    await db.exec(`SET SESSION AUTHORIZATION service_role`);
    const mark=await db.query<{r:any}>(`SELECT public.scan_billing_mark_started($1,$2) AS r`,[user,key]);
    assert.equal(mark.rows[0]?.r.status,"provider_started");
    const record=await db.query<{r:any}>(`SELECT public.scan_billing_record($1,$2,100,20,0,0,8,true,false) AS r`,[user,key]);
    assert.equal(record.rows[0]?.r.status,"provider_completed");
    const settle=await db.query<{r:any}>(`SELECT public.scan_billing_settle($1,$2,100,20,0,0,8,true,false) AS r`,[user,key]);
    assert.equal(settle.rows[0]?.r.status,"settled",JSON.stringify(settle.rows[0]?.r));
    await db.query(`SELECT public.scan_billing_settle($1,$2,100,20,0,0,8,true,false)`,[user,key]);
    assert.equal((await db.query<{quota_used:number}>(`SELECT quota_used FROM usage_entitlements WHERE user_id=$1`,[user])).rows[0]?.quota_used,8);
    assert.equal((await db.query<{status:string}>(`SELECT status FROM token_usage_ledger WHERE reservation_key=$1`,[key])).rows[0]?.status,"settled");
    await assert.rejects(db.query(`UPDATE notebook_scan_billing_receipts SET price_hash=$1 WHERE reservation_key=$2`,[hash,key]),/permission denied/);
    await db.exec(`RESET SESSION AUTHORIZATION;SET SESSION AUTHORIZATION authenticated`);
    await assert.rejects(db.query(`SELECT public.scan_billing_read($1,$2)`,[user,key]),/permission denied/);
    await db.exec(`SET SESSION AUTHORIZATION postgres`);
    await db.query(`UPDATE usage_entitlements SET quota_limit=8,quota_used=8,topup_balance=0 WHERE user_id=$1`,[user]);
    const rejectedPage="00000000-0000-4000-8000-000000000098";
    const rejected=(await db.query<{r:any}>(`SELECT public.scan_billing_reserve($1,$2,0,10,'deepseek','deepseek-chat',$3) AS r`,
      [user,rejectedPage,hash])).rows[0]!.r;
    assert.equal(rejected.ok,false);
    assert.equal((await db.query(`SELECT 1 FROM token_usage_ledger WHERE reservation_key=$1`,[`scan:${rejectedPage}:0`])).rows.length,0);
    await db.query("UPDATE account_restrictions SET banned=true,deleting=true WHERE user_id=$1",[user]);
    // The fixture may have no restriction row yet; create the same deletion marker
    // begin_account_deletion would write before the D1 cleanup begins.
    await db.query(`INSERT INTO account_restrictions(user_id,banned,deleting,reason,updated_by)
      VALUES($1,true,true,'account_deletion_requested',$1)
      ON CONFLICT(user_id) DO UPDATE SET banned=true,deleting=true`,[user]);
    const blockedPage="00000000-0000-4000-8000-000000000097";
    const blocked=(await db.query<{r:any}>(`SELECT public.scan_billing_reserve($1,$2,0,10,'deepseek','deepseek-chat',$3) AS r`,
      [user,blockedPage,hash])).rows[0]!.r;
    assert.equal(blocked.reason,"locked");
    assert.equal((await db.query(`SELECT 1 FROM notebook_scan_billing_receipts WHERE page_id=$1`,[blockedPage])).rows.length,0);
    await db.exec(`CREATE TABLE study_domain_write_gate(id integer PRIMARY KEY,state text);
      INSERT INTO study_domain_write_gate VALUES(1,'frozen');
      CREATE TABLE notebook_material_recognition_pages(status text,approved_at timestamptz,billing_status text);
      CREATE TABLE notebook_material_assets(status text);CREATE TABLE notebook_materials(status text);`);
    const d1=createTestD1();
    try{
      d1.sqlite.exec(`CREATE TABLE study_domain_runtime(id integer PRIMARY KEY,active_source text);
        INSERT INTO study_domain_runtime VALUES(1,'supabase');
        CREATE TABLE notebook_material_recognition_pages(status text,approved_at text,billing_status text);
        CREATE TABLE notebook_material_assets(status text);CREATE TABLE notebook_materials(status text);`);
      await assertStudyCutoverReady(db,d1,"copy");
    }finally{d1.sqlite.close();}
  }finally{await db.close();}
});
