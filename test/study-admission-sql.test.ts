import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { admissionDatabase, admissionUser, admit } from "./study-admission-support.ts";
import { featurePlansForMode } from "../cloudflare/api/ai/studyAdmission.ts";

const db = await admissionDatabase();
test.after(() => db.close());
const ledgerCount = async () => Number((await db.query<{count:string}>("select count(*) from public.token_usage_ledger")).rows[0]!.count);

test("missing, banned, all-free, absent entitlement and locked accounts never reserve", async () => {
  const before = await ledgerCount();
  assert.equal((await admit(db, "00000000-0000-4000-8000-000000000001")).admission,"account_missing");
  const banned = await admissionUser(db);
  await db.query("insert into public.account_restrictions(user_id,banned,reason,updated_by) values($1,true,'test ban',$1)",[banned]);
  const denied = await admit(db,banned); assert.equal(denied.admission,"account_banned"); assert.equal(denied.ban_reason,"test ban");
  const free = await admissionUser(db,"free");
  assert.equal((await admit(db,free,undefined,true,featurePlansForMode("explain"))).admission,"feature_locked");
  const missing = await admissionUser(db); await db.query("delete from public.usage_entitlements where user_id=$1",[missing]);
  assert.equal((await admit(db,missing)).admission,"entitlement_missing");
  await db.exec(`update public.app_settings set setting_value='{"mode":"all_free"}' where setting_key='product_mode'`);
  assert.equal((await admit(db,missing)).admission,"billing_skipped");
  assert.equal((await admit(db,banned)).admission,"account_banned");
  await db.exec(`update public.app_settings set setting_value='{"mode":"subscriptions"}' where setting_key='product_mode'`);
  assert.equal(await ledgerCount(),before);
});

for (const start of [false,true]) test(`Plus admission preserves reservation and start=${start}`, async () => {
  const id = await admissionUser(db); const key = crypto.randomUUID();
  const row = await admit(db,id,key,start,featurePlansForMode("solve"));
  assert.equal(row.admission,"ok"); assert.equal(row.ok,true); assert.equal(row.provider_started,start);
  const ledger = (await db.query<{status:string}>("select status from public.token_usage_ledger where reservation_key=$1",[key])).rows[0]!;
  assert.equal(ledger.status,start ? "provider_started" : "reserved");
  const replay = await admit(db,id,key,start);
  assert.equal(replay.ok,true);
  assert.equal((await db.query<{quota_used:number}>("select quota_used from public.usage_entitlements where user_id=$1",[id])).rows[0]!.quota_used,2);
});

test("quota exhaustion rejects without a successful reservation", async () => {
  const id = await admissionUser(db);
  await db.query("update public.usage_entitlements set quota_used=quota_limit where user_id=$1",[id]);
  const row = await admit(db,id); assert.equal(row.admission,"reservation_rejected"); assert.equal(row.reason,"quota_exhausted");
});

test("start failure rolls back the reservation and quota debit atomically", async () => {
  const id = await admissionUser(db); const key = crypto.randomUUID();
  await db.exec(`create function public.test_admission_fail() returns trigger language plpgsql as $$ begin
    if new.status='provider_started' then raise exception 'test start failure'; end if; return new; end $$;
    create trigger test_admission_fail before update on public.token_usage_ledger for each row execute function public.test_admission_fail();`);
  try {
    await assert.rejects(admit(db,id,key,true), /test start failure/);
    assert.equal((await db.query("select * from public.token_usage_ledger where reservation_key=$1",[key])).rows.length,0);
    assert.equal((await db.query<{quota_used:number}>("select quota_used from public.usage_entitlements where user_id=$1",[id])).rows[0]!.quota_used,0);
  } finally { await db.exec("drop trigger test_admission_fail on public.token_usage_ledger; drop function public.test_admission_fail()"); }
});

test("migration repeats safely and only service_role can execute admission functions", async () => {
  await db.exec(await readFile(new URL("../supabase_study_admission.sql",import.meta.url),"utf8"));
  for (const role of ["anon","authenticated","service_role"]) for (const signature of [
    "public.study_access_decision(uuid,text[])", "public.admit_study_answer(uuid,text[],text,text,integer,text,text,boolean)",
  ]) {
    const row = (await db.query<{allowed:boolean}>("select has_function_privilege($1,$2,'EXECUTE') as allowed",[role,signature])).rows[0]!;
    assert.equal(row.allowed,role === "service_role");
  }
});
