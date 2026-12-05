import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createTestD1 } from "./support-d1.ts";
import { assertNoPendingRecognition,clearRevokedBanFence,deleteD1StudyAccount,fenceStudyAccount,reconcileDeletionScanReceipts } from "../cloudflare/api/studyDomain/lifecycle.ts";
import { indexConversation,indexRoomMessage } from "../cloudflare/api/history/index.ts";
import { accountRestriction,purgeBannedMemoriesD1 } from "../cloudflare/api/account-lifecycle.ts";
import { deleteOwnedAccount } from "../cloudflare/api/account-lifecycle.ts";
import { createAccountStatusHandler } from "../cloudflare/api/handlers/account-status.ts";
import { ACCOUNT_DELETE_CONFIRMATION } from "../shared/accountDeletion.ts";
import { accountServerCopy } from "../shared/copy/serverAccount.ts";
import { HttpError } from "../cloudflare/api/backup/records.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { D1PreparedStatementLike } from "../cloudflare/api/types.ts";

const user="00000000-0000-4000-8000-000000000001";
const id="00000000-0000-4000-8000-000000000002";
const before="2026-10-19T00:00:00.000000Z";
const after="2026-10-20T00:00:00.000000Z";

test("deleting fence is permanent across delayed ban and unban; old ban cannot delete restored rows",async()=>{
  const d1=createTestD1();
  try{
    for(const file of ["0002_study_records","0003_notebook_study_settings","0004_study_conversations",
      "0005_study_mcp","0006_notebook_materials","0007_notebook_material_recognition","0008_study_domain_lifecycle"])
      d1.sqlite.exec(await readFile(new URL(`../d1/${file}.sql`,import.meta.url),"utf8"));
    await fenceStudyAccount(d1,user,"deleting");
    await fenceStudyAccount(d1,user,"banned",before);
    await clearRevokedBanFence(d1,user,after);
    assert.equal((d1.sqlite.prepare("SELECT reason FROM study_domain_account_fences WHERE user_id=?").get(user) as {reason:string}).reason,"deleting");
    await assert.rejects(deleteD1StudyAccount(d1,user,{fence:"banned",bannedAt:before}),/cas_miss/);
    await fenceStudyAccount(d1,id,"banned",before);
    await clearRevokedBanFence(d1,id,after);
    assert.equal(d1.sqlite.prepare("SELECT 1 FROM study_domain_account_fences WHERE user_id=?").get(id),undefined);
    d1.sqlite.prepare("INSERT INTO study_backup_sync_state(user_id,created_at,updated_at) VALUES(?,?,?)").run(id,after,after);
    await assert.rejects(deleteD1StudyAccount(d1,id,{fence:"banned",bannedAt:before}),/cas_miss/);
    assert.ok(d1.sqlite.prepare("SELECT 1 FROM study_backup_sync_state WHERE user_id=?").get(id));
    await fenceStudyAccount(d1,id,"banned",after);
    await deleteD1StudyAccount(d1,id,{fence:"banned",bannedAt:after});
    assert.equal(d1.sqlite.prepare("SELECT 1 FROM study_backup_sync_state WHERE user_id=?").get(id),undefined);
  }finally{d1.sqlite.close();}
});

