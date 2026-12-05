import type { D1DatabaseLike } from '../types.ts';
import { guardedReviewDatabase } from '../memory/reviewTransaction.ts';
import { NotionError } from './errors.ts';
import { NOTION_ERROR_CODES } from '../../../shared/notion.ts';

const LEASE_MS = 120_000;
export type ImportOutcome = { imported: boolean; skipped?: 'duplicate'|'notLearning'|'overLimit'|'personal'|'disabled' };
export type PreviewIdentity = { nonce: string; expiresAt: number };
export const NOTION_OPERATION_TABLES = ['notion_import_receipts','notion_export_operations','notion_export_window','notion_connection_epochs'] as const;
const busy = () => new NotionError(NOTION_ERROR_CODES.refreshBusy);
export const recoveryNeeded = () => new NotionError(NOTION_ERROR_CODES.exportRecovery);

/** Each candidate is a durable operation. D1 writes and receipts commit together.
 * External memory stores additionally rely on their atomic fingerprint and forgotten-memory contract. */
export async function runImportCandidate(db: D1DatabaseLike, userId: string, preview: PreviewIdentity,
  candidateId: string, digest: string, now: number,
  apply: (guarded: D1DatabaseLike) => Promise<ImportOutcome>): Promise<ImportOutcome> {
  const token = crypto.randomUUID();
  const read = () => db.prepare(`SELECT digest,outcome FROM notion_import_receipts WHERE user_id=?1 AND preview_id=?2 AND candidate_id=?3`)
    .bind(userId,preview.nonce,candidateId).first<{digest:string;outcome:string|null}>();
  await db.prepare(`DELETE FROM notion_import_receipts WHERE user_id=?1 AND expires_at<=?2`).bind(userId,now).run();
  const claimed = await db.prepare(`INSERT INTO notion_import_receipts(user_id,preview_id,candidate_id,digest,lease_token,lease_until,expires_at)
VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(user_id,preview_id,candidate_id) DO UPDATE SET lease_token=?5,lease_until=?6
WHERE outcome IS NULL AND digest=?4 AND lease_until<=?8 RETURNING lease_token`)
    .bind(userId,preview.nonce,candidateId,digest,token,now+LEASE_MS,preview.expiresAt,now).first();
  if (!claimed) {
    const previous=await read();
    if(previous?.digest!==digest) throw new NotionError(NOTION_ERROR_CODES.invalidState);
    if(previous.outcome) return JSON.parse(previous.outcome) as ImportOutcome;
    throw busy();
  }
  const owned=`user_id=?1 AND preview_id=?2 AND candidate_id=?3 AND lease_token=?4 AND outcome IS NULL`;
  const params=[userId,preview.nonce,candidateId,token];
  const complete=(outcome:ImportOutcome)=>db.prepare(`UPDATE notion_import_receipts SET outcome=?5,lease_until=0 WHERE ${owned}`)
    .bind(...params,JSON.stringify(outcome));
  // All stores below emit their domain write last, followed only by a SELECT. A zero-row memory insert must not be marked imported.
  const guarded=guardedReviewDatabase(db,
    ()=>[db.prepare(`INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE NOT EXISTS(SELECT 1 FROM notion_import_receipts WHERE ${owned})`).bind(...params)],
    ()=>[db.prepare(`UPDATE notion_import_receipts SET outcome='{"imported":true}',lease_until=0 WHERE ${owned} AND changes()>0`).bind(...params)]);
  try {
    const outcome=await apply(guarded);
    await complete(outcome).run();
    const saved=await read();
    if(!saved?.outcome) throw busy();
    return JSON.parse(saved.outcome) as ImportOutcome;
  } catch(error) {
    // A transaction that committed a write also committed its outcome. Only uncommitted work is released for retry.
    await db.prepare(`UPDATE notion_import_receipts SET lease_until=0 WHERE ${owned}`).bind(...params).run();
    throw error;
  }
}

