import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv, D1DatabaseLike, D1PreparedStatementLike } from "../types.ts";
import { studyRecordsStoreMode } from "../backup/storeSelection.ts";
import { HttpError } from "../backup/records.ts";
import { cloudServerCopy } from "../../../shared/copy/serverCloud.ts";
import { canonicalJson, canonicalTimestamp, formatMicros } from "../backup/d1Encoding.ts";
import { contentHash } from "../../../shared/conversationCloud.ts";
import { D1_MATERIAL_SQL, selectMaterialStore, supabaseMaterialAccountFacts, type RpcAnswer } from "./materials.ts";

type Row = Record<string, any>;
const LIMIT = 300;
const HEX = /^[a-f0-9]{64}$/;
const terminal = new Set(["failed", "canceled", "succeeded"]);
const readonlyAllowed = new Set(["notebook_material_recognition_billing_policy",
  "persist_notebook_material_recognition_result", "record_notebook_material_recognition_usage_if_owner",
  "settle_notebook_material_recognition_usage_if_owner", "release_notebook_material_recognition_usage_if_owner",
  "finalize_notebook_material_recognition_page", "defer_notebook_material_recognition_page",
  "reserve_notebook_material_recognition_pages_asset", "finalize_notebook_material_recognition_pages_asset",
  "claim_notebook_material_recognition_orphan_pages_asset"]);
const JOB_COLUMNS = "id,user_id,material_id,selected_pages,expected_pages_sha256,approval_hash,user_approved_at,expires_at,estimated_credits,per_page_credits,pricing,billing_policy,max_tokens,created_at,updated_at";
const PAGE_COLUMNS = "id,user_id,job_id,material_id,page_number,status,source_key,source_sha256,source_byte_size,attempt_count,call_generation,reservation_key,token_reservation,provider_started_at,provider_usage,provider_completed_at,approved_at,recognized_text,title,finish_reason,provider_request_id,failure_kind,billing_skipped,billing_status,reserved_credits,charged_credits,last_heartbeat_at,last_dispatched_at,dispatch_attempt_count,created_at,updated_at";
export const D1_RECOGNITION_SQL = {
  job: `SELECT ${JOB_COLUMNS} FROM notebook_material_recognition_jobs WHERE user_id = ?1 AND id = ?2`,
  page: `SELECT ${PAGE_COLUMNS} FROM notebook_material_recognition_pages WHERE id = ?1`,
  pageForUser: `SELECT ${PAGE_COLUMNS} FROM notebook_material_recognition_pages WHERE user_id = ?1 AND id = ?2`,
  pages: `SELECT ${PAGE_COLUMNS} FROM notebook_material_recognition_pages WHERE user_id = ?1 AND job_id = ?2 ORDER BY page_number`,
  jobs: `SELECT ${JOB_COLUMNS} FROM notebook_material_recognition_jobs WHERE user_id = ?1 AND material_id = ?2 ORDER BY created_at DESC LIMIT 100`,
  activeJobs: `SELECT DISTINCT job_id FROM notebook_material_recognition_pages WHERE user_id = ?1 AND material_id = ?2 AND approved_at IS NOT NULL AND status IN ('unknown','running','queued','provider_completed','pending_upload') LIMIT 300`,
  readyAsset: `SELECT object_key,sha256,byte_size,status FROM notebook_material_assets WHERE user_id = ?1 AND material_id = ?2 AND object_key = ?3 AND part = 'pages' AND status = 'ready'`,
  headings: `SELECT page_number,title FROM notebook_material_recognition_pages WHERE user_id = ?1 AND material_id = ?2 AND billing_status IN ('settled','not_required') AND failure_kind IS NULL AND title IS NOT NULL`,
  guard: `INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE changes() <> 1`,
  fenced: `SELECT 1 FROM study_domain_account_fences WHERE user_id = ?1`,
} as const;

export interface RecognitionStore {
  rpc(name: string, args: Row): Promise<RpcAnswer>;
  page(id: string): Promise<RpcAnswer>;
  job(userId: string, id: string): Promise<RpcAnswer>;
  pages(userId: string, jobId: string): Promise<RpcAnswer>;
  pagesForJobs(userId: string, materialId: string, jobIds: string[]): Promise<RpcAnswer>;
  jobs(userId: string, materialId: string): Promise<RpcAnswer>;
  activeJobIds(userId: string, materialId: string): Promise<RpcAnswer>;
  readyPagesAsset(userId: string, materialId: string, key: string): Promise<RpcAnswer>;
  headings(userId: string, materialId: string): Promise<RpcAnswer>;
}

export async function recognitionUsesD1(env: Pick<CloudflareEnv, "STUDY_RECORDS_STORE" | "STUDY_DB">): Promise<boolean> {
  const mode = studyRecordsStoreMode(env);
  if (mode === "d1") return true;
  if (mode !== "readonly" || !env.STUDY_DB) return false;
  try {
    const row = await env.STUDY_DB.prepare("SELECT active_source FROM study_domain_runtime WHERE id=1").first<{ active_source: string }>();
    if (!row || !["supabase", "d1"].includes(row.active_source)) throw new Error("study_domain_source_unknown");
    return row.active_source === "d1";
  } catch (error) {
    if (/no such table: study_domain_runtime/.test(String((error as Error)?.message))) return false;
    throw error;
  }
}

export function createSupabaseRecognitionStore(client: SupabaseClient): RecognitionStore {
  return {
    rpc: async (name, args) => await client.rpc(name, args) as RpcAnswer,
    page: async (id) => await client.from("notebook_material_recognition_pages").select("*").eq("id", id).maybeSingle() as RpcAnswer,
    job: (user, id) => client.from("notebook_material_recognition_jobs").select("*").eq("user_id", user).eq("id", id).maybeSingle() as unknown as Promise<RpcAnswer>,
    pages: (user, job) => client.from("notebook_material_recognition_pages").select("*").eq("user_id", user).eq("job_id", job).order("page_number") as unknown as Promise<RpcAnswer>,
    pagesForJobs: async (user, material, ids) => ids.length ? await client.from("notebook_material_recognition_pages")
      .select("*").eq("user_id", user).eq("material_id", material).in("job_id", ids).order("page_number") as RpcAnswer : { data: [], error: null },
    jobs: (user, material) => client.from("notebook_material_recognition_jobs").select("*").eq("user_id", user).eq("material_id", material).order("created_at", { ascending: false }).limit(100) as unknown as Promise<RpcAnswer>,
    activeJobIds: (user, material) => client.from("notebook_material_recognition_pages").select("job_id").eq("user_id", user).eq("material_id", material)
      .not("approved_at", "is", null).in("status", ["unknown", "running", "queued", "provider_completed", "pending_upload"]).limit(LIMIT) as unknown as Promise<RpcAnswer>,
    readyPagesAsset: (user, material, key) => client.from("notebook_material_assets").select("object_key,sha256,byte_size,status")
      .eq("user_id", user).eq("material_id", material).eq("object_key", key).eq("part", "pages").eq("status", "ready").maybeSingle() as unknown as Promise<RpcAnswer>,
    headings: (user, material) => client.from("notebook_material_recognition_pages").select("page_number,title")
      .eq("user_id", user).eq("material_id", material).in("billing_status", ["settled", "not_required"]).is("failure_kind", null).not("title", "is", null) as unknown as Promise<RpcAnswer>,
  };
}

