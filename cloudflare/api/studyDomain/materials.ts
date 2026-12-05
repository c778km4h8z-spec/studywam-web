import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv, D1DatabaseLike, D1PreparedStatementLike } from "../types.ts";
import { HttpError } from "../backup/records.ts";
import { studyRecordsStoreMode } from "../backup/storeSelection.ts";
import { canonicalJson, canonicalTimestamp, formatMicros, timestampMicros } from "../backup/d1Encoding.ts";
import { cloudServerCopy } from "../../../shared/copy/serverCloud.ts";

/**
 * Notebook materials, their counted R2 objects, the retention marker and late-upload sweeps
 * (docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §1-§2, supabase_notebook_materials.sql; PR 2c).
 *
 * `rpc(name, params)` keeps the Supabase RPC contract one-to-one ({ data, error }, same names and parameters), so the
 * Worker code calls a store exactly where it called client.rpc. Supabase passes straight through; D1 runs each SQL
 * function as Worker code. Account facts (admin, plan, ban, deletion, Auth identity) stay in Supabase and are read
 * through MaterialAccountFacts; D1 never decides them.
 */

export type MaterialRpcName =
  | "notebook_material_can_write" | "notebook_material_refresh_retention" | "prepare_notebook_material"
  | "reserve_notebook_material_asset" | "finalize_notebook_material_asset" | "rollback_notebook_material_asset"
  | "claim_notebook_material_asset_cleanup" | "finish_notebook_material_asset_cleanup" | "notebook_material_quota"
  | "notebook_material_assets_cleanup_due" | "begin_notebook_material_delete" | "begin_notebook_material_banned_delete"
  | "finish_notebook_material_delete" | "begin_notebook_material_retention_delete" | "begin_notebook_material_tombstone_delete"
  | "begin_notebook_material_abandoned_delete" | "move_notebook_materials" | "notebook_material_retention_due"
  | "schedule_notebook_material_account_sweep" | "notebook_material_account_sweeps_due" | "finish_notebook_material_account_sweep"
  | "notebook_material_tombstone_cleanup_due" | "finish_notebook_material_tombstone_cleanup";
export type RpcAnswer = { data: any; error: any };

export interface MaterialStore {
  rpc(name: MaterialRpcName, params: Record<string, unknown>): Promise<RpcAnswer>;
  /** select * of one live material of the user. */
  ownedMaterial(userId: string, materialId: string): Promise<RpcAnswer>;
  /** The user's live materials of one notebook, oldest first. */
  listMaterials(userId: string, notebookId: string): Promise<RpcAnswer>;
  /** Up to `limit` ids of live materials, optionally only of these notebooks. */
  liveMaterialIds(userId: string, notebookIds: string[] | undefined, limit: number): Promise<RpcAnswer>;
  /** Maintenance: live materials being deleted, or pending since before `before` (all users). */
  unfinished(before: string, limit: number): Promise<RpcAnswer>;
}

export function createSupabaseMaterialStore(client: SupabaseClient): MaterialStore {
  return {
    rpc: async (name, params) => await client.rpc(name, params) as RpcAnswer,
    ownedMaterial: async (userId, materialId) => await client.from("notebook_materials").select("*").eq("user_id", userId).eq("id", materialId).is("deleted_at", null).maybeSingle() as RpcAnswer,
    listMaterials: async (userId, notebookId) => await client.from("notebook_materials").select("*").eq("user_id", userId).eq("notebook_id", notebookId)
      .is("deleted_at", null).order("created_at") as RpcAnswer,
    liveMaterialIds: async (userId, notebookIds, limit) => {
      let query = client.from("notebook_materials").select("id").eq("user_id", userId).is("deleted_at", null);
      if (notebookIds) query = query.in("notebook_id", notebookIds);
      return await query.limit(limit) as RpcAnswer;
    },
    unfinished: async (before, limit) => await client.from("notebook_materials").select("id,user_id,status,created_at")
      .is("deleted_at", null).or(`status.eq.deleting,and(status.eq.pending,updated_at.lt.${before})`).order("updated_at").limit(limit) as RpcAnswer,
  };
}

/** Supabase-owned facts the material functions read inside Postgres. On D1 the Worker reads them first. */
export interface MaterialAccountFacts {
  /** notebook_material_can_write: admin or Max / lifetime, and not banned or being deleted. */
  canWrite(userId: string): Promise<boolean>;
  /** begin_notebook_material_banned_delete's guard: banned, due, and not yet purged for this ban. */
  bannedPurgeDue(userId: string): Promise<boolean>;
  /** schedule_notebook_material_account_sweep's guard. */
  accountDeleting(userId: string): Promise<boolean>;
  /** Account sweeps only run for identities Auth no longer has. */
  authUserExists(userId: string): Promise<boolean>;
}

