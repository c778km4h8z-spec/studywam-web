/** Separately authorized operator connection. Never imported by Worker code. */
import pg from "pg";
import { createD1HttpDatabase } from "./adapters.ts";
import { d1StudyEndpoint, pgStudyEndpoint, type PgQuery, type StudyEndpoint } from "./studyDomainMigration.ts";
import type { D1DatabaseLike } from "../../cloudflare/api/types.ts";

export type StudyOperation="copy"|"verify"|"reverse";
export function requireStudyOnlineApproval(args:string[],operation:StudyOperation):void {
  if(!args.includes("--confirm-online") || !args.includes("--queues-drained") ||
    !args.includes("--confirm-learning-writes-frozen") ||
    !args.includes(`--confirm-${operation}`))
    throw new Error("offline_by_default: separate authorization and --queues-drained operator proof required");
}
export async function connectStudyOnline(args:string[],operation:StudyOperation):Promise<{
  pg:pg.Client;d1:D1DatabaseLike;supabase:StudyEndpoint;destination:StudyEndpoint;close():Promise<void>
}> {
  requireStudyOnlineApproval(args,operation);
  const need=(name:string)=>{const value=process.env[name];if(!value)throw new Error(`missing_environment_variable:${name}`);return value;};
  const pgClient=new pg.Client({connectionString:need("STUDY_PG_URL")});
  const d1=createD1HttpDatabase({accountId:need("CF_ACCOUNT_ID"),databaseId:need("CF_D1_DATABASE_ID"),apiToken:need("CF_API_TOKEN"),atomicBatch:true});
  await pgClient.connect();
  try {
    await assertStudyCutoverReady(pgClient,d1,operation);
    return {pg:pgClient,d1,supabase:pgStudyEndpoint(pgClient),destination:d1StudyEndpoint(d1),close:()=>pgClient.end()};
  } catch(error) { await pgClient.end();throw error; }
}

async function onePg(db:PgQuery,sql:string):Promise<Record<string,unknown>> {
  const {rows}=await db.query(sql);
  if(rows.length!==1)throw new Error("preflight_pg_result_unknown");
  return rows[0]!;
}
async function oneD1(db:D1DatabaseLike,sql:string):Promise<Record<string,unknown>> {
  const row=await db.prepare(sql).first<Record<string,unknown>>();
  if(!row)throw new Error("preflight_d1_result_unknown");
  return row;
}
export function assertZero(label:string,value:unknown):void {
  if((typeof value!=="number" && typeof value!=="string") || value==="" ||
    !/^[0-9]+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value)!==0)
    throw new Error(`preflight_not_drained:${label}`);
}
/** Explicit known-state checks plus required operator proof for queues not visible to either DB. */
export async function assertStudyCutoverReady(pgDb:PgQuery,d1:D1DatabaseLike,operation:StudyOperation):Promise<void> {
  const gate=await onePg(pgDb,"SELECT state,session_user AS owner FROM public.study_domain_write_gate WHERE id=1");
  if(gate.state!=="frozen")throw new Error("supabase_gate_not_frozen");
  if(gate.owner!=="postgres")throw new Error("direct_postgres_owner_required");
  const s=await onePg(pgDb,`SELECT
    (SELECT count(*) FROM public.notebook_material_recognition_pages p WHERE
      p.status IN ('running','provider_completed','unknown') OR
      (p.status='queued' AND p.approved_at IS NOT NULL) OR
      p.billing_status IN ('reserved','provider_started','provider_completed')) AS recognition,
    (SELECT count(*) FROM public.notebook_material_assets WHERE status='pending') AS pending_assets,
    (SELECT count(*) FROM public.notebook_materials WHERE status IN ('pending','extracting','deleting')) AS pending_materials,
    (SELECT count(*) FROM public.token_usage_ledger l WHERE l.reservation_key LIKE 'scan:%'
      AND l.status IN ('reserved','provider_started','provider_completed')) AS scan_ledger,
    (SELECT count(*) FROM public.notebook_scan_billing_receipts r
      LEFT JOIN public.token_usage_ledger l ON l.reservation_key=r.reservation_key AND l.user_id=r.user_id
      WHERE l.reservation_key IS NULL AND NOT coalesce(
        jsonb_typeof(r.reserve_result)='object' AND r.reserve_result->>'ok'='false'
        AND length(trim(r.reserve_result->>'reason'))>0,false)) AS unreserved_receipts`);
  for(const [name,value] of Object.entries(s))assertZero(`supabase_${name}`,value);
  await assertD1CutoverReady(d1,operation);
}
/** D1 half of the preflight; shared by the pg and the HTTPS (PostgREST) source. */
export async function assertD1CutoverReady(d1:D1DatabaseLike,operation:StudyOperation):Promise<void> {
  const runtime=await oneD1(d1,"SELECT active_source FROM study_domain_runtime WHERE id=1");
  if(runtime.active_source!==(operation==='reverse'?'d1':'supabase'))
    throw new Error("active_source_mismatch");
  const d=await oneD1(d1,`SELECT
    (SELECT count(*) FROM notebook_material_recognition_pages p WHERE
      p.status IN ('running','provider_completed','unknown') OR
      (p.status='queued' AND p.approved_at IS NOT NULL) OR
      p.billing_status IN ('reserved','provider_started','provider_completed')) AS recognition,
    (SELECT count(*) FROM notebook_material_assets WHERE status='pending') AS pending_assets,
    (SELECT count(*) FROM notebook_materials WHERE status IN ('pending','extracting','deleting')) AS pending_materials`);
  for(const [name,value] of Object.entries(d))assertZero(`d1_${name}`,value);
}