export function createD1RecognitionStore(db: D1DatabaseLike, client: SupabaseClient, options: { now?: () => Date } = {}): RecognitionStore {
  const sql = (query: string, ...args: unknown[]): D1PreparedStatementLike => db.prepare(query).bind(...args);
  const nowMs = () => (options.now?.() ?? new Date()).getTime();
  const at = () => formatMicros(BigInt(nowMs()) * 1000n);
  const ok = (data: any): RpcAnswer => ({ data, error: null });
  const fail = (error: unknown): RpcAnswer => ({ data: null, error: { message: String((error as Error)?.message ?? error) } });
  const normalized = (row: Row | null, kind: "job" | "page"): Row | null => {
    if (!row) return null;
    const result = { ...row };
    for (const key of kind === "job" ? ["selected_pages", "pricing", "billing_policy"] : ["token_reservation", "provider_usage"]) {
      if (typeof result[key] === "string") result[key] = JSON.parse(result[key]);
    }
    if (kind === "page") result.billing_skipped = result.billing_skipped === 1 || result.billing_skipped === true;
    return result;
  };
  const job = async (user: string, id: string) => normalized(await sql(D1_RECOGNITION_SQL.job, user, id).first<Row>(), "job");
  const page = async (id: string) => normalized(await sql(D1_RECOGNITION_SQL.page, id).first<Row>(), "page");
  const pages = async (user: string, id: string) => (await sql(D1_RECOGNITION_SQL.pages, user, id).all<Row>()).results.map(row => normalized(row, "page"));
  const materialStore = selectMaterialStore({ STUDY_RECORDS_STORE: "d1", STUDY_DB: db }, client);
  const facts = supabaseMaterialAccountFacts(client);
  const readMaterial = async (user: string, id: string) => {
    const answer = await materialStore.ownedMaterial(user, id);
    if (answer.error) throw new Error(String(answer.error.message));
    if (!answer.data) return null;
    const version = await sql("SELECT revision FROM notebook_materials WHERE user_id=?1 AND id=?2", user, id).first<{ revision: number }>();
    return { ...(answer.data as Row), revision: version?.revision } as Row;
  };
  const fenced = async (user: string) => Boolean(await sql(D1_RECOGNITION_SQL.fenced, user).first());
  const writable = async (user: string) => !await fenced(user) && await facts.canWrite(user);
  const policy = async (user: string): Promise<Row> => {
    const { data, error } = await client.rpc("notebook_material_recognition_billing_policy", { p_user_id: user });
    if (error) throw error;
    return data as Row;
  };
  const validBook = async (user: string, material: Row) => Boolean(await sql(`SELECT 1 FROM study_records WHERE user_id = ?1 AND record_type = 'notebook'
    AND local_id = ?2 AND deleted_at IS NULL AND json_extract(payload,'$.id') = local_id`, user, material.notebook_id).first());
  const owner = async (args: Row, statuses: string[]) => {
    const current = await page(args.p_page_id ?? args.p_job_id);
    if (!current || current.attempt_count !== args.p_execution_attempt || !statuses.includes(current.status)) return null;
    return current;
  };
  const pageUpdate = async (query: string, args: unknown[], user: string, id: string) => {
    await db.batch([sql(query, ...args), sql(D1_RECOGNITION_SQL.guard)]);
    return page(id);
  };
  const billingRead = async (current: Row, key = current.reservation_key): Promise<Row | null> => {
    if (!key) return null;
    const { data, error } = await client.rpc("scan_billing_read", { p_user_id: current.user_id, p_reservation_key: key });
    if (error) throw error;
    return data as Row | null;
  };
  const billingProjection = async (current: Row, receipt: Row): Promise<Row> => {
    const status = String(receipt.status ?? "none");
    if (!["reserved", "provider_started", "provider_completed", "settled", "released", "over_budget"].includes(status)) return current;
    const result = await pageUpdate(`UPDATE notebook_material_recognition_pages SET billing_status = ?1, charged_credits = ?2,
      token_reservation = json_set(coalesce(token_reservation,'{}'),'$.status',?1), updated_at = ?3
      WHERE user_id = ?4 AND id = ?5 AND reservation_key = ?6 AND call_generation = ?7 AND attempt_count = ?8`,
    [status, receipt.charged_credits ?? 0, at(), current.user_id, current.id, current.reservation_key, current.call_generation, current.attempt_count], current.user_id, current.id);
    return result!;
  };
  const receiptGuard = (current: Row, m: Row) => [
    sql(D1_MATERIAL_SQL.bookGuard, current.user_id, m.notebook_id),
    sql(D1_MATERIAL_SQL.materialGuard, current.user_id, m.id, m.revision),
    sql(`INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE NOT EXISTS
      (SELECT 1 FROM notebook_material_recognition_pages WHERE user_id=?1 AND id=?2 AND attempt_count=?3
        AND status='provider_completed' AND provider_completed_at IS NOT NULL AND recognized_text IS NOT NULL
        AND failure_kind IS NULL AND billing_status IN ('settled','not_required')
        AND (billing_status<>'not_required' OR billing_skipped=1))`, current.user_id, current.id, current.attempt_count),
    sql(`INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE EXISTS
      (SELECT 1 FROM study_domain_account_fences WHERE user_id=?1)`, current.user_id),
  ];
  const rpc = async (name: string, p: Row): Promise<RpcAnswer> => {
    try {
      switch (name) {
        case "notebook_material_recognition_billing_policy": return ok(await policy(p.p_user_id));
        case "notebook_material_recognition_valid_pages": {
          const list = p.p_pages;
          return ok(Array.isArray(list) && list.length >= 1 && list.length <= LIMIT && list.every((n: unknown) => Number.isInteger(n) && Number(n) >= 1 && Number(n) <= LIMIT) && new Set(list).size === list.length);
        }
        case "create_notebook_material_recognition_estimate": {
          const user = p.p_user_id, m = await readMaterial(user, p.p_material_id), selected = p.p_pages;
          if (!await writable(user)) return ok({ ok: false, reason: "locked" });
          if (!m || !await validBook(user, m)) return ok({ ok: false, reason: "missing" });
          if (m.status === "deleting") return ok({ ok: false, reason: "conflict" });
          if (!Array.isArray(selected) || selected.length < 1 || selected.length > LIMIT || new Set(selected).size !== selected.length
            || selected.some((n: unknown) => !Number.isInteger(n) || Number(n) < 1 || Number(n) > Number(m.page_count))
            || !HEX.test(p.p_expected_pages_sha256) || !HEX.test(p.p_approval_hash)
            || !["pdf", "image"].includes(m.kind) || !m.pages_key?.endsWith(p.p_expected_pages_sha256)
            || !Number.isInteger(p.p_per_page_credits) || p.p_per_page_credits < 0
            || p.p_estimated_credits !== selected.length * p.p_per_page_credits
            || !Number.isInteger(p.p_max_tokens) || p.p_max_tokens < 1 || p.p_max_tokens > 16000
            || !Number.isFinite(Date.parse(p.p_expires_at)) || Date.parse(p.p_expires_at) <= nowMs()
            || Date.parse(p.p_expires_at) > nowMs() + 30 * 60_000
            || !p.p_pricing || typeof p.p_pricing !== "object" || Array.isArray(p.p_pricing)
            || !["deepseek", "qwen"].includes(p.p_pricing?.provider)
            || typeof p.p_pricing.model !== "string" || p.p_pricing.model.length < 1 || p.p_pricing.model.length > 200
            || !p.p_pricing.rates || typeof p.p_pricing.rates !== "object" || Array.isArray(p.p_pricing.rates))
            return ok({ ok: false, reason: "invalid" });
          const quote = await policy(user);
          if (!quote.ok) return ok(quote);
          if (!quote.billingSkipped && p.p_per_page_credits === 0) return ok({ ok: false, reason: "billing_policy_changed" });
          const old = await job(user, p.p_job_id);
          if (old) {
            const same = old.user_id === user && old.material_id === m.id
              && canonicalJson(old.selected_pages) === canonicalJson([...selected].sort((a, b) => a - b))
              && old.expected_pages_sha256 === p.p_expected_pages_sha256 && old.approval_hash === p.p_approval_hash
              && old.estimated_credits === selected.length * (quote.billingSkipped ? 0 : p.p_per_page_credits)
              && old.per_page_credits === (quote.billingSkipped ? 0 : p.p_per_page_credits)
              && canonicalJson(old.pricing) === canonicalJson(p.p_pricing) && canonicalJson(old.billing_policy) === canonicalJson(quote)
              && old.max_tokens === p.p_max_tokens && old.expires_at === canonicalTimestamp(p.p_expires_at);
            return ok(same ? { ok: true, job: old } : { ok: false, reason: "conflict" });
          }
          const conflict = await sql(`SELECT 1 FROM notebook_material_recognition_pages WHERE user_id=?1 AND material_id=?2
            AND page_number IN (SELECT value FROM json_each(?3)) AND
            ((approved_at IS NOT NULL AND status IN ('pending_upload','queued','running','provider_completed','succeeded','unknown'))
              OR (status='failed' AND billing_status NOT IN ('settled','released','not_required','over_budget'))) LIMIT 1`,
          user, m.id, JSON.stringify(selected)).first();
          if (conflict) return ok({ ok: false, reason: "conflict" });
          const now = at(), sorted = [...selected].sort((a, b) => a - b), quotePer = quote.billingSkipped ? 0 : p.p_per_page_credits;
          const statements = [sql(D1_MATERIAL_SQL.bookGuard, user, m.notebook_id),
          sql(`INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE NOT EXISTS
            (SELECT 1 FROM notebook_materials WHERE user_id=?1 AND id=?2 AND revision=?3 AND deleted_at IS NULL
              AND status<>'deleting' AND kind IN ('pdf','image') AND substr(pages_key,-64)=?4)`,
            user, m.id, m.revision, p.p_expected_pages_sha256),
          sql(`INSERT INTO notebook_material_recognition_jobs
            (id,user_id,material_id,selected_pages,expected_pages_sha256,approval_hash,expires_at,estimated_credits,per_page_credits,pricing,billing_policy,max_tokens,created_at,updated_at)
            SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?13 WHERE NOT EXISTS
            (SELECT 1 FROM study_domain_account_fences WHERE user_id=?2)`, p.p_job_id, user, m.id, JSON.stringify(sorted), p.p_expected_pages_sha256,
          p.p_approval_hash, canonicalTimestamp(p.p_expires_at), sorted.length * quotePer, quotePer, canonicalJson(p.p_pricing), canonicalJson(quote), p.p_max_tokens, now),
          sql(D1_RECOGNITION_SQL.guard)];
          for (const n of sorted) statements.push(sql(`INSERT INTO notebook_material_recognition_pages
            (id,user_id,job_id,material_id,page_number,created_at,updated_at)
            VALUES (?1,?2,?3,?4,?5,?6,?6)`, crypto.randomUUID(), user, p.p_job_id, m.id, n, now));
          await db.batch(statements);
          return ok({ ok: true, job: await job(user, p.p_job_id) });
        }
        case "approve_notebook_material_recognition": {
          const current = await job(p.p_user_id, p.p_job_id);
          if (!current) return ok({ ok: false, reason: "missing" });
          if (p.p_consent !== true || p.p_approval_hash !== current.approval_hash) return ok({ ok: false, reason: "invalid" });
          if (!await writable(p.p_user_id)) return ok({ ok: false, reason: "locked" });
          const quote = await policy(p.p_user_id);
          if (!quote.ok) return ok(quote);
          if (current.per_page_credits === 0 && !quote.billingSkipped) return ok({ ok: false, reason: "billing_policy_changed" });
          if (current.user_approved_at) return ok({ ok: true, job: current, pages: await pages(p.p_user_id, p.p_job_id) });
          if (Date.parse(current.expires_at) <= nowMs()) return ok({ ok: false, reason: "expired" });
          const m = await readMaterial(p.p_user_id, current.material_id);
          if (!m || !await validBook(p.p_user_id, m)) return ok({ ok: false, reason: "missing" });
          if (m.status === "deleting" || !m.pages_key?.endsWith(current.expected_pages_sha256)) return ok({ ok: false, reason: "conflict" });
          const now = at();
          await db.batch([sql(D1_MATERIAL_SQL.bookGuard, p.p_user_id, m.notebook_id),
            sql(`INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE NOT EXISTS
            (SELECT 1 FROM notebook_materials WHERE user_id=?1 AND id=?2 AND revision=?3 AND deleted_at IS NULL
              AND status<>'deleting' AND substr(pages_key,-64)=?4)`,
            p.p_user_id, m.id, m.revision, current.expected_pages_sha256),
            sql(`UPDATE notebook_material_recognition_jobs SET user_approved_at=?1,updated_at=?1
              WHERE user_id=?2 AND id=?3 AND user_approved_at IS NULL AND expires_at>?1
              AND NOT EXISTS(SELECT 1 FROM study_domain_account_fences WHERE user_id=?2)`, now, p.p_user_id, p.p_job_id),
            sql(D1_RECOGNITION_SQL.guard),
            sql("UPDATE notebook_material_recognition_pages SET approved_at=?1,updated_at=?1 WHERE user_id=?2 AND job_id=?3", now, p.p_user_id, p.p_job_id)]);
          return ok({ ok: true, job: await job(p.p_user_id, p.p_job_id), pages: await pages(p.p_user_id, p.p_job_id) });
        }
        case "attach_notebook_material_recognition_source": {
          const current = await job(p.p_user_id, p.p_job_id);
          if (!current) return ok({ ok: false, reason: "missing" });
          if (!current.user_approved_at) return ok({ ok: false, reason: "approval_required" });
          if (!await writable(p.p_user_id)) return ok({ ok: false, reason: "locked" });
          const m = await readMaterial(p.p_user_id, current.material_id);
          if (!m || !await validBook(p.p_user_id, m)) return ok({ ok: false, reason: "missing" });
          const scan = (await pages(p.p_user_id, p.p_job_id)).find(row => row?.page_number === p.p_page_number);
          if (!scan) return ok({ ok: false, reason: "missing" });
          const expected = `${p.p_user_id}/materials/${m.id}/scan-${p.p_page_number}/${p.p_sha256}`;
          if (!HEX.test(p.p_sha256) || p.p_source_key !== expected || !Number.isInteger(p.p_byte_size) || p.p_byte_size < 1 || p.p_byte_size > 921600
            || !await sql(`SELECT 1 FROM notebook_material_assets WHERE user_id=?1 AND material_id=?2 AND object_key=?3
              AND part=?4 AND sha256=?5 AND byte_size=?6 AND status='ready'`, p.p_user_id, m.id, expected, `scan-${p.p_page_number}`, p.p_sha256, p.p_byte_size).first())
            return ok({ ok: false, reason: "invalid" });
          if (scan.source_key) return ok(scan.source_key === expected && scan.source_byte_size === p.p_byte_size
            ? { ok: true, page: scan } : { ok: false, reason: "conflict" });
          if (scan.status !== "pending_upload") return ok({ ok: false, reason: "conflict" });
          await db.batch([sql(D1_MATERIAL_SQL.bookGuard, p.p_user_id, m.notebook_id),
            sql(`INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE NOT EXISTS
            (SELECT 1 FROM notebook_materials WHERE user_id=?1 AND id=?2 AND revision=?3 AND deleted_at IS NULL AND status<>'deleting')`,
            p.p_user_id, m.id, m.revision),
            sql(`INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE NOT EXISTS
              (SELECT 1 FROM notebook_material_assets WHERE user_id=?1 AND material_id=?2 AND object_key=?3
                AND part=?4 AND sha256=?5 AND byte_size=?6 AND status='ready')`,
            p.p_user_id, m.id, expected, `scan-${p.p_page_number}`, p.p_sha256, p.p_byte_size),
            sql(`UPDATE notebook_material_recognition_pages SET source_key=?1,source_sha256=?2,source_byte_size=?3,
            status='queued',updated_at=?4 WHERE user_id=?5 AND id=?6 AND source_key IS NULL AND status='pending_upload'
            AND NOT EXISTS(SELECT 1 FROM study_domain_account_fences WHERE user_id=?5)`,
            expected, p.p_sha256, p.p_byte_size, at(), p.p_user_id, scan.id),
            sql(D1_RECOGNITION_SQL.guard)]);
          const saved = await page(scan.id);
          return ok({ ok: true, page: saved });
        }
        case "lease_notebook_material_recognition_dispatch": {
          const current = await page(p.p_page_id), before = canonicalTimestamp(p.p_before);
          if (!current || !current.approved_at || !["queued", "provider_completed"].includes(current.status)
            || current.updated_at > before || current.last_dispatched_at && Date.parse(current.last_dispatched_at) > nowMs() - 30_000
            || current.status === "provider_completed" && Date.parse(current.last_heartbeat_at || current.updated_at) > nowMs() - 900_000) return ok(null);
          const saved = await pageUpdate(`UPDATE notebook_material_recognition_pages SET last_dispatched_at=?1,dispatch_attempt_count=dispatch_attempt_count+1
            WHERE user_id=?2 AND id=?3 AND dispatch_attempt_count=?4 AND status IN ('queued','provider_completed')`,
          [at(), current.user_id, current.id, current.dispatch_attempt_count], current.user_id, current.id);
          return ok(saved);
        }
        case "claim_notebook_material_recognition_page": {
          const current = await page(p.p_page_id);
          if (!current?.approved_at || terminal.has(current.status) || current.status === "unknown") return ok(null);
          if (!["queued", "running", "provider_completed"].includes(current.status)) return ok(null);
          if (current.status !== "queued" && Date.parse(current.last_heartbeat_at || current.updated_at) > nowMs() - 900_000) return ok(null);
          if (current.provider_started_at && !current.provider_completed_at) {
            await sql(`UPDATE notebook_material_recognition_pages SET status='unknown',failure_kind='provider_outcome_unknown',updated_at=?1
              WHERE user_id=?2 AND id=?3 AND attempt_count=?4`, at(), current.user_id, current.id, current.attempt_count).run();
            return ok(null);
          }
          const saved = await pageUpdate(`UPDATE notebook_material_recognition_pages SET status=?1,attempt_count=attempt_count+1,
            last_heartbeat_at=?2,updated_at=?2 WHERE user_id=?3 AND id=?4 AND attempt_count=?5
            AND status=?6`, [current.provider_completed_at ? "provider_completed" : "running", at(), current.user_id,
            current.id, current.attempt_count, current.status], current.user_id, current.id);
          return ok(saved);
        }
        case "reserve_notebook_material_recognition_usage": {
          const current = await owner(p, ["running"]);
          if (!current) return ok({ ok: false, reason: "execution_lost" });
          if (current.provider_started_at || current.provider_completed_at) return ok({ ok: false, reason: "provider_already_started" });
          const quote = await job(current.user_id, current.job_id), m = await readMaterial(current.user_id, current.material_id);
          if (!quote?.user_approved_at || !current.approved_at) return ok({ ok: false, reason: "approval_required" });
          if (!m || m.status === "deleting" || !await validBook(current.user_id, m)) return ok({ ok: false, reason: "missing" });
          if (!await writable(current.user_id)) return ok({ ok: false, reason: "locked" });
          if (canonicalJson(p.p_pricing) !== canonicalJson(quote.pricing) || p.p_max_tokens !== quote.max_tokens
            || !Number.isInteger(p.p_estimate?.reservedCredits)) return ok({ ok: false, reason: "invalid" });
          const key = `scan:${current.id}:${current.call_generation}`;
          const rule = await policy(current.user_id);
          if (!rule.ok) return ok(rule);
          if (rule.billingSkipped) {
            // A pre-existing paid reservation must be released by its original key first.
            const old = await billingRead(current, key);
            if (old?.status === "provider_started" || old?.status === "provider_completed") return ok({ ok: false, reason: "provider_outcome_unknown" });
            if (old?.status === "reserved") {
              const released = await client.rpc("scan_billing_release", { p_user_id: current.user_id, p_reservation_key: key,
                p_release_reason: "billing_skipped_before_provider" });
              if (released.error || released.data?.status !== "released") return ok({ ok: false, reason: "reservation_not_active" });
            }
            const cache = { reservationKey: key, reservedCredits: 0, usedTopup: false, pricing: quote.pricing,
              estimate: p.p_estimate, maxTokens: quote.max_tokens, usageRow: null, status: "billing_skipped", billingSkipped: true, billingPolicy: rule };
            const saved = await pageUpdate(`UPDATE notebook_material_recognition_pages SET reservation_key=?1,token_reservation=?2,
              billing_skipped=1,billing_status='not_required',reserved_credits=0,charged_credits=0,last_heartbeat_at=?3,updated_at=?3
              WHERE user_id=?4 AND id=?5 AND attempt_count=?6 AND status='running' AND provider_started_at IS NULL`,
            [key, canonicalJson(cache), at(), current.user_id, current.id, current.attempt_count], current.user_id, current.id);
            return ok({ ok: true, page: saved });
          }
          if (quote.per_page_credits === 0 || current.billing_skipped) return ok({ ok: false, reason: "billing_policy_changed" });
          if (p.p_estimate.reservedCredits !== quote.per_page_credits) return ok({ ok: false, reason: "estimate_changed" });
          let receipt = await billingRead(current, key);
          if (receipt?.status === "provider_started" && !current.provider_started_at) {
            await sql(`UPDATE notebook_material_recognition_pages SET status='unknown',failure_kind='provider_outcome_unknown',
              reservation_key=?1,billing_status='provider_started',updated_at=?2 WHERE user_id=?3 AND id=?4 AND attempt_count=?5
              AND provider_started_at IS NULL`, key, at(), current.user_id, current.id, current.attempt_count).run();
            return ok({ ok: false, reason: "provider_outcome_unknown" });
          }
          if (receipt && ["provider_completed", "settled", "over_budget"].includes(receipt.status) && !current.provider_completed_at)
            return ok({ ok: false, reason: "provider_outcome_unknown" });
          if (current.token_reservation) return ok({ ok: true, page: current });
          if (receipt?.status === "released") return ok({ ok: false, reason: "reservation_not_active" });
          let billed: Row | null = receipt?.reserve_result ?? null;
          if (!receipt) {
            const args = { p_user_id: current.user_id, p_page_id: current.id, p_call_generation: current.call_generation,
              p_reserved_credits: quote.per_page_credits, p_provider: quote.pricing.provider, p_provider_model: quote.pricing.model,
              p_price_hash: await contentHash(canonicalJson(quote.pricing)) };
            const answer = await client.rpc("scan_billing_reserve", args);
            if (answer.error) {
              receipt = await billingRead(current, key);
              if (!receipt) return ok({ ok: false, reason: "reservation_unknown" });
              billed = receipt.reserve_result;
            } else billed = answer.data as Row;
          }
          if (!billed) return ok({ ok: false, reason: "reservation_unknown" });
          if (billed.ok !== true) {
            const failed = await pageUpdate(`UPDATE notebook_material_recognition_pages SET status='failed',billing_status='not_required',
              failure_kind=?1,last_heartbeat_at=?2,updated_at=?2 WHERE user_id=?3 AND id=?4 AND attempt_count=?5
              AND provider_started_at IS NULL`, [String(billed.reason || "reservation_failed").slice(0, 100), at(), current.user_id,
              current.id, current.attempt_count], current.user_id, current.id);
            return ok({ ok: false, reason: billed.reason || "reservation_failed", page: failed, usageRow: billed });
          }
          const cache = { reservationKey: key, reservedCredits: billed.reserved_credits, usedTopup: billed.used_topup,
            pricing: quote.pricing, estimate: p.p_estimate, maxTokens: quote.max_tokens, usageRow: billed, status: "reserved",
            billingSkipped: false, billingPolicy: rule };
          const saved = await pageUpdate(`UPDATE notebook_material_recognition_pages SET reservation_key=?1,token_reservation=?2,
            billing_status='reserved',reserved_credits=?3,last_heartbeat_at=?4,updated_at=?4
            WHERE user_id=?5 AND id=?6 AND attempt_count=?7 AND status='running' AND provider_started_at IS NULL`,
          [key, canonicalJson(cache), billed.reserved_credits, at(), current.user_id, current.id, current.attempt_count], current.user_id, current.id);
          return ok({ ok: true, page: saved });
        }
        case "authorize_notebook_material_recognition_provider": {
          const current = await owner(p, ["running"]);
          if (!current || current.provider_started_at || current.provider_completed_at || !current.token_reservation
            || !current.approved_at || current.reservation_key !== `scan:${current.id}:${current.call_generation}`) return ok(false);
          const quote = await job(current.user_id, current.job_id), m = await readMaterial(current.user_id, current.material_id);
          if (!quote?.user_approved_at || !m || m.status === "deleting" || !await validBook(current.user_id, m)
            || !await writable(current.user_id)) return ok(false);
          const rule = await policy(current.user_id);
          if (!rule.ok || quote.per_page_credits === 0 && !rule.billingSkipped) return ok(false);
          let free = current.billing_skipped === true;
          if (rule.billingSkipped && !free) {
            const receipt = await billingRead(current);
            if (receipt?.status !== "reserved" && receipt?.status !== "released") return ok(false);
            if (receipt.status === "reserved") {
              const released = await client.rpc("scan_billing_release", { p_user_id: current.user_id,
                p_reservation_key: current.reservation_key, p_release_reason: "billing_skipped_before_provider" });
              if (released.error) {
                const after = await billingRead(current);
                if (after?.status !== "released") return ok(false);
              } else if (released.data?.status !== "released") return ok(false);
            }
            free = true;
          }
          if (!free) {
            let billed: Row | null = null;
            try {
              const answer = await client.rpc("scan_billing_mark_started", { p_user_id: current.user_id, p_reservation_key: current.reservation_key });
              if (answer.error) throw answer.error;
              billed = answer.data as Row;
            } catch {
              const receipt = await billingRead(current);
              if (receipt?.status === "provider_started") {
                await sql(`UPDATE notebook_material_recognition_pages SET status='unknown',failure_kind='provider_outcome_unknown',
                  billing_status='provider_started',updated_at=?1 WHERE user_id=?2 AND id=?3 AND attempt_count=?4
                  AND provider_started_at IS NULL`, at(), current.user_id, current.id, current.attempt_count).run();
              }
              return ok(false);
            }
            if (!billed?.ok || billed.status !== "provider_started") return ok(false);
          }
          // This is the only successful grant of provider permission. A lost CAS
          // response is treated as unknown by the caller and never retried.
          const stamp = at();
          const result = await sql(`UPDATE notebook_material_recognition_pages AS p SET provider_started_at=?1,
            billing_skipped=?2,billing_status=?3,reserved_credits=CASE WHEN ?2=1 THEN 0 ELSE reserved_credits END,
            token_reservation=json_set(token_reservation,'$.status',?4,'$.billingSkipped',json(?5)),last_heartbeat_at=?1,updated_at=?1
            WHERE p.user_id=?6 AND p.id=?7 AND p.attempt_count=?8 AND p.status='running' AND p.provider_started_at IS NULL
              AND p.provider_completed_at IS NULL AND p.reservation_key=?9 AND p.approved_at IS NOT NULL
              AND NOT EXISTS(SELECT 1 FROM study_domain_account_fences WHERE user_id=?6)
              AND EXISTS(SELECT 1 FROM notebook_material_recognition_jobs j WHERE j.id=p.job_id AND j.user_id=p.user_id
                AND j.material_id=p.material_id AND j.user_approved_at IS NOT NULL)
              AND EXISTS(SELECT 1 FROM notebook_materials m JOIN study_records b ON b.user_id=m.user_id AND b.record_type='notebook'
                AND b.local_id=m.notebook_id AND b.deleted_at IS NULL AND json_extract(b.payload,'$.id')=b.local_id
                WHERE m.id=p.material_id AND m.user_id=p.user_id AND m.revision=?10 AND m.deleted_at IS NULL
                  AND m.status<>'deleting' AND substr(m.pages_key,-64)=?11)`, stamp,
          free ? 1 : 0, free ? "not_required" : "provider_started", free ? "billing_skipped" : "provider_started",
          free ? "true" : "false", current.user_id, current.id, current.attempt_count, current.reservation_key,
          m.revision, quote.expected_pages_sha256).run();
          if (result.meta?.changes === 1) return ok(true);
          if (!free) await sql(`UPDATE notebook_material_recognition_pages SET status='unknown',failure_kind='provider_outcome_unknown',
            billing_status='provider_started',updated_at=?1 WHERE user_id=?2 AND id=?3 AND reservation_key=?4
            AND provider_completed_at IS NULL`, at(), current.user_id, current.id, current.reservation_key).run();
          return ok(false);
        }
        case "persist_notebook_material_recognition_result": {
          const current = await owner(p, ["running", "unknown", "provider_completed"]);
          if (!current?.provider_started_at) return ok(null);
          if (current.provider_completed_at) return ok(current);
          if (String(p.p_text ?? "").length > 30000 || String(p.p_title ?? "").length > 120
            || String(p.p_provider_request_id ?? "").length > 200 || p.p_text === null && !p.p_failure_kind) return ok(null);
          const saved = await pageUpdate(`UPDATE notebook_material_recognition_pages SET status='provider_completed',
            recognized_text=?1,title=?2,provider_usage=?3,provider_completed_at=?4,finish_reason=?5,
            provider_request_id=?6,failure_kind=?7,last_heartbeat_at=?4,updated_at=?4
            WHERE user_id=?8 AND id=?9 AND attempt_count=?10 AND provider_started_at IS NOT NULL AND provider_completed_at IS NULL`,
          [p.p_failure_kind ? null : p.p_text, p.p_title, p.p_provider_usage === null ? null : canonicalJson(p.p_provider_usage),
            at(), p.p_finish_reason, p.p_provider_request_id, p.p_failure_kind, current.user_id, current.id, current.attempt_count],
          current.user_id, current.id);
          return ok(saved);
        }
        case "record_notebook_material_recognition_usage_if_owner":
        case "settle_notebook_material_recognition_usage_if_owner": {
          const current = await owner(p, ["provider_completed"]);
          if (!current || current.user_id !== p.p_target_user_id || !current.provider_completed_at || !current.provider_started_at
            || current.billing_skipped || current.reservation_key !== p.p_reservation_key
            || current.reservation_key !== `scan:${current.id}:${current.call_generation}`) return ok(null);
          const recording = name.startsWith("record_");
          if (!recording && !["provider_completed", "settled", "over_budget"].includes(current.billing_status)) {
            const previous = await billingRead(current);
            if (!previous || !["provider_completed", "settled", "over_budget"].includes(previous.status)) return ok(null);
          }
          const billingName = recording ? "scan_billing_record" : "scan_billing_settle";
          const args: Row = { p_user_id: current.user_id, p_reservation_key: current.reservation_key,
            p_input_tokens: p.p_input_tokens, p_output_tokens: p.p_output_tokens,
            p_reasoning_tokens: p.p_reasoning_tokens, p_image_tokens: p.p_image_tokens,
            p_provider_usage_available: p.p_provider_usage_available, p_image_tokens_reported: p.p_image_tokens_reported };
          args[recording ? "p_calculated_credits" : "p_charged_credits"] = p[recording ? "p_calculated_credits" : "p_charged_credits"];
          const answer = await client.rpc(billingName, args);
          if (answer.error) throw answer.error;
          const receipt = await billingRead(current);
          if (receipt) await billingProjection(current, receipt);
          return ok(answer.data);
        }
        case "release_notebook_material_recognition_usage_if_owner": {
          const current = await owner(p, ["pending_upload", "queued", "running", "failed"]);
          if (!current || current.user_id !== p.p_target_user_id || current.provider_started_at || current.provider_completed_at
            || current.billing_skipped || current.reservation_key !== p.p_reservation_key) return ok(null);
          const receipt = await billingRead(current);
          if (!receipt) return ok(null);
          if (receipt.status === "released") {
            await billingProjection(current, receipt);
            return ok({ ok: true, status: "released", reservation_key: current.reservation_key });
          }
          if (receipt.status !== "reserved") return ok(null);
          const answer = await client.rpc("scan_billing_release", { p_user_id: current.user_id, p_reservation_key: current.reservation_key,
            p_release_reason: p.p_release_reason || "provider_error" });
          if (answer.error) throw answer.error;
          const after = await billingRead(current);
          if (after) await billingProjection(current, after);
          return ok(answer.data);
        }
        case "finalize_notebook_material_recognition_page": {
          const current = await owner(p, ["running", "provider_completed", "failed", "succeeded"]);
          if (!current) return ok(null);
          if (terminal.has(current.status)) return ok(current);
          if (current.billing_status === "over_budget" || !current.recognized_text && current.failure_kind
            && ["settled", "released", "not_required"].includes(current.billing_status)) {
            return ok(await pageUpdate(`UPDATE notebook_material_recognition_pages SET status='failed',recognized_text=NULL,
              provider_usage=NULL,last_heartbeat_at=?1,updated_at=?1 WHERE user_id=?2 AND id=?3 AND attempt_count=?4`,
            [at(), current.user_id, current.id, current.attempt_count], current.user_id, current.id));
          }
          if (!current.provider_completed_at || !current.recognized_text || current.failure_kind
            || !["settled", "not_required"].includes(current.billing_status)
            || current.billing_status === "not_required" && !current.billing_skipped
            || !HEX.test(p.p_published_pages_sha256)) return ok(null);
          const m = await readMaterial(current.user_id, current.material_id);
          if (!m || m.status === "deleting" || !m.pages_key?.endsWith(p.p_published_pages_sha256)) return ok(null);
          return ok(await pageUpdate(`UPDATE notebook_material_recognition_pages SET status='succeeded',recognized_text=NULL,
            provider_usage=NULL,last_heartbeat_at=?1,updated_at=?1 WHERE user_id=?2 AND id=?3 AND attempt_count=?4
              AND status='provider_completed' AND billing_status IN ('settled','not_required')`,
          [at(), current.user_id, current.id, current.attempt_count], current.user_id, current.id));
        }
        case "defer_notebook_material_recognition_page": {
          const current = await owner(p, ["running", "provider_completed", "unknown"]);
          if (!current) return ok(null);
          const changed = current.provider_completed_at && ["settled", "not_required"].includes(current.billing_status)
            && p.p_failure_kind === "recognition_page_changed";
          const status = changed ? "failed" : current.provider_completed_at ? "provider_completed"
            : current.provider_started_at ? "unknown"
              : ["settled", "released", "over_budget", "not_required"].includes(current.billing_status) ? "failed"
                : !current.token_reservation && ["source_missing", "source_invalid", "provider_config_missing", "notebook_study_locked", "locked", "missing", "reservation_not_active"].includes(p.p_failure_kind)
                  ? "failed" : "queued";
          const stamp = at();
          return ok(await pageUpdate(`UPDATE notebook_material_recognition_pages SET status=?1,
            failure_kind=?2,billing_status=CASE WHEN ?3=1 THEN 'not_required' ELSE billing_status END,
            recognized_text=CASE WHEN ?4=1 THEN NULL ELSE recognized_text END,
            provider_usage=CASE WHEN ?4=1 THEN NULL ELSE provider_usage END,
            last_heartbeat_at=?5,updated_at=?6 WHERE user_id=?7 AND id=?8 AND attempt_count=?9`,
          [status, current.provider_completed_at && !changed ? current.failure_kind : String(p.p_failure_kind || "deferred").slice(0, 100),
            status === "failed" && !current.token_reservation && !current.provider_started_at ? 1 : 0, changed ? 1 : 0,
            status === "provider_completed" ? formatMicros(BigInt(nowMs() - 901_000) * 1000n) : stamp, stamp,
            current.user_id, current.id, current.attempt_count], current.user_id, current.id));
        }
        case "notebook_material_recognition_recovery_due": {
          const cutoff = canonicalTimestamp(p.p_before), stale = formatMicros(BigInt(nowMs() - 900_000) * 1000n);
          const limit = Math.max(1, Math.min(100, Number(p.p_limit) || 30));
          const rows = (await sql(`SELECT id,user_id,attempt_count,provider_started_at,provider_completed_at FROM notebook_material_recognition_pages
            WHERE status='running' AND coalesce(last_heartbeat_at,updated_at) < ?1 ORDER BY updated_at LIMIT ?2`,
          cutoff < stale ? cutoff : stale, limit).all<Row>()).results;
          for (const row of rows) await sql(`UPDATE notebook_material_recognition_pages SET status=?1,
            failure_kind=CASE WHEN ?2=1 THEN 'provider_outcome_unknown' ELSE failure_kind END,updated_at=?3
            WHERE user_id=?4 AND id=?5 AND attempt_count=?6 AND status='running'`,
          row.provider_completed_at ? "provider_completed" : row.provider_started_at ? "unknown" : "queued",
          row.provider_started_at && !row.provider_completed_at ? 1 : 0, at(), row.user_id, row.id, row.attempt_count).run();
          return ok((await sql(`SELECT ${PAGE_COLUMNS} FROM notebook_material_recognition_pages
            WHERE status IN ('queued','provider_completed') AND approved_at IS NOT NULL
              AND (status='queued' OR coalesce(last_heartbeat_at,updated_at) <= ?1)
              AND (last_dispatched_at IS NULL OR last_dispatched_at <= ?2)
            ORDER BY updated_at LIMIT ?3`, stale, formatMicros(BigInt(nowMs() - 30_000) * 1000n), limit)
            .all<Row>()).results.map(row => normalized(row, "page")));
        }
        case "reserve_notebook_material_recognition_pages_asset":
        case "finalize_notebook_material_recognition_pages_asset":
        case "claim_notebook_material_recognition_orphan_pages_asset": {
          const current = await owner(p, ["provider_completed"]);
          if (!current?.provider_completed_at || !current.approved_at || !current.recognized_text || current.failure_kind
            || !["settled", "not_required"].includes(current.billing_status)
            || current.billing_status === "not_required" && !current.billing_skipped)
            return ok({ ok: false, reason: "execution_lost" });
          // A paid receipt may finish after downgrade, but a ban/deletion wins.
          const restriction = await client.from("account_restrictions").select("banned,deleting").eq("user_id", current.user_id).maybeSingle();
          if (restriction.error) throw restriction.error;
          if (restriction.data?.banned || restriction.data?.deleting || await fenced(current.user_id)) return ok({ ok: false, reason: "locked" });
          const m = await readMaterial(current.user_id, current.material_id);
          if (!m || !await validBook(current.user_id, m)) return ok({ ok: false, reason: "missing" });
          if (m.status === "deleting" || !m.original_key) return ok({ ok: false, reason: "conflict" });
          if (name === "claim_notebook_material_recognition_orphan_pages_asset") {
            const stale = formatMicros(BigInt(nowMs() - 900_000) * 1000n);
            const asset = await sql(`SELECT object_key FROM notebook_material_assets WHERE user_id=?1 AND material_id=?2
              AND part='pages' AND status='pending' AND updated_at<=?3 AND object_key IS NOT ?4 AND object_key IS NOT ?5
              ORDER BY updated_at,object_key LIMIT 1`, current.user_id, m.id, stale, m.pages_key, m.original_key).first<Row>();
            if (!asset) return ok({ ok: true, objectKey: null });
            await db.batch([...receiptGuard(current, m), sql(`UPDATE notebook_material_assets SET status='deleting',updated_at=?1
              WHERE user_id=?2 AND material_id=?3 AND object_key=?4 AND status='pending'
                AND object_key IS NOT (SELECT pages_key FROM notebook_materials WHERE user_id=?2 AND id=?3)`,
              at(), current.user_id, m.id, asset.object_key), sql(D1_RECOGNITION_SQL.guard)]);
            return ok({ ok: true, objectKey: asset.object_key });
          }
          if (name === "reserve_notebook_material_recognition_pages_asset") {
            if (!HEX.test(p.p_sha256) || p.p_object_key !== `${current.user_id}/materials/${m.id}/pages/${p.p_sha256}`
              || !Number.isInteger(p.p_byte_size) || p.p_byte_size < 1 || p.p_byte_size > 9_437_184)
              return ok({ ok: false, reason: "invalid" });
            if (!m.pages_key?.endsWith(p.p_expected_pages_sha256) && m.pages_key !== p.p_object_key)
              return ok({ ok: false, reason: "conflict" });
            const existing = await sql(`SELECT * FROM notebook_material_assets WHERE user_id=?1 AND material_id=?2 AND object_key=?3`,
              current.user_id, m.id, p.p_object_key).first<Row>();
            if (existing) return ok(existing.sha256 === p.p_sha256 && existing.byte_size === p.p_byte_size && existing.status !== "deleting"
              ? { ok: true, status: existing.status } : { ok: false, reason: "conflict" });
            const stamp = at();
            const statements = [...receiptGuard(current, m), sql(`INSERT INTO notebook_material_assets(user_id,material_id,part,object_key,sha256,byte_size,status,created_at,updated_at)
              SELECT ?1,?2,'pages',?3,?4,?5,'pending',?6,?6 WHERE NOT EXISTS
              (SELECT 1 FROM notebook_material_assets WHERE user_id=?1 AND material_id=?2 AND part='pages' AND status='pending')
              AND (SELECT coalesce(sum(byte_size),0) FROM notebook_material_assets WHERE user_id=?1)+?5<=2147483648
              AND EXISTS(SELECT 1 FROM notebook_materials WHERE user_id=?1 AND id=?2 AND revision=?7
                AND substr(pages_key,-64)=?8)`,
            current.user_id, m.id, p.p_object_key, p.p_sha256, p.p_byte_size, stamp, m.revision, p.p_expected_pages_sha256), sql(D1_RECOGNITION_SQL.guard)];
            try { await db.batch(statements); } catch { return ok({ ok: false, reason: "conflict" }); }
            return ok({ ok: true, status: "pending" });
          }
          const asset = await sql(`SELECT * FROM notebook_material_assets WHERE user_id=?1 AND material_id=?2 AND object_key=?3 AND part='pages'`,
            current.user_id, m.id, p.p_object_key).first<Row>();
          if (!asset || asset.status === "deleting") return ok({ ok: false, reason: "missing" });
          if (asset.byte_size > 9_437_184 || p.p_object_key !== `${current.user_id}/materials/${m.id}/pages/${asset.sha256}`
            || !m.pages_key?.endsWith(p.p_expected_pages_sha256) && m.pages_key !== p.p_object_key
            || !["uploaded", "ready"].includes(p.p_status) || !Array.isArray(p.p_outline)
            || !Number.isInteger(p.p_text_tokens) || p.p_text_tokens < 0) return ok({ ok: false, reason: "invalid" });
          const old = m.pages_key, stamp = at();
          await db.batch([...receiptGuard(current, m), sql(`UPDATE notebook_materials SET pages_key=?1,status=?2,outline=?3,text_tokens=?4,updated_at=?5,revision=revision+1
              WHERE user_id=?6 AND id=?7 AND revision=?8 AND deleted_at IS NULL AND status<>'deleting'`,
            p.p_object_key, p.p_status, canonicalJson(p.p_outline), p.p_text_tokens, stamp, current.user_id, m.id, m.revision),
            sql(D1_RECOGNITION_SQL.guard),
            sql(`UPDATE notebook_material_assets SET status='ready',updated_at=?1 WHERE user_id=?2 AND material_id=?3 AND object_key=?4`,
              stamp, current.user_id, m.id, p.p_object_key)]);
          return ok({ ok: true, material: await readMaterial(current.user_id, m.id), obsoleteKey: old === p.p_object_key ? null : old });
        }
        default: return fail(`recognition_rpc_unimplemented:${name}`);
      }
    } catch (error) { return fail(error); }
  };
  return {
    rpc,
    page: async (id) => ok(await page(id)),
    job: async (user, id) => ok(await job(user, id)),
    pages: async (user, id) => ok(await pages(user, id)),
    pagesForJobs: async (user, material, ids) => ok(ids.length ? (await sql(`SELECT ${PAGE_COLUMNS} FROM notebook_material_recognition_pages
      WHERE user_id=?1 AND material_id=?2 AND job_id IN (SELECT value FROM json_each(?3)) ORDER BY page_number`,
      user, material, JSON.stringify(ids)).all<Row>()).results.map(row => normalized(row, "page")) : []),
    jobs: async (user, material) => ok((await sql(D1_RECOGNITION_SQL.jobs, user, material).all<Row>()).results.map(row => normalized(row, "job"))),
    activeJobIds: async (user, material) => ok((await sql(D1_RECOGNITION_SQL.activeJobs, user, material).all<Row>()).results),
    readyPagesAsset: async (user, material, key) => ok(await sql(D1_RECOGNITION_SQL.readyAsset, user, material, key).first()),
    headings: async (user, material) => ok((await sql(D1_RECOGNITION_SQL.headings, user, material).all<Row>()).results),
  };
}