export function supabaseMaterialAccountFacts(client: SupabaseClient): MaterialAccountFacts {
  const restriction = async (userId: string) => {
    const { data, error } = await client.from("account_restrictions").select("banned,deleting,delete_after,purged_at,banned_at").eq("user_id", userId).maybeSingle();
    if (error) throw error;
    return data as Record<string, any> | null;
  };
  return {
    async canWrite(userId) {
      const { data, error } = await client.rpc("notebook_material_can_write", { p_user_id: userId });
      if (error) throw error;
      return data === true;
    },
    async bannedPurgeDue(userId) {
      const row = await restriction(userId);
      return Boolean(row?.banned && row.delete_after && Date.parse(row.delete_after) <= Date.now()
        && (!row.purged_at || Date.parse(row.purged_at) < Date.parse(row.banned_at)));
    },
    async accountDeleting(userId) { return (await restriction(userId))?.deleting === true; },
    async authUserExists(userId) {
      const { data, error } = await client.auth.admin.getUserById(userId);
      if (error && !/not.?found/i.test(String(error.message))) throw error;
      return Boolean(data?.user);
    },
  };
}

// ---- D1 ----

const MAX_MATERIALS_PER_BOOK = 20;
const MAX_ACCOUNT_BYTES = 2_147_483_648;
const PART = /^(original|pages|scan-[1-9][0-9]{0,2})$/;
const HEX64 = /^[a-f0-9]{64}$/;
const DAY_MS = 86_400_000;
const MATERIAL_COLUMNS = "id, user_id, notebook_id, section_id, kind, title, byte_size, page_count, sha256, content_type, status, original_key, pages_key, outline, text_tokens, created_at, updated_at, deleted_at";
const ASSET_COLUMNS = "user_id, material_id, part, object_key, sha256, byte_size, status, created_at, updated_at";
const live = (alias = "") => `${alias}deleted_at IS NULL`;

/**
 * Every statement the D1 store prepares. Per-user statements bind user_id as ?1; the maintenance scans that walk all
 * users are listed in CROSS_USER (the test checks both).
 */
