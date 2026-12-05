import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const uid="00000000-0000-4000-8000-000000000001";
const mid="00000000-0000-4000-8000-000000000002";
const pid="00000000-0000-4000-8000-000000000003";
const hash="a".repeat(64);
const key=`${uid}/materials/${mid}/pages/${hash}`;
const gate=await readFile(new URL("../supabase_study_domain_write_gate.sql",import.meta.url),"utf8");
const recognitionSql=await readFile(new URL("../supabase_notebook_material_recognition.sql",import.meta.url),"utf8");

test("frozen S gate blocks ordinary service writes but permits only an accepted paid receipt publisher",async()=>{
  const db=new PGlite();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE account_restrictions(user_id uuid PRIMARY KEY,banned boolean DEFAULT false,deleting boolean DEFAULT false,
        delete_after timestamptz,purged_at timestamptz,banned_at timestamptz);
      CREATE TABLE notebook_materials(id uuid PRIMARY KEY,user_id uuid,material_id uuid,notebook_id text,status text,
        deleted_at timestamptz,original_key text,pages_key text,outline jsonb,text_tokens integer,updated_at timestamptz);
      CREATE TABLE notebook_material_assets(user_id uuid,material_id uuid,part text,object_key text PRIMARY KEY,sha256 text,
        byte_size bigint,status text,created_at timestamptz,updated_at timestamptz);
      CREATE TABLE notebook_material_recognition_pages(id uuid PRIMARY KEY,user_id uuid,job_id uuid,material_id uuid,
        page_number integer,source_key text,source_sha256 text,source_byte_size integer,approved_at timestamptz,
        provider_started_at timestamptz,provider_completed_at timestamptz,recognized_text text,failure_kind text,
        billing_status text,billing_skipped boolean,status text,attempt_count integer,call_generation integer,
        reservation_key text,last_heartbeat_at timestamptz,last_dispatched_at timestamptz,dispatch_attempt_count integer,
        provider_usage jsonb,title text,finish_reason text,provider_request_id text,reserved_credits integer,
        charged_credits integer,token_reservation jsonb,updated_at timestamptz);
      CREATE TABLE token_usage_ledger(user_id uuid,reservation_key text PRIMARY KEY,status text);
      CREATE TABLE usage_entitlements(user_id uuid PRIMARY KEY,plan_key text);
      CREATE TABLE notebook_material_retention(user_id uuid,access_lost_at timestamptz,updated_at timestamptz);
      CREATE FUNCTION notebook_material_refresh_retention(p_user_id uuid) RETURNS void LANGUAGE plpgsql AS $$
        BEGIN INSERT INTO public.notebook_material_retention(user_id,updated_at) VALUES(p_user_id,now()); END $$;
      CREATE FUNCTION legacy_study_write(p_user_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
        BEGIN INSERT INTO study_records(user_id,value) VALUES(p_user_id,'legacy'); END $$;
      INSERT INTO notebook_materials(id,user_id,material_id,notebook_id,status,original_key,pages_key,outline,text_tokens,updated_at)
        VALUES('${mid}','${uid}','${mid}','book','uploaded','original','${uid}/materials/${mid}/pages/${"b".repeat(64)}','[]',0,now());
      INSERT INTO notebook_material_recognition_pages(id,user_id,job_id,material_id,page_number,approved_at,
        provider_started_at,provider_completed_at,recognized_text,billing_status,billing_skipped,status,
        attempt_count,call_generation,reservation_key,dispatch_attempt_count,updated_at)
        VALUES('${pid}','${uid}','${pid}','${mid}',1,now(),now(),now(),'paid text','settled',false,'provider_completed',1,0,
        'scan:${pid}:0',0,now());`);
    for(const name of ["study_records","study_backup_sync_state","notebook_study_settings","notebook_study_conversation_placement",
      "study_conversations","study_conversation_receipts","study_conversation_search_metadata","notebook_material_account_sweeps",
      "notebook_material_recognition_jobs","study_mcp_learning_writes","study_mcp_review_grants"])
      await db.exec(`CREATE TABLE ${name}(user_id uuid, value text)`);
    await db.exec(`CREATE FUNCTION public.release_deepseek_token_usage(uuid,text,text)
      RETURNS TABLE(ok boolean,status text) LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN UPDATE public.token_usage_ledger l SET status='released' WHERE l.user_id=$1 AND l.reservation_key=$2;
        RETURN QUERY SELECT true,l.status FROM public.token_usage_ledger l WHERE l.user_id=$1 AND l.reservation_key=$2;
      END $$;`);
    const originalRelease=recognitionSql.match(/create or replace function public\.release_notebook_material_recognition_usage_if_owner\([\s\S]*?end; \$\$;/i)?.[0];
    assert.ok(originalRelease);
    await db.exec(originalRelease);
    await db.exec(gate);
    await db.exec(`CREATE TRIGGER notebook_material_entitlement_changed AFTER INSERT OR UPDATE ON usage_entitlements
        FOR EACH ROW EXECUTE FUNCTION notebook_material_entitlement_changed();
      GRANT ALL ON TABLE study_records,study_backup_sync_state,notebook_study_settings,notebook_study_conversation_placement,
        study_conversations,study_conversation_receipts,study_conversation_search_metadata,notebook_materials,
        notebook_material_assets,notebook_material_retention,notebook_material_account_sweeps,notebook_material_recognition_jobs,
        notebook_material_recognition_pages,study_mcp_learning_writes,study_mcp_review_grants,usage_entitlements TO service_role;
      GRANT EXECUTE ON FUNCTION notebook_material_entitlement_changed() TO service_role;
      GRANT EXECUTE ON FUNCTION legacy_study_write(uuid) TO service_role;
      INSERT INTO usage_entitlements VALUES('${uid}','pro');`);
    assert.equal((await db.query<{n:number}>("SELECT count(*)::int AS n FROM notebook_material_retention")).rows[0]?.n,1,
      "open mode still invokes the original entitlement refresh");
    await db.exec(`DELETE FROM notebook_material_retention;
      UPDATE study_domain_write_gate SET state='frozen' WHERE id=1;
      SET SESSION AUTHORIZATION service_role;`);
    assert.deepEqual((await db.query("SELECT session_user,current_user")).rows,[{session_user:"service_role",current_user:"service_role"}]);
    await assert.rejects(db.exec(`INSERT INTO study_records VALUES('${uid}','new')`),/study_domain_frozen/);
    await assert.rejects(db.exec(`SELECT legacy_study_write('${uid}')`),/study_domain_frozen/);
    await assert.rejects(db.exec(`UPDATE study_domain_write_gate SET state='open' WHERE id=1`),/permission denied/);
    await assert.rejects(db.exec(`UPDATE notebook_materials SET notebook_id='other' WHERE id='${mid}'`),/study_domain_frozen/);
    assert.equal((await db.query<{notebook_id:string}>(`SELECT notebook_id FROM notebook_materials WHERE id='${mid}'`)).rows[0]?.notebook_id,"book");
    await db.exec(`INSERT INTO notebook_material_assets(user_id,material_id,part,object_key,sha256,byte_size,status,created_at,updated_at)
      VALUES('${uid}','${mid}','pages','${key}','${hash}',10,'pending',now(),now());
      UPDATE notebook_materials SET updated_at=now() WHERE id='${mid}';
      UPDATE notebook_materials SET pages_key='${key}',status='ready',outline='[]',text_tokens=2,updated_at=now() WHERE id='${mid}';
      UPDATE notebook_material_assets SET status='ready',updated_at=now() WHERE object_key='${key}';
      UPDATE notebook_material_recognition_pages SET attempt_count=2,last_heartbeat_at=now(),updated_at=now() WHERE id='${pid}';`);
    await db.exec(`SET SESSION AUTHORIZATION postgres;
      INSERT INTO notebook_material_recognition_pages(id,user_id,job_id,material_id,page_number,approved_at,
        billing_status,billing_skipped,status,attempt_count,call_generation,reservation_key,dispatch_attempt_count,updated_at)
        VALUES('00000000-0000-4000-8000-000000000004','${uid}','${pid}','${mid}',2,now(),
          'reserved',false,'running',1,0,'scan:00000000-0000-4000-8000-000000000004:0',0,now());
      INSERT INTO token_usage_ledger VALUES('${uid}','scan:00000000-0000-4000-8000-000000000004:0','released');
      SET SESSION AUTHORIZATION service_role;
      UPDATE notebook_material_recognition_pages SET status='failed',billing_status='released',failure_kind='account_deleting'
        WHERE id='00000000-0000-4000-8000-000000000004';`);
    const releaseId="00000000-0000-4000-8000-000000000005",releaseKey=`scan:${releaseId}:0`;
    await db.exec(`SET SESSION AUTHORIZATION postgres;
      INSERT INTO notebook_material_recognition_pages(id,user_id,job_id,material_id,page_number,approved_at,
        billing_status,billing_skipped,status,attempt_count,call_generation,reservation_key,dispatch_attempt_count,
        token_reservation,updated_at)
        VALUES('${releaseId}','${uid}','${pid}','${mid}',3,now(),'reserved',false,'running',1,0,
        '${releaseKey}',0,'{}',now());
      INSERT INTO token_usage_ledger VALUES('${uid}','${releaseKey}','reserved');
      SET SESSION AUTHORIZATION service_role;`);
    const released=await db.query<{result:{status:string}}>(`SELECT public.release_notebook_material_recognition_usage_if_owner(
      '${releaseId}',1,'${uid}','${releaseKey}','provider_error') AS result`);
    assert.equal(released.rows[0]?.result.status,"released");
    const projected=await db.query<{status:string;billing_status:string}>(`SELECT status,billing_status FROM notebook_material_recognition_pages WHERE id='${releaseId}'`);
    assert.deepEqual(projected.rows,[{status:"running",billing_status:"released"}]);
    await db.exec(`UPDATE notebook_material_recognition_pages SET status='failed' WHERE id='${releaseId}'`);
    await assert.rejects(db.exec(`INSERT INTO notebook_material_assets(user_id,material_id,part,object_key,sha256,byte_size,status)
      VALUES('${uid}','${mid}','original','wrong','${hash}',10,'pending')`),/study_domain_frozen/);
    await db.exec(`UPDATE usage_entitlements SET plan_key='max' WHERE user_id='${uid}'`);
    assert.equal((await db.query<{n:number}>("SELECT count(*)::int AS n FROM notebook_material_retention")).rows[0]?.n,0);
    await db.exec(`RESET SESSION AUTHORIZATION`);
  } finally { await db.close(); }
});