test("failed banned-account deletion survives expiry status lookup and retries through the deleting fence", async () => {
  const d1 = createTestD1();
  try {
    for (const file of ["0001_learning_memories", "0002_study_records", "0003_notebook_study_settings",
      "0004_study_conversations", "0005_study_mcp", "0006_notebook_materials", "0007_notebook_material_recognition",
      "0008_study_domain_lifecycle", "0010_conversation_text_index", "0011_conversation_text_index_folded",
      "0012_history_account_fence", "0013_learning_memory_account_fence"])
      d1.sqlite.exec(await readFile(new URL(`../d1/${file}.sql`, import.meta.url), "utf8"));

    const restriction = {
      banned: true,
      reason: "policy",
      banned_at: before,
      delete_after: "2099-01-01T00:00:00.000Z",
      purged_at: null as string | null,
      deleting: false,
      updated_at: before,
    };
    const calls: string[] = [];
    let authAttempts = 0;
    const project = (row: Record<string, unknown> | null, columns: string) => row && Object.fromEntries(
      columns.split(",").map(column => [column, row[column]]).filter(([, value]) => value !== undefined),
    );
    const client = {
      from(table: string) {
        let columns = "*";
        let userId = "";
        const query: any = {
          select: (selected: string) => { columns = selected; return query; },
          eq: (column: string, value: string) => { if (column === "user_id") userId = value; return query; },
          range: async () => ({ data: [], error: null }),
          order: () => query,
          gt: () => query,
          limit: async () => ({ data: [], error: null }),
          maybeSingle: async () => ({ data: table === "account_restrictions" ? project(restriction, columns) : null, error: null }),
        };
        return query;
      },
      rpc: async (name: string) => {
        calls.push(name);
        if (name === "begin_account_deletion") restriction.deleting = true;
        return { data: true, error: null };
      },
      storage: { from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => ({ data: [], error: null }) }) },
      auth: { admin: { deleteUser: async () => ({ error: ++authAttempts === 1 ? new Error("auth unavailable") : null }) } },
    } as unknown as SupabaseClient;
    const handler = createAccountStatusHandler({ getClient: () => client, requireIdentity: async () => ({ id: user } as any) });
    const env: any = { STUDY_DB: d1, STUDY_RECORDS_STORE: "d1" };
    const send = (body: object) => handler(new Request("https://example.invalid/api/account-status", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }), env);

    const failedDelete = await send({ action: "delete", confirmation: ACCOUNT_DELETE_CONFIRMATION });
    assert.equal(failedDelete.status, 503);
    assert.deepEqual(await failedDelete.json(), { error: accountServerCopy.deleteIncomplete, reason: "deletion_incomplete" });
    assert.equal(restriction.deleting, true);
    assert.equal((d1.sqlite.prepare("SELECT reason FROM study_domain_account_fences WHERE user_id=?").get(user) as { reason: string }).reason, "deleting");

    restriction.delete_after = before;
    const statusResponse = await send({ action: "status" });
    assert.equal(statusResponse.status, 200);
    const status = await statusResponse.json() as Record<string, unknown>;
    assert.equal(status.banned, true);
    assert.equal(status.deleting, true);
    assert.equal(status.reason, "policy");
    assert.equal(calls.includes("purge_banned_learning_data"), false);

    const retry = await send({ action: "delete", confirmation: ACCOUNT_DELETE_CONFIRMATION });
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { deleted: true });
    assert.equal(authAttempts, 2);
    assert.equal((d1.sqlite.prepare("SELECT reason FROM study_domain_account_fences WHERE user_id=?").get(user) as { reason: string }).reason, "deleting");
  } finally { d1.sqlite.close(); }
});