export const D1_MATERIAL_SQL = {
  material: `SELECT ${MATERIAL_COLUMNS}, revision FROM notebook_materials WHERE user_id = ?1 AND id = ?2 AND ${live()}`,
  materialAny: `SELECT ${MATERIAL_COLUMNS}, revision FROM notebook_materials WHERE user_id = ?1 AND id = ?2`,
  duplicate: `SELECT ${MATERIAL_COLUMNS} FROM notebook_materials WHERE user_id = ?1 AND notebook_id = ?2 AND sha256 = ?3 AND ${live()}`,
  list: `SELECT ${MATERIAL_COLUMNS} FROM notebook_materials WHERE user_id = ?1 AND notebook_id = ?2 AND ${live()} ORDER BY created_at ASC, id ASC`,
  liveIds: `SELECT id FROM notebook_materials WHERE user_id = ?1 AND ${live()} ORDER BY created_at ASC, id ASC LIMIT ?2`,
  liveIdsIn: (count: number) => `SELECT id FROM notebook_materials WHERE user_id = ?1 AND ${live()}
AND notebook_id IN (${Array.from({ length: count }, (_, i) => `?${i + 3}`).join(",")}) ORDER BY created_at ASC, id ASC LIMIT ?2`,
  hasLive: `SELECT count(*) AS n FROM notebook_materials WHERE user_id = ?1 AND ${live()}`,
  // ?1 user ?2 can write (1/0) ?3 now. Only when the user has a live material, as notebook_material_refresh_retention.
  refreshRetention: `INSERT INTO notebook_material_retention (user_id, access_lost_at, updated_at)
SELECT ?1, CASE WHEN ?2 THEN NULL ELSE ?3 END, ?3 WHERE EXISTS (SELECT 1 FROM notebook_materials WHERE user_id = ?1 AND ${live()})
ON CONFLICT (user_id) DO UPDATE SET access_lost_at = CASE WHEN ?2 THEN NULL ELSE coalesce(notebook_material_retention.access_lost_at, ?3) END, updated_at = ?3`,
  // notebook_material_assert_book: a live notebook whose payload id is its local id.
  bookGuard: `INSERT INTO study_batch_abort (reason) SELECT 'notebook_not_found'
WHERE NOT EXISTS (SELECT 1 FROM study_records WHERE user_id = ?1 AND record_type = 'notebook' AND local_id = ?2 AND deleted_at IS NULL AND json_extract(payload, '$.id') = ?2)`,
  casGuard: `INSERT INTO study_batch_abort (reason) SELECT 'cas_miss' WHERE changes() <> 1`,
  // The material is still the version this operation checked, and not being deleted.
  materialGuard: `INSERT INTO study_batch_abort (reason) SELECT 'cas_miss'
WHERE NOT EXISTS (SELECT 1 FROM notebook_materials WHERE user_id = ?1 AND id = ?2 AND revision = ?3 AND ${live()} AND status <> 'deleting')`,
  // ?1 user ?2 id ?3 notebook ?4 section ?5 kind ?6 title ?7 bytes ?8 pages ?9 sha ?10 type ?11 now ?12 limit
  insertMaterial: `INSERT INTO notebook_materials (id, user_id, notebook_id, section_id, kind, title, byte_size, page_count, sha256, content_type, created_at, updated_at)
SELECT ?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11
WHERE (SELECT count(*) FROM notebook_materials WHERE user_id = ?1 AND notebook_id = ?3 AND ${live()}) < ?12`,
  touchMaterial: `UPDATE notebook_materials SET updated_at = ?3, revision = revision + 1 WHERE user_id = ?1 AND id = ?2 AND revision = ?4`,
  asset: `SELECT ${ASSET_COLUMNS} FROM notebook_material_assets WHERE user_id = ?1 AND material_id = ?2 AND object_key = ?3`,
  touchAsset: `UPDATE notebook_material_assets SET updated_at = ?4 WHERE user_id = ?1 AND material_id = ?2 AND object_key = ?3`,
  pendingPart: `SELECT count(*) AS n FROM notebook_material_assets WHERE user_id = ?1 AND material_id = ?2 AND part = ?3 AND status = 'pending'`,
  usedBytes: `SELECT coalesce(sum(byte_size), 0) AS n FROM notebook_material_assets WHERE user_id = ?1`,
  // ?1 user ?2 material ?3 part ?4 key ?5 sha ?6 bytes ?7 now ?8 account limit
  insertAsset: `INSERT INTO notebook_material_assets (user_id, material_id, part, object_key, sha256, byte_size, created_at, updated_at)
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7
WHERE NOT EXISTS (SELECT 1 FROM notebook_material_assets WHERE user_id = ?1 AND material_id = ?2 AND part = ?3 AND status = 'pending')
  AND (SELECT coalesce(sum(byte_size), 0) FROM notebook_material_assets WHERE user_id = ?1) + ?6 <= ?8
ON CONFLICT (object_key) DO NOTHING`,
  // ?1 user ?2 material ?3 key ?4 now ?5 revision
  publishOriginal: `UPDATE notebook_materials SET original_key = ?3, status = CASE WHEN pages_key IS NULL THEN 'uploaded' ELSE status END, updated_at = ?4, revision = revision + 1
WHERE user_id = ?1 AND id = ?2 AND revision = ?5`,
  // ?1 user ?2 material ?3 key ?4 now ?5 revision ?6 status ?7 outline ?8 tokens
  publishPages: `UPDATE notebook_materials SET pages_key = ?3, status = ?6, outline = ?7, text_tokens = ?8, updated_at = ?4, revision = revision + 1
WHERE user_id = ?1 AND id = ?2 AND revision = ?5`,
  readyAsset: `UPDATE notebook_material_assets SET status = 'ready', updated_at = ?4 WHERE user_id = ?1 AND material_id = ?2 AND object_key = ?3 AND status <> 'deleting'`,
  // A published pointer is never claimed for deletion.
  unreferenced: `NOT EXISTS (SELECT 1 FROM notebook_materials m WHERE m.user_id = ?1 AND m.id = ?2 AND (m.original_key = ?3 OR m.pages_key = ?3))`,
  // ?1 user ?2 material ?3 key ?4 now ?5 before ("" for none)
  claimAsset: "",
  // ?1 user ?2 material ?3 key ?4 cutoff = least(before, now - 24h)
  finishAsset: "",
  quota: `SELECT (SELECT coalesce(sum(byte_size), 0) FROM notebook_material_assets WHERE user_id = ?1) AS byte_total,
  (SELECT count(*) FROM notebook_materials WHERE user_id = ?1 AND ${live()} AND (?2 = '' OR notebook_id = ?2)) AS material_count`,
  // ?1 user ?2 material ?3 now [+ extra conditions]
  beginDelete: `UPDATE notebook_materials SET status = 'deleting', updated_at = ?3, revision = revision + 1 WHERE user_id = ?1 AND id = ?2 AND ${live()}`,
  beginRetentionDelete: `UPDATE notebook_materials SET status = 'deleting', updated_at = ?3, revision = revision + 1 WHERE user_id = ?1 AND id = ?2 AND ${live()}
  AND EXISTS (SELECT 1 FROM notebook_material_retention r WHERE r.user_id = ?1 AND r.access_lost_at < ?4)`,
  beginTombstoneDelete: `UPDATE notebook_materials SET status = 'deleting', updated_at = ?3, revision = revision + 1 WHERE user_id = ?1 AND id = ?2 AND notebook_id = ?4 AND ${live()}
  AND EXISTS (SELECT 1 FROM study_records WHERE user_id = ?1 AND record_type = 'notebook' AND local_id = ?4 AND deleted_at IS NOT NULL)`,
  beginAbandonedDelete: `UPDATE notebook_materials SET status = 'deleting', updated_at = ?3, revision = revision + 1 WHERE user_id = ?1 AND id = ?2 AND ${live()}
  AND (status = 'deleting' OR (status = 'pending' AND updated_at < ?4))`,
  finishDelete: `UPDATE notebook_materials SET deleted_at = ?3, updated_at = ?3, original_key = NULL, pages_key = NULL, outline = '[]', text_tokens = 0, revision = revision + 1
WHERE user_id = ?1 AND id = ?2 AND status = 'deleting' AND ${live()}`,
  deletingAssets: `UPDATE notebook_material_assets SET status = 'deleting', updated_at = ?3 WHERE user_id = ?1 AND material_id = ?2`,
  // ?1 user ?2 source ?3 destination ?4 limit
  moveQuotaGuard: `INSERT INTO study_batch_abort (reason) SELECT 'material_quota'
WHERE (SELECT count(*) FROM notebook_materials WHERE user_id = ?1 AND notebook_id IN (?2, ?3) AND ${live()}) > ?4
  OR EXISTS (SELECT 1 FROM notebook_materials a JOIN notebook_materials b ON a.sha256 = b.sha256 AND a.user_id = b.user_id
    WHERE a.user_id = ?1 AND a.notebook_id = ?2 AND b.notebook_id = ?3 AND a.deleted_at IS NULL AND b.deleted_at IS NULL)`,
  // ?1 user ?2 source ?3 destination ?4 now
  move: `UPDATE notebook_materials SET notebook_id = ?3, section_id = NULL, updated_at = ?4, revision = revision + 1 WHERE user_id = ?1 AND notebook_id = ?2 AND ${live()}`,
  retentionLost: `SELECT access_lost_at FROM notebook_material_retention WHERE user_id = ?1`,
  // ?1 user ?2 not before
  scheduleSweep: `INSERT INTO notebook_material_account_sweeps (user_id, not_before) VALUES (?1, ?2)
ON CONFLICT (user_id) DO UPDATE SET not_before = max(notebook_material_account_sweeps.not_before, excluded.not_before)`,
  finishSweep: `DELETE FROM notebook_material_account_sweeps WHERE user_id = ?1`,
  // ?1 user ?2 material ?3 before
  finishTombstone: `DELETE FROM notebook_materials WHERE user_id = ?1 AND id = ?2 AND deleted_at < ?3`,
  deleteUser: [
    `DELETE FROM notebook_material_assets WHERE user_id = ?1`,
    `DELETE FROM notebook_materials WHERE user_id = ?1`,
    `DELETE FROM notebook_material_retention WHERE user_id = ?1`,
  ],
};
D1_MATERIAL_SQL.claimAsset = `UPDATE notebook_material_assets SET status = 'deleting', updated_at = CASE WHEN status = 'deleting' THEN updated_at ELSE ?4 END
WHERE user_id = ?1 AND material_id = ?2 AND object_key = ?3 AND (?5 = '' OR updated_at < ?5) AND ${D1_MATERIAL_SQL.unreferenced}`;
D1_MATERIAL_SQL.finishAsset = `DELETE FROM notebook_material_assets
WHERE user_id = ?1 AND material_id = ?2 AND object_key = ?3 AND status = 'deleting' AND updated_at < ?4 AND ${D1_MATERIAL_SQL.unreferenced}`;