export function selectRecognitionStore(env: Pick<CloudflareEnv, "STUDY_RECORDS_STORE" | "STUDY_DB">, client: SupabaseClient,
  options: { completion?: boolean } = {}): RecognitionStore {
  const mode = studyRecordsStoreMode(env);
  if (mode === "d1") {
    if (!env.STUDY_DB) throw new HttpError(503, cloudServerCopy.backupUnavailable, "study_records_store_unbound");
    return createD1RecognitionStore(env.STUDY_DB, client);
  }
  if (mode === "readonly") {
    const supabase = createSupabaseRecognitionStore(client);
    const d1 = env.STUDY_DB ? createD1RecognitionStore(env.STUDY_DB, client) : null;
    const source = async () => options.completion && await recognitionUsesD1(env) ? d1! : supabase;
    const read = <T extends keyof RecognitionStore>(method: T) => async (...args: any[]) => {
      const selected = await source();
      return (selected[method] as (...values: any[]) => Promise<RpcAnswer>)(...args);
    };
    return {
      page: read("page"), job: read("job"), pages: read("pages"), pagesForJobs: read("pagesForJobs"), jobs: read("jobs"),
      activeJobIds: read("activeJobIds"), readyPagesAsset: read("readyPagesAsset"), headings: read("headings"),
      rpc: async (name, args) => {
      const base = await source();
      if (name === "notebook_material_recognition_recovery_due") {
        if (base === d1) return { data: (await env.STUDY_DB!.prepare(`SELECT ${PAGE_COLUMNS} FROM notebook_material_recognition_pages
          WHERE status='provider_completed' AND approved_at IS NOT NULL AND updated_at < ?1
          ORDER BY updated_at LIMIT ?2`).bind(args.p_before, Math.max(1, Math.min(30, Number(args.p_limit) || 30))).all<Row>()).results,
          error: null };
        return await client.from("notebook_material_recognition_pages").select("*")
          .eq("status", "provider_completed").not("approved_at", "is", null).lt("updated_at", args.p_before)
          .order("updated_at").limit(Math.max(1, Math.min(30, Number(args.p_limit) || 30))) as RpcAnswer;
      }
      if (name === "lease_notebook_material_recognition_dispatch" || name === "claim_notebook_material_recognition_page") {
        const current = (await base.page(args.p_page_id)).data as Row | null;
        return current?.status === "provider_completed" ? base.rpc(name, args) : { data: null, error: null };
      }
      return readonlyAllowed.has(name) ? base.rpc(name, args)
        : { data: null, error: { message: "study_records_readonly" } };
    } };
  }
  if (mode !== "supabase") throw new HttpError(503, cloudServerCopy.backupUnavailable, "study_records_store_invalid");
  return createSupabaseRecognitionStore(client);
}