test("pending recognition is a stable HTTP 503 and keeps the recognition receipt and material", async () => {
  const d1 = createTestD1();
  try {
    for (const file of ["0002_study_records", "0003_notebook_study_settings", "0004_study_conversations",
      "0005_study_mcp", "0006_notebook_materials", "0007_notebook_material_recognition", "0008_study_domain_lifecycle"])
      d1.sqlite.exec(await readFile(new URL(`../d1/${file}.sql`, import.meta.url), "utf8"));
    const scanPage = "00000000-0000-4000-8000-000000000004", scanJob = "00000000-0000-4000-8000-000000000003";
    d1.sqlite.prepare(`INSERT INTO notebook_materials(id,user_id,notebook_id,kind,title,byte_size,page_count,sha256,content_type,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, user, "book", "image", "title", 10, 1, "a".repeat(64), "image/png", "ready", before, before);
    d1.sqlite.prepare(`INSERT INTO notebook_material_recognition_jobs(id,user_id,material_id,selected_pages,expected_pages_sha256,approval_hash,
      expires_at,estimated_credits,per_page_credits,pricing,billing_policy,max_tokens,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(scanJob, user, id, "[1]", "a".repeat(64), "b".repeat(64), after, 1, 1,
        '{"provider":"deepseek"}', '{"ok":true}', 100, before, before);
    const reservation = `scan:${scanPage}:0`;
    d1.sqlite.prepare(`INSERT INTO notebook_material_recognition_pages(id,user_id,job_id,material_id,page_number,status,
      reservation_key,provider_started_at,billing_status,created_at,updated_at)
      VALUES(?,?,?,?,?,'unknown',?,?,'provider_started',?,?)`)
      .run(scanPage, user, scanJob, id, 1, reservation, before, before, before);
    const restriction = { banned: true, reason: "policy", banned_at: before, delete_after: before, purged_at: null, deleting: false, updated_at: before };
    const project = (columns: string) => Object.fromEntries(columns.split(",").map(column => [column, restriction[column as keyof typeof restriction]]));
    let storageCalls = 0;
    const client = {
      from: () => { let columns = ""; const query: any = { select: (selected: string) => { columns = selected; return query; }, eq: () => query,
        maybeSingle: async () => ({ data: project(columns), error: null }) }; return query; },
      rpc: async () => ({ data: true, error: null }),
      storage: { from: () => ({ list: async () => { storageCalls++; return { data: [], error: null }; }, remove: async () => { storageCalls++; return { data: [], error: null }; } }) },
    } as unknown as SupabaseClient;
    const handler = createAccountStatusHandler({ getClient: () => client, requireIdentity: async () => ({ id: user } as any) });
    const response = await handler(new Request("https://example.invalid/api/account-status", { method: "POST", body: JSON.stringify({ action: "status" }) }),
      { STUDY_DB: d1, STUDY_RECORDS_STORE: "d1" } as any);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: accountServerCopy.deleteIncomplete, reason: "recognition_billing_pending" });
    assert.equal(storageCalls, 0);
    assert.ok(d1.sqlite.prepare("SELECT 1 FROM notebook_material_recognition_pages WHERE id=?").get(scanPage));
    assert.ok(d1.sqlite.prepare("SELECT 1 FROM notebook_materials WHERE id=?").get(id));
  } finally { d1.sqlite.close(); }
});

test("current ban re-read returns all selected restriction fields after a concurrent ban change", async () => {
  const d1 = createTestD1();
  try {
    for (const file of ["0001_learning_memories", "0002_study_records", "0003_notebook_study_settings",
      "0004_study_conversations", "0005_study_mcp", "0006_notebook_materials", "0007_notebook_material_recognition",
      "0008_study_domain_lifecycle"])
      d1.sqlite.exec(await readFile(new URL(`../d1/${file}.sql`, import.meta.url), "utf8"));
    const initial = { banned: true, reason: "old", banned_at: before, delete_after: before, purged_at: null, deleting: false, updated_at: before };
    const changed = { banned: true, reason: "new", banned_at: after, delete_after: after, purged_at: null, deleting: true, updated_at: after };
    let restrictionReads = 0;
    const project = (row: Record<string, unknown>, columns: string) => Object.fromEntries(
      columns.split(",").map(column => [column, row[column]]).filter(([, value]) => value !== undefined),
    );
    const client = {
      from(table: string) {
        let columns = "*";
        const query: any = {
          select: (selected: string) => { columns = selected; return query; },
          eq: () => query,
          range: async () => ({ data: [], error: null }),
          maybeSingle: async () => ({ data: table === "account_restrictions"
            ? project(restrictionReads++ === 0 ? initial : changed, columns) : null, error: null }),
        };
        return query;
      },
      rpc: async () => ({ data: true, error: null }),
      storage: { from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => ({ data: [], error: null }) }) },
    } as unknown as SupabaseClient;
    const result = await accountRestriction(client, user, undefined, undefined, d1);
    assert.equal(restrictionReads, 2);
    assert.deepEqual(result, changed);
  } finally { d1.sqlite.close(); }
});