/** Maintenance scans over every account: the only statements without a user_id binding. */
export const D1_MATERIAL_CROSS_USER_SQL = {
  unfinished: `SELECT id, user_id, status, created_at FROM notebook_materials WHERE ${live()} AND (status = 'deleting' OR (status = 'pending' AND updated_at < ?1))
ORDER BY updated_at ASC LIMIT ?2`,
  assetsCleanupDue: `SELECT ${ASSET_COLUMNS.split(", ").map((column) => `a.${column}`).join(", ")} FROM notebook_material_assets a JOIN notebook_materials m ON m.id = a.material_id
WHERE a.part IN ('original', 'pages') AND a.updated_at < ?1 AND a.object_key IS NOT m.original_key AND a.object_key IS NOT m.pages_key
ORDER BY a.updated_at ASC LIMIT ?2`,
  usersWithMaterials: `SELECT DISTINCT user_id FROM notebook_materials WHERE ${live()} ORDER BY user_id`,
  retentionDue: `SELECT r.user_id FROM notebook_material_retention r WHERE r.access_lost_at < ?1
  AND EXISTS (SELECT 1 FROM notebook_materials m WHERE m.user_id = r.user_id AND m.deleted_at IS NULL) ORDER BY r.access_lost_at ASC`,
  sweepsDue: `SELECT user_id, not_before FROM notebook_material_account_sweeps
WHERE not_before < ?1 AND (?2 = '' OR not_before > ?2 OR (not_before = ?2 AND user_id > ?3))
ORDER BY not_before ASC, user_id ASC LIMIT ?4`,
  tombstonesDue: `SELECT ${MATERIAL_COLUMNS} FROM notebook_materials WHERE deleted_at < ?1 ORDER BY deleted_at ASC LIMIT ?2`,
} as const;

type Row = Record<string, any>;
const clampLimit = (value: unknown, fallback: number) => Math.max(1, Math.min(100, Number.isFinite(Number(value)) && value !== null && value !== undefined ? Number(value) : fallback));

