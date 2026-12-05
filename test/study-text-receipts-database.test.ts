import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { admissionDatabase, admissionUser } from './study-admission-support.ts';

const migration = await readFile(new URL('../supabase_study_text_receipts.sql', import.meta.url), 'utf8');
const key = 'a'.repeat(64);
type Row = { execution_token: string; status: string; dispatch_started_at: Date | null };
async function fixture() {
  const db = await admissionDatabase();
  await db.exec(migration);
  const user = await admissionUser(db);
  const token = crypto.randomUUID();
  const claim = async (owner: string = token, id = user) => (await db.query<Row>(
    'select * from public.study_text_receipt_claim($1,$2,$3)', [id,key,owner])).rows[0]!;
  const call = async (name: string, owner: string = token, ...args: string[]) => {
    const values = [user,key,owner,...args];
    return (await db.query<{ result: boolean }>(`select public.study_text_receipt_${name}(${values.map((_,i) => `$${i+1}`).join(',')}) as result`, values)).rows[0]!.result;
  };
  const stale = () => db.query("update public.study_text_receipts set heartbeat_at=now()-interval '2 minutes' where user_id=$1",[user]);
  return { db,user,token,claim,call,stale };
}

test('text receipts serialize competing claims and authorize dispatch only once', async () => {
  const f = await fixture();
  try {
    const tokens = Array.from({ length: 12 }, () => crypto.randomUUID());
    const rows = await Promise.all(tokens.map(token => f.claim(token)));
    assert.equal(new Set(rows.map(r => r.execution_token)).size,1);
    const results = await Promise.all(tokens.map(token => f.call('begin',token)));
    assert.equal(results.filter(Boolean).length,1);
    assert.equal(await f.call('begin',rows[0]!.execution_token),false);
  } finally { await f.db.close(); }
});
test('stale pristine execution can be claimed but old callbacks lose ownership', async () => {
  const f = await fixture();
  try {
    await f.claim(); await f.stale();
    const next = crypto.randomUUID();
    assert.equal((await f.claim(next)).execution_token,next);
    assert.equal(await f.call('begin'),false);
    assert.equal(await f.call('heartbeat'),false);
    assert.equal(await f.call('finish',f.token,'failed','unknown'),false);
    assert.equal(await f.call('begin',next),true);
  } finally { await f.db.close(); }
});
test('dispatch intent blocks stale takeover before reservation or provider response', async () => {
  const f = await fixture();
  try {
    await f.claim(); assert.equal(await f.call('begin'),true); await f.stale();
    assert.equal((await f.claim(crypto.randomUUID())).execution_token,f.token);
    assert.equal(await f.call('begin'),false);
    assert.equal(await f.call('finish',f.token,'needs_reconcile','unknown'),true);
    assert.equal((await f.claim(crypto.randomUUID())).status,'needs_reconcile');
    assert.equal(await f.call('finish',f.token,'completed','settled'),true);
    assert.equal((await f.claim(crypto.randomUUID())).status,'completed');
    assert.equal(await f.call('finish',f.token,'failed','released'),false);
  } finally { await f.db.close(); }
});
test('failed pristine attempts retry; failures after dispatch require a new key even if released', async () => {
  const f = await fixture();
  try {
    await f.claim();
    assert.equal(await f.call('finish',f.token,'failed','unknown'),true);
    const next = crypto.randomUUID();
    assert.equal((await f.claim(next)).execution_token,next);
    assert.equal(await f.call('begin',next),true);
    assert.equal(await f.call('finish',next,'failed','released'),true);
    assert.equal((await f.claim(crypto.randomUUID())).status,'failed');
    assert.equal(await f.call('begin',next),false);
  } finally { await f.db.close(); }
});
test('expiry enforces 24-hour scope and a new incarnation rejects delayed callbacks', async () => {
  const f = await fixture();
  try {
    await f.claim(); await f.call('begin');
    await f.db.query("update public.study_text_receipts set expires_at=now()-interval '1 second' where user_id=$1",[f.user]);
    assert.equal(await f.call('heartbeat'),false);
    assert.equal(await f.call('finish',f.token,'completed','settled'),false);
    const next = crypto.randomUUID();
    assert.equal((await f.claim(next)).execution_token,next);
    assert.equal(await f.call('begin'),false);
    assert.equal(await f.call('begin',next),true);
  } finally { await f.db.close(); }
});
test('same digest is isolated across accounts and invalid keys/outcomes are rejected', async () => {
  const f = await fixture();
  try {
    await f.claim();
    const other = await admissionUser(f.db), token = crypto.randomUUID();
    assert.equal((await f.claim(token,other)).execution_token,token);
    await assert.rejects(f.db.query('select * from public.study_text_receipt_claim($1,$2,$3)',[f.user,'raw conversation id',token]));
    await assert.rejects(f.call('finish',f.token,'completed','unknown'),/invalid_receipt_outcome/);
    assert.equal(await f.call('finish',f.token,'completed','settled'),false);
  } finally { await f.db.close(); }
});
test('browser roles cannot read or mutate tables or invoke any receipt RPC', async () => {
  const f = await fixture();
  try {
    for (const role of ['anon','authenticated']) {
      await f.db.exec(`set role ${role}`);
      for (const table of ['study_text_receipts','async_job_dead_letters']) {
        await assert.rejects(f.db.query(`select * from public.${table}`),/permission denied/);
        await assert.rejects(f.db.query(`delete from public.${table}`),/permission denied/);
      }
      await assert.rejects(f.claim(),/permission denied/);
      await assert.rejects(f.call('begin'),/permission denied/);
      await assert.rejects(f.call('heartbeat'),/permission denied/);
      await assert.rejects(f.call('finish',f.token,'failed','unknown'),/permission denied/);
      await assert.rejects(f.db.query('select public.expire_study_text_receipts()'),/permission denied/);
      await f.db.exec('reset role');
    }
    await f.db.exec('set role service_role');
    await f.claim(); assert.equal(await f.call('begin'),true);
  } finally { await f.db.close(); }
});
test('migration is repeatable; expiry removes receipts and old dead letters only', async () => {
  const f = await fixture();
  try {
    await f.claim(); await f.db.exec(migration);
    await f.db.query(`insert into public.async_job_dead_letters(user_id,family,job_id,action,received_at)
      values($1,'study_reply',gen_random_uuid(),'manual_review',now()-interval '91 days'),
      ($1,'card_generation',gen_random_uuid(),'terminal',now())`,[f.user]);
    await f.db.query("update public.study_text_receipts set expires_at=now()-interval '1 second'");
    await f.db.query('select public.expire_study_text_receipts()');
    assert.equal((await f.db.query('select * from public.study_text_receipts')).rows.length,0);
    assert.equal((await f.db.query('select * from public.async_job_dead_letters')).rows.length,1);
    await assert.rejects(f.db.query(`insert into public.async_job_dead_letters(family,job_id,action,note)
      values('study_reply',gen_random_uuid(),'manual_review','user answer body')`));
  } finally { await f.db.close(); }
});
test('banning prevents claims and dispatch; due purge erases both new tables', async () => {
  const f = await fixture();
  try {
    await f.claim();
    await f.db.query(`insert into public.async_job_dead_letters(user_id,family,job_id,action)
      values($1,'study_reply',gen_random_uuid(),'terminal')`,[f.user]);
    await f.db.query(`insert into public.account_restrictions(user_id,banned,reason,updated_by,banned_at,delete_after)
      values($1,true,'test restriction',$1,now()-interval '91 days',now()-interval '1 day')`,[f.user]);
    await assert.rejects(f.claim(),/account_banned/);
    assert.equal(await f.call('begin'),false);
    await f.db.query('select public.purge_banned_learning_data($1)',[f.user]);
    assert.equal((await f.db.query('select * from public.study_text_receipts')).rows.length,0);
    assert.equal((await f.db.query('select * from public.async_job_dead_letters')).rows.length,0);
  } finally { await f.db.close(); }
});
test('account deletion cascades to receipts and associated dead letters', async () => {
  const f = await fixture();
  try {
    await f.claim();
    await f.db.query(`insert into public.async_job_dead_letters(user_id,family,job_id,action)
      values($1,'study_reply',gen_random_uuid(),'terminal')`,[f.user]);
    await f.db.query('delete from auth.users where id=$1',[f.user]);
    assert.equal((await f.db.query('select * from public.study_text_receipts')).rows.length,0);
    assert.equal((await f.db.query('select * from public.async_job_dead_letters')).rows.length,0);
  } finally { await f.db.close(); }
});