test("current ban re-read stops the purge when deletion starts without changing the ban version", async () => {
  const d1 = createTestD1();
  try {
    for (const file of ["0001_learning_memories", "0002_study_records", "0003_notebook_study_settings",
      "0004_study_conversations", "0005_study_mcp", "0006_notebook_materials", "0007_notebook_material_recognition",
      "0008_study_domain_lifecycle"])
      d1.sqlite.exec(await readFile(new URL(`../d1/${file}.sql`, import.meta.url), "utf8"));
    const restriction = { banned: true, reason: "policy", banned_at: before, delete_after: before, purged_at: null,
      deleting: false, updated_at: before };
    let restrictionReads = 0;
    let deletionStarted = false;
    const project = (columns: string) => Object.fromEntries(
      columns.split(",").map(column => [column, restriction[column as keyof typeof restriction]]),
    );
    const client = {
      from(table: string) {
        let columns = "*";
        const query: any = {
          select: (selected: string) => { columns = selected; return query; },
          eq: () => query,
          range: async () => ({ data: [], error: null }),
          maybeSingle: async () => ({ data: table === "account_restrictions"
            ? project(columns) : null, error: null }),
        };
        if (table === "account_restrictions") query.maybeSingle = async () => {
          restrictionReads++;
          return { data: project(columns), error: null };
        };
        return query;
      },
      rpc: async () => ({ data: true, error: null }),
      storage: { from: () => ({ list: async () => {
        if (!deletionStarted) {
          deletionStarted = true;
          restriction.deleting = true;
          await fenceStudyAccount(d1, user, "deleting");
        }
        return { data: [], error: null };
      }, remove: async () => ({ data: [], error: null }) }) },
    } as unknown as SupabaseClient;

    const result = await accountRestriction(client, user, undefined, undefined, d1);
    assert.equal(restrictionReads, 2);
    assert.deepEqual(result, { ...restriction, deleting: true });
    assert.equal((d1.sqlite.prepare("SELECT reason FROM study_domain_account_fences WHERE user_id=?").get(user) as { reason: string }).reason, "deleting");
  } finally { d1.sqlite.close(); }
});