export function createD1MaterialStore(db: D1DatabaseLike, facts: MaterialAccountFacts, options: { now?: () => Date } = {}): MaterialStore & { deleteUser(userId: string): Promise<void> } {
  const sql = (text: string, ...values: unknown[]): D1PreparedStatementLike => db.prepare(text).bind(...values);
  const nowMs = () => (options.now?.() ?? new Date()).getTime();
  const micro = (ms: number) => formatMicros(BigInt(ms) * 1000n);
  const at = (value: unknown) => canonicalTimestamp(String(value));
  /** The row as Postgres' to_jsonb / select * shows it: outline parsed, no D1 revision. */
  const material = (row: Row | null) => {
    if (!row) return null;
    const { revision: _revision, ...rest } = row;
    let outline: unknown = [];
    try { outline = JSON.parse(row.outline); } catch { /* CHECKed JSON array */ }
    return { ...rest, outline, byte_size: Number(row.byte_size), page_count: Number(row.page_count), text_tokens: Number(row.text_tokens) };
  };
  const ok = (data: unknown): RpcAnswer => ({ data, error: null });
  const fail = (message: string): RpcAnswer => ({ data: null, error: { message } });
  const abortReason = (error: unknown) => /(cas_miss|notebook_not_found|material_quota)/.exec(String((error as { message?: unknown })?.message ?? error))?.[1] ?? null;
  const run = async (statements: D1PreparedStatementLike[]) => db.batch(statements);
  const readMaterial = async (userId: string, id: string) => await sql(D1_MATERIAL_SQL.material, userId, id).first<Row>();
  const refresh = (userId: string, canWrite: boolean, now: string) => sql(D1_MATERIAL_SQL.refreshRetention, userId, canWrite ? 1 : 0, now);
  const changed = (results: Array<{ meta?: { changes?: number } }>, index: number) => (results[index]?.meta?.changes ?? 0) > 0;

  const functions: Record<MaterialRpcName, (p: Record<string, any>) => Promise<RpcAnswer>> = {
    notebook_material_can_write: async (p) => ok(await facts.canWrite(p.p_user_id)),

    notebook_material_refresh_retention: async (p) => {
      await refresh(p.p_user_id, await facts.canWrite(p.p_user_id), micro(nowMs())).run();
      return ok(null);
    },

    prepare_notebook_material: async (p) => {
      const userId = p.p_user_id;
      if (!await facts.canWrite(userId)) return ok({ ok: false, reason: "locked" });
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const now = micro(nowMs());
        try {
          // Retention and the notebook check run first, as in Postgres, even when the upload turns out a duplicate.
          await run([refresh(userId, true, now), sql(D1_MATERIAL_SQL.bookGuard, userId, p.p_notebook_id)]);
          const existing = await sql(D1_MATERIAL_SQL.duplicate, userId, p.p_notebook_id, p.p_sha256).first<Row>();
          if (existing) return ok({ ok: true, duplicate: true, material: material(existing) });
          const results = await run([sql(D1_MATERIAL_SQL.bookGuard, userId, p.p_notebook_id),
            sql(D1_MATERIAL_SQL.insertMaterial, userId, String(p.p_id).toLowerCase(), p.p_notebook_id, p.p_section_id ?? null, p.p_kind, p.p_title,
              p.p_byte_size, p.p_page_count, p.p_sha256, p.p_content_type, now, MAX_MATERIALS_PER_BOOK)]);
          if (!changed(results, 1)) return ok({ ok: false, reason: "quota" });
          return ok({ ok: true, duplicate: false, material: material(await sql(D1_MATERIAL_SQL.materialAny, userId, String(p.p_id).toLowerCase()).first<Row>()) });
        } catch (error) {
          const reason = abortReason(error);
          if (reason === "notebook_not_found") return fail("notebook_not_found");
          // A concurrent upload of the same bytes won the unique index: answer it as the duplicate.
          if (/UNIQUE constraint failed/.test(String((error as Error)?.message))) continue;
          return fail(String((error as Error)?.message || "prepare_failed"));
        }
      }
      return fail("prepare_contended");
    },

    reserve_notebook_material_asset: async (p) => {
      const userId = p.p_user_id, materialId = p.p_material_id;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const m = await readMaterial(userId, materialId);
        if (!m) return ok({ ok: false, reason: "missing" });
        if (m.status === "deleting") return ok({ ok: false, reason: "conflict" });
        if (!await facts.canWrite(userId)) return ok({ ok: false, reason: "locked" });
        const now = micro(nowMs());
        try {
          await run([refresh(userId, true, now), sql(D1_MATERIAL_SQL.bookGuard, userId, m.notebook_id),
            sql(D1_MATERIAL_SQL.touchMaterial, userId, materialId, now, m.revision), sql(D1_MATERIAL_SQL.casGuard)]);
        } catch (error) {
          const reason = abortReason(error);
          if (reason === "cas_miss") continue;
          return fail(reason ?? String((error as Error)?.message || "reserve_failed"));
        }
        const revision = Number(m.revision) + 1;
        const part = String(p.p_part ?? ""), size = Number(p.p_byte_size), sha = String(p.p_sha256 ?? ""), key = String(p.p_object_key ?? "");
        const maxBytes = part === "original" ? 52_428_800 : part === "pages" ? 9_437_184 : 921_600;
        if (!PART.test(part) || !Number.isSafeInteger(size) || size < 1 || size > maxBytes || !HEX64.test(sha)
          || key !== `${userId}/materials/${materialId}/${part}/${sha}`) return ok({ ok: false, reason: "invalid" });
        if (part === "original" && (size !== Number(m.byte_size) || sha !== m.sha256)) return ok({ ok: false, reason: "invalid" });
        if (part !== "original" && m.original_key === null) return ok({ ok: false, reason: "incomplete" });
        if (part === "pages" && String(m.pages_key ?? "").slice(-64) !== String(p.p_expected_pages_sha256 ?? "") && m.pages_key !== key) {
          return ok({ ok: false, reason: "conflict" });
        }
        const asset = await sql(D1_MATERIAL_SQL.asset, userId, materialId, key).first<Row>();
        if (asset) {
          if (Number(asset.byte_size) !== size || asset.sha256 !== sha) return ok({ ok: false, reason: "invalid" });
          if (asset.status === "deleting") return ok({ ok: false, reason: "conflict" });
          await sql(D1_MATERIAL_SQL.touchAsset, userId, materialId, key, now).run();
          return ok({ ok: true, status: asset.status });
        }
        if (Number((await sql(D1_MATERIAL_SQL.pendingPart, userId, materialId, part).first<Row>())?.n) > 0) return ok({ ok: false, reason: "conflict" });
        if (Number((await sql(D1_MATERIAL_SQL.usedBytes, userId).first<Row>())?.n) + size > MAX_ACCOUNT_BYTES) return ok({ ok: false, reason: "quota" });
        try {
          const results = await run([sql(D1_MATERIAL_SQL.materialGuard, userId, materialId, revision),
            sql(D1_MATERIAL_SQL.insertAsset, userId, materialId, part, key, sha, size, now, MAX_ACCOUNT_BYTES)]);
          if (changed(results, 1)) return ok({ ok: true, status: "pending" });
        } catch (error) {
          if (abortReason(error) !== "cas_miss") return fail(String((error as Error)?.message || "reserve_failed"));
        }
        // The material, the pending slot, the quota or the key changed in between: decide again from fresh state.
      }
      return fail("reserve_contended");
    },

    finalize_notebook_material_asset: async (p) => {
      const userId = p.p_user_id, materialId = p.p_material_id, key = String(p.p_object_key ?? "");
      const status = p.p_status ?? "uploaded", outline = p.p_outline ?? [], tokens = p.p_text_tokens ?? 0;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const m = await readMaterial(userId, materialId);
        if (!m) return ok({ ok: false, reason: "missing" });
        if (m.status === "deleting") return ok({ ok: false, reason: "conflict" });
        if (!await facts.canWrite(userId)) return ok({ ok: false, reason: "locked" });
        const asset = await sql(D1_MATERIAL_SQL.asset, userId, materialId, key).first<Row>();
        const now = micro(nowMs());
        const statements = [sql(D1_MATERIAL_SQL.bookGuard, userId, m.notebook_id)];
        if (asset && asset.status !== "deleting") {
          let oldKey: string | null = null;
          if (asset.part === "original") {
            oldKey = m.original_key;
            statements.push(sql(D1_MATERIAL_SQL.publishOriginal, userId, materialId, key, now, m.revision), sql(D1_MATERIAL_SQL.casGuard));
          } else if (asset.part === "pages") {
            if (String(m.pages_key ?? "").slice(-64) !== String(p.p_expected_pages_sha256 ?? "") && m.pages_key !== key) return ok({ ok: false, reason: "conflict" });
            if (!["uploaded", "ready"].includes(status) || !Array.isArray(outline) || !(Number(tokens) >= 0)) return ok({ ok: false, reason: "invalid" });
            oldKey = m.pages_key;
            statements.push(sql(D1_MATERIAL_SQL.publishPages, userId, materialId, key, now, m.revision, status, canonicalJson(outline), tokens), sql(D1_MATERIAL_SQL.casGuard));
          } else {
            statements.push(sql(D1_MATERIAL_SQL.materialGuard, userId, materialId, m.revision));
          }
          statements.push(sql(D1_MATERIAL_SQL.readyAsset, userId, materialId, key, now), sql(D1_MATERIAL_SQL.casGuard));
          try { await run(statements); } catch (error) {
            const reason = abortReason(error);
            if (reason === "cas_miss") continue;
            return fail(reason ?? String((error as Error)?.message || "finalize_failed"));
          }
          const after = await sql(D1_MATERIAL_SQL.materialAny, userId, materialId).first<Row>();
          return ok({ ok: true, material: material(after), obsoleteKey: oldKey !== null && oldKey !== key ? oldKey : null });
        }
        // The notebook check comes before the asset lookup in Postgres: a missing book is an error either way.
        try { await run(statements); } catch (error) { return fail(abortReason(error) ?? "finalize_failed"); }
        return ok({ ok: false, reason: asset ? "conflict" : "missing" });
      }
      return fail("finalize_contended");
    },

    rollback_notebook_material_asset: async (p) => {
      const result = await sql(D1_MATERIAL_SQL.claimAsset, p.p_user_id, p.p_material_id, p.p_object_key, micro(nowMs()), "").run();
      return ok((result.meta?.changes ?? 0) > 0);
    },
    claim_notebook_material_asset_cleanup: async (p) => {
      const result = await sql(D1_MATERIAL_SQL.claimAsset, p.p_user_id, p.p_material_id, p.p_object_key, micro(nowMs()),
        p.p_before === null || p.p_before === undefined ? "" : at(p.p_before)).run();
      return ok((result.meta?.changes ?? 0) > 0);
    },
    finish_notebook_material_asset_cleanup: async (p) => {
      // Keep counted metadata for the 24-hour window in which a bounded in-flight PUT may still land.
      // least(p_before, now() - 24 hours); a null p_before is ignored, as least() ignores nulls.
      const dayAgo = BigInt(nowMs() - DAY_MS) * 1000n;
      const before = p.p_before === null || p.p_before === undefined ? null : timestampMicros(String(p.p_before));
      const cutoff = before === null || before > dayAgo ? dayAgo : before;
      const result = await sql(D1_MATERIAL_SQL.finishAsset, p.p_user_id, p.p_material_id, p.p_object_key, formatMicros(cutoff)).run();
      return ok((result.meta?.changes ?? 0) > 0);
    },

    notebook_material_quota: async (p) => {
      const row = await sql(D1_MATERIAL_SQL.quota, p.p_user_id, p.p_notebook_id ?? "").first<Row>();
      return ok({ byteTotal: Number(row?.byte_total) || 0, materialCount: Number(row?.material_count) || 0 });
    },
    notebook_material_assets_cleanup_due: async (p) => {
      const result = await sql(D1_MATERIAL_CROSS_USER_SQL.assetsCleanupDue, at(p.p_before), clampLimit(p.p_limit, 30)).all<Row>();
      return ok(result.results.map((row) => ({ ...row, byte_size: Number(row.byte_size) })));
    },

    begin_notebook_material_delete: async (p) => ok(((await sql(D1_MATERIAL_SQL.beginDelete, p.p_user_id, p.p_material_id, micro(nowMs())).run()).meta?.changes ?? 0) > 0),
    begin_notebook_material_banned_delete: async (p) => {
      if (!await facts.bannedPurgeDue(p.p_user_id)) return ok(false);
      return functions.begin_notebook_material_delete(p);
    },
    finish_notebook_material_delete: async (p) => {
      const now = micro(nowMs());
      try {
        await run([sql(D1_MATERIAL_SQL.finishDelete, p.p_user_id, p.p_material_id, now), sql(D1_MATERIAL_SQL.casGuard),
          sql(D1_MATERIAL_SQL.deletingAssets, p.p_user_id, p.p_material_id, now)]);
        return ok(true);
      } catch (error) {
        if (abortReason(error) === "cas_miss") return ok(false);
        return fail(String((error as Error)?.message || "finish_delete_failed"));
      }
    },
    begin_notebook_material_retention_delete: async (p) => {
      // A due list is advisory: renewal is checked again at the destructive claim.
      if (await facts.canWrite(p.p_user_id)) return ok(false);
      const result = await sql(D1_MATERIAL_SQL.beginRetentionDelete, p.p_user_id, p.p_material_id, micro(nowMs()), at(p.p_cutoff)).run();
      return ok((result.meta?.changes ?? 0) > 0);
    },
    begin_notebook_material_tombstone_delete: async (p) => {
      const result = await sql(D1_MATERIAL_SQL.beginTombstoneDelete, p.p_user_id, p.p_material_id, micro(nowMs()), p.p_notebook_id).run();
      return ok((result.meta?.changes ?? 0) > 0);
    },
    begin_notebook_material_abandoned_delete: async (p) => {
      const result = await sql(D1_MATERIAL_SQL.beginAbandonedDelete, p.p_user_id, p.p_material_id, micro(nowMs()), at(p.p_before)).run();
      return ok((result.meta?.changes ?? 0) > 0);
    },

    move_notebook_materials: async (p) => {
      const userId = p.p_user_id;
      if (!await facts.canWrite(userId)) return ok({ ok: false, reason: "locked" });
      if (p.p_source_id === p.p_destination_id) return ok({ ok: false, reason: "invalid" });
      try {
        await run([sql(D1_MATERIAL_SQL.bookGuard, userId, p.p_source_id), sql(D1_MATERIAL_SQL.bookGuard, userId, p.p_destination_id),
          sql(D1_MATERIAL_SQL.moveQuotaGuard, userId, p.p_source_id, p.p_destination_id, MAX_MATERIALS_PER_BOOK),
          sql(D1_MATERIAL_SQL.move, userId, p.p_source_id, p.p_destination_id, micro(nowMs()))]);
        return ok({ ok: true });
      } catch (error) {
        const reason = abortReason(error);
        if (reason === "material_quota") return ok({ ok: false, reason: "quota" });
        return fail(reason ?? String((error as Error)?.message || "move_failed"));
      }
    },

    notebook_material_retention_due: async (p) => {
      // Recompute every marker first (the Supabase entitlement trigger cannot reach D1), then list due accounts.
      const now = micro(nowMs());
      const users = (await sql(D1_MATERIAL_CROSS_USER_SQL.usersWithMaterials).all<{ user_id: string }>()).results.map((row) => row.user_id);
      const writable = new Map<string, boolean>();
      for (const userId of users) {
        writable.set(userId, await facts.canWrite(userId));
        await refresh(userId, writable.get(userId)!, now).run();
      }
      const due = (await sql(D1_MATERIAL_CROSS_USER_SQL.retentionDue, at(p.p_cutoff)).all<{ user_id: string }>()).results
        .filter((row) => writable.get(row.user_id) === false);
      return ok(due.slice(0, clampLimit(p.p_limit, 20)));
    },
    schedule_notebook_material_account_sweep: async (p) => {
      if (!await facts.accountDeleting(p.p_user_id)) return fail("account_not_deleting");
      await sql(D1_MATERIAL_SQL.scheduleSweep, p.p_user_id, micro(nowMs() + DAY_MS)).run();
      return ok(null);
    },
    notebook_material_account_sweeps_due: async (p) => {
      const limit = clampLimit(p.p_limit, 20);
      const due: Row[] = [];
      let cursorTime = "", cursorUser = "";
      const before = at(p.p_before);
      while (due.length < limit) {
        const rows = (await sql(D1_MATERIAL_CROSS_USER_SQL.sweepsDue, before, cursorTime, cursorUser, limit).all<Row>()).results;
        for (const row of rows) {
          cursorTime = row.not_before;
          cursorUser = row.user_id;
          if (!await facts.authUserExists(row.user_id)) due.push(row);
          if (due.length === limit) break;
        }
        if (rows.length < limit) break;
      }
      return ok(due);
    },
    finish_notebook_material_account_sweep: async (p) => {
      if (await facts.authUserExists(p.p_user_id)) return ok(false);
      return ok(((await sql(D1_MATERIAL_SQL.finishSweep, p.p_user_id).run()).meta?.changes ?? 0) > 0);
    },
    notebook_material_tombstone_cleanup_due: async (p) => {
      const rows = (await sql(D1_MATERIAL_CROSS_USER_SQL.tombstonesDue, at(p.p_before), clampLimit(p.p_limit, 20)).all<Row>()).results;
      return ok(rows.map((row) => material({ ...row, revision: 0 })));
    },
    finish_notebook_material_tombstone_cleanup: async (p) => {
      const result = await sql(D1_MATERIAL_SQL.finishTombstone, p.p_user_id, p.p_material_id, at(p.p_before)).run();
      return ok((result.meta?.changes ?? 0) > 0);
    },
  };

  return {
    async rpc(name, params) {
      const implementation = functions[name];
      if (!implementation) return fail(`unknown_function:${name}`);
      try { return await implementation(params); } catch (error) { return fail(String((error as Error)?.message || name)); }
    },
    async ownedMaterial(userId, materialId) {
      try { return ok(material(await readMaterial(userId, String(materialId).toLowerCase()))); } catch (error) { return fail(String((error as Error)?.message)); }
    },
    async listMaterials(userId, notebookId) {
      try { return ok((await sql(D1_MATERIAL_SQL.list, userId, notebookId).all<Row>()).results.map((row) => material({ ...row, revision: 0 }))); }
      catch (error) { return fail(String((error as Error)?.message)); }
    },
    async liveMaterialIds(userId, notebookIds, limit) {
      try {
        const result = notebookIds ? await sql(D1_MATERIAL_SQL.liveIdsIn(notebookIds.length), userId, limit, ...notebookIds).all<Row>()
          : await sql(D1_MATERIAL_SQL.liveIds, userId, limit).all<Row>();
        return ok(result.results);
      } catch (error) { return fail(String((error as Error)?.message)); }
    },
    async unfinished(before, limit) {
      try { return ok((await sql(D1_MATERIAL_CROSS_USER_SQL.unfinished, at(before), limit).all<Row>()).results); }
      catch (error) { return fail(String((error as Error)?.message)); }
    },
    async deleteUser(userId) {
      await db.batch(D1_MATERIAL_SQL.deleteUser.map((text) => sql(text, userId)));
    },
  };
}