export async function notionGeneration(db:D1DatabaseLike,userId:string):Promise<string> {
  const row=await db.prepare(`SELECT e.generation FROM notion_connection_epochs e JOIN notion_connections c ON c.user_id=e.user_id
WHERE e.user_id=?1 AND c.needs_reconnect=0 AND c.refresh_enc IS NOT NULL`).bind(userId).first<{generation:string}>();
  if(!row) throw new NotionError(NOTION_ERROR_CODES.notConnected);
  return row.generation;
}
type ExportState={generation:string;lease_token:string;lease_until:number;state:'idle'|'updating'|'creating'|'uncertain'};
export async function exportNeedsRecovery(db:D1DatabaseLike,userId:string,now=Date.now()):Promise<boolean> {
  const row=await db.prepare(`SELECT o.* FROM notion_export_operations o JOIN notion_connection_epochs e ON e.user_id=o.user_id AND e.generation=o.generation WHERE o.user_id=?1`)
    .bind(userId).first<ExportState>();
  return Boolean(row&&(row.state==='uncertain'||row.state==='creating'&&row.lease_until<=now));
}

/** A persistent cross-worker lease. Creating is never retried after expiry: the external outcome is unknown. */
export async function claimNotionExport(db:D1DatabaseLike,userId:string,now=Date.now(),recover=false) {
  const startedAt=Date.now(), clock=()=>now+Math.max(0,Date.now()-startedAt);
  const generation=await notionGeneration(db,userId), token=crypto.randomUUID();
  const previous=await db.prepare(`SELECT * FROM notion_export_operations WHERE user_id=?1`).bind(userId).first<ExportState>();
  if(previous?.generation===generation) {
    const uncertain=previous.state==='uncertain'||previous.state==='creating'&&previous.lease_until<=now;
    if(uncertain&&!recover)throw recoveryNeeded();
    if(previous.lease_until>now)throw busy();
    if(recover&&!uncertain)throw new NotionError(NOTION_ERROR_CODES.invalidState);
  } else if(recover)throw new NotionError(NOTION_ERROR_CODES.invalidState);
  const claimed=await db.prepare(`INSERT INTO notion_export_operations(user_id,generation,lease_token,lease_until,state)
SELECT ?1,?2,?3,?4,'updating' WHERE EXISTS(SELECT 1 FROM notion_connection_epochs WHERE user_id=?1 AND generation=?2)
ON CONFLICT(user_id) DO UPDATE SET generation=?2,lease_token=?3,lease_until=?4,state='updating'
WHERE (notion_export_operations.generation<>?2 OR notion_export_operations.lease_until<=?5)
AND (?6=1 OR notion_export_operations.generation<>?2 OR notion_export_operations.state NOT IN ('creating','uncertain')) RETURNING lease_token`)
    .bind(userId,generation,token,now+LEASE_MS,now,recover?1:0).first();
  if(!claimed)throw busy();
  const owned=`user_id=?1 AND generation=?2 AND lease_token=?3 AND EXISTS(SELECT 1 FROM notion_connection_epochs e WHERE e.user_id=?1 AND e.generation=?2)`;
  const transition=async(state:ExportState['state'],release=false)=>{
    const result=await db.prepare(`UPDATE notion_export_operations SET state=?4,lease_until=CASE WHEN ?5=1 THEN 0 ELSE lease_until END WHERE ${owned}`)
      .bind(userId,generation,token,state,release?1:0).run();
    if(!(result.meta?.changes))throw new NotionError(NOTION_ERROR_CODES.notConnected);
  };
  return {
    generation,token,
    async assertCurrent() {
      const row = await db.prepare(`SELECT 1 AS found FROM notion_export_operations WHERE ${owned} AND lease_until>?4`).bind(userId,generation,token,clock()+30_000).first();
      if (!row) throw new NotionError(NOTION_ERROR_CODES.notConnected);
    },
    creating:()=>transition('creating'),
    uncertain:()=>transition('uncertain',true),
    release:()=>transition('idle',true),
    async rememberPage(pageId:string|null){
      await db.batch([
        db.prepare(`INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE NOT EXISTS(SELECT 1 FROM notion_export_operations WHERE ${owned})`).bind(userId,generation,token),
        db.prepare(`UPDATE notion_connections SET export_page_id=?4 WHERE user_id=?1 AND EXISTS(SELECT 1 FROM notion_connection_epochs e WHERE e.user_id=?1 AND e.generation=?2)`)
          .bind(userId,generation,token,pageId),
        db.prepare(`UPDATE notion_export_operations SET state='idle',lease_until=0 WHERE ${owned}`).bind(userId,generation,token),
      ]);
    },
  };
}