test("unapproved estimate has no cost and can be deleted after fence",async()=>{
  const d1=createTestD1();
  try{
    for(const file of ["0002_study_records","0003_notebook_study_settings","0004_study_conversations",
      "0005_study_mcp","0006_notebook_materials","0007_notebook_material_recognition","0008_study_domain_lifecycle"])
      d1.sqlite.exec(await readFile(new URL(`../d1/${file}.sql`,import.meta.url),"utf8"));
    d1.sqlite.prepare(`INSERT INTO notebook_materials(id,user_id,notebook_id,kind,title,byte_size,page_count,sha256,content_type,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,user,"book","image","title",10,1,"a".repeat(64),"image/png","ready",after,after);
    const job="00000000-0000-4000-8000-000000000003",page="00000000-0000-4000-8000-000000000004";
    d1.sqlite.prepare(`INSERT INTO notebook_material_recognition_jobs(id,user_id,material_id,selected_pages,expected_pages_sha256,approval_hash,
      expires_at,estimated_credits,per_page_credits,pricing,billing_policy,max_tokens,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(job,user,id,"[1]","a".repeat(64),"b".repeat(64),after,1,1,
        '{"provider":"deepseek"}','{"ok":true}',100,after,after);
    d1.sqlite.prepare(`INSERT INTO notebook_material_recognition_pages(id,user_id,job_id,material_id,page_number,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?)`).run(page,user,job,id,1,after,after);
    await assertNoPendingRecognition(d1,user);
    await fenceStudyAccount(d1,user,"deleting");
    await assert.rejects(d1.prepare("UPDATE notebook_materials SET status='deleting',title='tampered',revision=revision+1 WHERE id=?1")
      .bind(id).run(),/study_account_fenced/);
    await assert.rejects(d1.prepare(`UPDATE notebook_material_recognition_pages SET status='failed',billing_status='released',
      failure_kind='account_deleting',page_number=2 WHERE id=?1`).bind(page).run(),/study_account_fenced/);
    await d1.prepare("UPDATE notebook_materials SET status='deleting',revision=revision+1 WHERE id=?1").bind(id).run();
    await deleteD1StudyAccount(d1,user,{fence:"deleting"});
    assert.equal(d1.sqlite.prepare("SELECT 1 FROM notebook_material_recognition_pages WHERE user_id=?").get(user),undefined);
  }finally{d1.sqlite.close();}
});

test("late learning and memory writes stay fenced while a room cast still indexes live members",async()=>{
  const d1=createTestD1();
  try{
    for(const file of ["0001_learning_memories","0002_study_records","0003_notebook_study_settings",
      "0004_study_conversations","0005_study_mcp","0006_notebook_materials","0007_notebook_material_recognition",
      "0008_study_domain_lifecycle","0010_conversation_text_index","0011_conversation_text_index_folded",
      "0012_history_account_fence","0013_learning_memory_account_fence"])
      d1.sqlite.exec(await readFile(new URL(`../d1/${file}.sql`,import.meta.url),"utf8"));
    await fenceStudyAccount(d1,user,"deleting");
    await deleteD1StudyAccount(d1,user,{fence:"deleting"});
    await assert.rejects(d1.prepare(`INSERT INTO study_backup_sync_state(user_id,created_at,updated_at) VALUES(?1,?2,?2)`)
      .bind(user,after).run(),/study_account_fenced/);
    await assert.rejects(d1.prepare(`INSERT INTO learning_memories(id,user_id,source,kind,content,fingerprint) VALUES(?1,?2,'user','preference','late',?3)`)
      .bind("late",user,"a".repeat(64)).run(),/study_account_fenced/);
    await indexConversation(d1,user,"late-conversation",1,{kind:"chat",title:"late",at:after,messages:[{id:"m",role:"user",text:"late"}]});
    assert.equal(d1.sqlite.prepare("SELECT count(*) AS n FROM conversation_text_index WHERE user_id=?").get(user)?.n,0);
    const live="00000000-0000-4000-8000-000000000009";
    await indexRoomMessage(d1,"room-1",{title:"group",members:[{userId:user},{userId:live}]} as any,
      {id:"message-1",seq:1,kind:"human",text:"group answer",at:after} as any);
    assert.equal(d1.sqlite.prepare("SELECT count(*) AS n FROM conversation_text_index WHERE user_id=?").get(user)?.n,0);
    assert.equal(d1.sqlite.prepare("SELECT count(*) AS n FROM conversation_text_index WHERE user_id=?").get(live)?.n,1);
  }finally{d1.sqlite.close();}
});

test("revoked ban between Supabase recheck and D1 memory purge preserves new memory and history",async()=>{
  const d1=createTestD1();
  try{
    for(const file of ["0001_learning_memories","0002_study_records","0003_notebook_study_settings",
      "0004_study_conversations","0005_study_mcp","0006_notebook_materials","0007_notebook_material_recognition",
      "0008_study_domain_lifecycle","0010_conversation_text_index","0011_conversation_text_index_folded",
      "0012_history_account_fence","0013_learning_memory_account_fence"])
      d1.sqlite.exec(await readFile(new URL(`../d1/${file}.sql`,import.meta.url),"utf8"));
    await fenceStudyAccount(d1,user,"banned",before);
    const query:any={select:()=>query,eq:()=>query,maybeSingle:async()=>({data:{banned:true,banned_at:before,
      delete_after:before,purged_at:null},error:null})};
    const client={from:()=>query} as unknown as SupabaseClient;
    let injected=false;
    const racing={...d1,batch:async<T = Record<string,unknown>>(statements:D1PreparedStatementLike[])=>{
      if(!injected){
        injected=true;
        await clearRevokedBanFence(d1,user,after);
        d1.sqlite.prepare(`INSERT INTO learning_memories(id,user_id,source,kind,content,fingerprint)
          VALUES(?1,?2,'user','preference','new memory',?3)`).run(id,user,"a".repeat(64));
        d1.sqlite.prepare(`INSERT INTO conversation_text_index(user_id,conversation_id,revision,message_id,ordinal,role,kind,title,at,text)
          VALUES(?1,'new',1,'m',0,'user','chat','new',?2,'new history')`).run(user,after);
      }
      return d1.batch<T>(statements);
    }};
    await assert.rejects(purgeBannedMemoriesD1(client,racing,user,new Date(after),before),/batch_abort/);
    assert.equal(d1.sqlite.prepare("SELECT count(*) AS n FROM learning_memories WHERE user_id=?").get(user)?.n,1);
    assert.equal(d1.sqlite.prepare("SELECT count(*) AS n FROM conversation_text_index WHERE user_id=?").get(user)?.n,1);
  }finally{d1.sqlite.close();}
});

test("account deletion audits more than 200 receipts, clears unfinished paid pages, and retries after Auth failure",async()=>{
  const d1=createTestD1();
  try{
    for(const file of ["0001_learning_memories","0002_study_records","0003_notebook_study_settings",
      "0004_study_conversations","0005_study_mcp","0006_notebook_materials","0007_notebook_material_recognition",
      "0008_study_domain_lifecycle"])
      d1.sqlite.exec(await readFile(new URL(`../d1/${file}.sql`,import.meta.url),"utf8"));
    const scanPage="00000000-0000-4000-8000-000000000004",overBudgetPage="00000000-0000-4000-8000-000000000005";
    const scanJob="00000000-0000-4000-8000-000000000003";
    d1.sqlite.prepare(`INSERT INTO notebook_materials(id,user_id,notebook_id,kind,title,byte_size,page_count,sha256,content_type,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,user,"book","image","title",10,1,"a".repeat(64),"image/png","ready",after,after);
    d1.sqlite.prepare(`INSERT INTO notebook_material_recognition_jobs(id,user_id,material_id,selected_pages,expected_pages_sha256,approval_hash,
      expires_at,estimated_credits,per_page_credits,pricing,billing_policy,max_tokens,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(scanJob,user,id,"[1,2]","a".repeat(64),"b".repeat(64),after,2,1,
        '{"provider":"deepseek"}','{"ok":true}',100,after,after);
    const settledKey=`scan:${scanPage}:0`;
    d1.sqlite.prepare(`INSERT INTO notebook_material_recognition_pages(id,user_id,job_id,material_id,page_number,status,
      reservation_key,provider_started_at,provider_completed_at,billing_status,charged_credits,created_at,updated_at)
      VALUES(?,?,?,?,?,'provider_completed',?,?,?,'provider_completed',1,?,?)`)
      .run(scanPage,user,scanJob,id,1,settledKey,before,after,after,after);
    const overBudgetKey=`scan:${overBudgetPage}:0`;
    d1.sqlite.prepare(`INSERT INTO notebook_material_recognition_pages(id,user_id,job_id,material_id,page_number,status,
      reservation_key,provider_started_at,provider_completed_at,billing_status,charged_credits,created_at,updated_at)
      VALUES(?,?,?,?,?,'provider_completed',?,?,?,'reserved',2,?,?)`)
      .run(overBudgetPage,user,scanJob,id,2,overBudgetKey,before,after,after,after);
    const keys=[settledKey,overBudgetKey,...Array.from({length:202},(_,i)=>`scan:rejected-${String(i).padStart(3,"0")}:0`)].sort();
    let authAttempts=0,auditPages=0,readCount=0;
    const client={
      from(table:string){
        let afterKey="";
        const query:any={select:()=>query,eq:()=>query,order:()=>query,gt:(_column:string,value:string)=>{afterKey=value;return query;},
          limit:async(limit:number)=>{if(table!=="notebook_scan_billing_receipts")return {data:[],error:null};
            auditPages++;return {data:keys.filter(key=>key>afterKey).slice(0,limit).map(reservation_key=>({reservation_key})),error:null};},
          range:async()=>({data:[],error:null}),maybeSingle:async()=>({data:null,error:null})};
        return query;
      },
      rpc:async(name:string,args:any)=>{if(name==="scan_billing_read"){
        readCount++;return {data:args.p_reservation_key===settledKey
          ? {status:"settled",reservation_key:settledKey,reserve_result:{ok:true}}
          : args.p_reservation_key===overBudgetKey
            ? {status:"over_budget",reservation_key:overBudgetKey,reserve_result:{ok:true}}
            : {status:"none",reservation_key:args.p_reservation_key,reserve_result:{ok:false,reason:"insufficient_balance"}},error:null};}
        return {data:true,error:null};},
      storage:{from:()=>({list:async()=>({data:[],error:null})})},
      auth:{admin:{deleteUser:async()=>({error:++authAttempts===1?new Error("auth_unavailable"):null})}},
    } as unknown as SupabaseClient;
    const env:any={STUDY_DB:d1,STUDY_RECORDS_STORE:"d1"};
    await assert.rejects(deleteOwnedAccount(client,user,env));
    assert.equal(authAttempts,1);
    assert.ok((d1.sqlite.prepare("SELECT domain_deleted_at FROM study_domain_account_fences WHERE user_id=?")
      .get(user) as {domain_deleted_at:string}).domain_deleted_at);
    assert.equal(d1.sqlite.prepare("SELECT 1 FROM notebook_material_recognition_pages WHERE user_id=?").get(user),undefined);
    await deleteOwnedAccount(client,user,env);
    assert.equal(authAttempts,2);
    assert.ok(auditPages>=4);
    assert.equal(readCount,keys.length*2);
  }finally{d1.sqlite.close();}
});

test("only authoritative settled receipts bypass pending recognition under a deleting fence",async()=>{
  const d1=createTestD1();
  try{
    const pending=(error:unknown)=>error instanceof HttpError && error.statusCode===503
      && error.reason==="recognition_billing_pending";
    for(const file of ["0002_study_records","0003_notebook_study_settings","0004_study_conversations",
      "0005_study_mcp","0006_notebook_materials","0007_notebook_material_recognition","0008_study_domain_lifecycle"])
      d1.sqlite.exec(await readFile(new URL(`../d1/${file}.sql`,import.meta.url),"utf8"));
    d1.sqlite.prepare(`INSERT INTO notebook_materials(id,user_id,notebook_id,kind,title,byte_size,page_count,sha256,content_type,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,user,"book","image","title",10,1,"a".repeat(64),"image/png","ready",before,before);
    const job="00000000-0000-4000-8000-000000000003",page="00000000-0000-4000-8000-000000000004";
    const unresolvedPage="00000000-0000-4000-8000-000000000005",key=`scan:${page}:0`;
    d1.sqlite.prepare(`INSERT INTO notebook_material_recognition_jobs(id,user_id,material_id,selected_pages,expected_pages_sha256,approval_hash,
      expires_at,estimated_credits,per_page_credits,pricing,billing_policy,max_tokens,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(job,user,id,"[1,2]","a".repeat(64),"b".repeat(64),after,2,1,
        '{"provider":"deepseek"}','{"ok":true}',100,before,before);
    d1.sqlite.prepare(`INSERT INTO notebook_material_recognition_pages(id,user_id,job_id,material_id,page_number,status,
      reservation_key,provider_started_at,provider_completed_at,billing_status,charged_credits,created_at,updated_at)
      VALUES(?,?,?,?,?,'provider_completed',?,?,?,'provider_completed',1,?,?)`)
      .run(page,user,job,id,1,key,before,after,before,before);
    await assert.rejects(assertNoPendingRecognition(d1,user,new Set([key])),pending);
    d1.sqlite.prepare(`INSERT INTO notebook_material_recognition_pages(id,user_id,job_id,material_id,page_number,status,
      token_reservation,created_at,updated_at) VALUES(?,?,?,?,?,'unknown',?,?,?)`)
      .run(unresolvedPage,user,job,id,2,'{"status":"reserved"}',before,before);
    let receiptStatus="reserved";
    const client={
      from:()=>{const query:any={select:()=>query,eq:()=>query,order:()=>query,gt:()=>query,
        limit:async()=>({data:[{reservation_key:key}],error:null})};return query;},
      rpc:async()=>({data:{status:receiptStatus,reservation_key:key},error:null}),
    } as unknown as SupabaseClient;
    await fenceStudyAccount(d1,user,"deleting");
    for(const unresolved of ["reserved","provider_started","provider_completed","unknown"]){
      receiptStatus=unresolved;
      await assert.rejects(reconcileDeletionScanReceipts(client,d1,user),/recognition_billing_pending/);
    }
    receiptStatus="settled";
    const settledKeys=await reconcileDeletionScanReceipts(client,d1,user);
    assert.deepEqual([...settledKeys],[key]);
    const preserved=d1.sqlite.prepare(`SELECT status,billing_status,charged_credits,provider_completed_at
      FROM notebook_material_recognition_pages WHERE id=?`).get(page) as Record<string,unknown>;
    assert.deepEqual({...preserved},{status:"provider_completed",billing_status:"provider_completed",
      charged_credits:1,provider_completed_at:after});
    await assert.rejects(assertNoPendingRecognition(d1,user,settledKeys),pending);
    await assert.rejects(deleteD1StudyAccount(d1,user,{fence:"deleting",settledReceiptKeys:settledKeys}),
      pending);
    assert.ok(d1.sqlite.prepare("SELECT 1 FROM notebook_material_recognition_pages WHERE id=?").get(page));
    await d1.prepare("DELETE FROM notebook_material_recognition_pages WHERE id=?1").bind(unresolvedPage).run();
    await assertNoPendingRecognition(d1,user,settledKeys);
    await assert.rejects(assertNoPendingRecognition(d1,user),pending);
  }finally{d1.sqlite.close();}
});

test("expired ban preserves unknown recognition page and R2 until billing is reconciled",async()=>{
  const d1=createTestD1();
  try{
    for(const file of ["0002_study_records","0003_notebook_study_settings","0004_study_conversations",
      "0005_study_mcp","0006_notebook_materials","0007_notebook_material_recognition","0008_study_domain_lifecycle"])
      d1.sqlite.exec(await readFile(new URL(`../d1/${file}.sql`,import.meta.url),"utf8"));
    const scanPage="00000000-0000-4000-8000-000000000004",scanJob="00000000-0000-4000-8000-000000000003";
    d1.sqlite.prepare(`INSERT INTO notebook_materials(id,user_id,notebook_id,kind,title,byte_size,page_count,sha256,content_type,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,user,"book","image","title",10,1,"a".repeat(64),"image/png","ready",before,before);
    d1.sqlite.prepare(`INSERT INTO notebook_material_recognition_jobs(id,user_id,material_id,selected_pages,expected_pages_sha256,approval_hash,
      expires_at,estimated_credits,per_page_credits,pricing,billing_policy,max_tokens,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(scanJob,user,id,"[1]","a".repeat(64),"b".repeat(64),after,1,1,
        '{"provider":"deepseek"}','{"ok":true}',100,before,before);
    d1.sqlite.prepare(`INSERT INTO notebook_material_recognition_pages(id,user_id,job_id,material_id,page_number,status,
      reservation_key,provider_started_at,billing_status,created_at,updated_at)
      VALUES(?,?,?,?,?,'unknown',?,?,'provider_started',?,?)`)
      .run(scanPage,user,scanJob,id,1,`scan:${scanPage}:0`,before,before,before);
    const due={banned:true,banned_at:before,delete_after:before,purged_at:null};
    const query:any={select:()=>query,eq:()=>query,maybeSingle:async()=>({data:due,error:null})};
    const client={from:()=>query} as unknown as SupabaseClient;
    let storageCalls=0;
    const bucket:any={get:async()=>{storageCalls++;return null;},delete:async()=>{storageCalls++;}};
    await assert.rejects(accountRestriction(client,user,undefined,bucket,d1,{STUDY_DB:d1,STUDY_RECORDS_STORE:"d1"}),
      (error: any) => error instanceof HttpError && error.statusCode === 503 && error.reason === "recognition_billing_pending");
    assert.equal(storageCalls,0);
    assert.ok(d1.sqlite.prepare("SELECT 1 FROM notebook_material_recognition_pages WHERE id=?").get(scanPage));
  }finally{d1.sqlite.close();}
});