type SelectionEnv = Pick<CloudflareEnv, "STUDY_RECORDS_STORE" | "STUDY_DB">;
const READ_ONLY_RPCS = new Set<MaterialRpcName>(["notebook_material_can_write", "notebook_material_quota", "notebook_material_assets_cleanup_due",
  "notebook_material_account_sweeps_due", "notebook_material_tombstone_cleanup_due"]);

/** Same switch as the rest of the study domain. readonly answers reads and refuses every write as an RPC error. */
export function selectMaterialStore(env: Partial<SelectionEnv>, client: SupabaseClient): MaterialStore {
  const mode = studyRecordsStoreMode(env);
  if (mode === null) throw new HttpError(503, cloudServerCopy.backupUnavailable, "study_records_store_invalid");
  if (mode === "readonly") {
    const base = createSupabaseMaterialStore(client);
    return { ...base, rpc: async (name, params) => READ_ONLY_RPCS.has(name) ? base.rpc(name, params) : { data: null, error: { message: "study_records_readonly" } } };
  }
  if (mode === "d1") {
    if (!env.STUDY_DB) throw new HttpError(503, cloudServerCopy.backupUnavailable, "study_records_store_unbound");
    return createD1MaterialStore(env.STUDY_DB, supabaseMaterialAccountFacts(client));
  }
  return createSupabaseMaterialStore(client);
}

export const isMaterialStore = (value: unknown): value is MaterialStore =>
  Boolean(value) && typeof (value as MaterialStore).ownedMaterial === "function";
export const asMaterialStore = (source: SupabaseClient | MaterialStore): MaterialStore =>
  isMaterialStore(source) ? source : createSupabaseMaterialStore(source);
