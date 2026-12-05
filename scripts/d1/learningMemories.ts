/**
 * Shared engine for the learning-memory migration scripts (docs/D1_MIGRATION_PLAN.md section 3 and 4, batch 2):
 *   copy-learning-memories.ts    Supabase -> D1   (cutover)
 *   verify-learning-memories.ts  Supabase vs D1   (check before and after the cutover)
 *   reverse-learning-memories.ts D1 -> Supabase   (rollback)
 *
 * Both sides are reached through the small MemoryEndpoint interface, so the same code runs against PGlite and
 * node:sqlite in tests and against the real databases online. Nothing here connects anywhere by itself.
 * The scripts only ever print counts and short id/fingerprint prefixes, never memory content.
 */
import { createHash } from "node:crypto";

export type MemoryRecord = {
  id: string; user_id: string; source: string; kind: string; subject: string | null; content: string | null;
  evidence: unknown[]; status: "active" | "deleted"; deleted_by: string | null; fingerprint: string;
  previous_content: string | null; previous_fingerprint: string | null;
  created_at: string; updated_at: string; deleted_at: string | null; last_used_at: string | null;
};

export const MEMORY_COLUMNS = ["id", "user_id", "source", "kind", "subject", "content", "evidence", "status", "deleted_by", "fingerprint",
  "previous_content", "previous_fingerprint", "created_at", "updated_at", "deleted_at", "last_used_at"] as const;

export type PageOptions = { after: string | null; limit: number; status?: "active" | "deleted" };

/** One side of a copy: pageable by id (keyset) and upsertable by id. */
export interface MemoryEndpoint {
  label: string;
  /** Rows with id greater than `after`, ordered by id, at most `limit`. */
  page(options: PageOptions): Promise<MemoryRecord[]>;
  /** Insert or overwrite whole rows by id. Must be safe to repeat. */
  upsert(rows: MemoryRecord[]): Promise<void>;
}

/** Postgres returns timestamptz as Date or "2026-01-01 00:00:00+00"; D1 stores ISO text. Both become "...Z" ISO strings. */
export function toIso(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return value.toISOString();
  let text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2} /.test(text)) text = text.replace(" ", "T");
  if (/[+-]\d{2}$/.test(text)) text += ":00";
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(text)) text += "Z"; // naive timestamps are UTC in both databases
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) throw new Error(`unreadable_timestamp:${String(value).slice(0, 40)}`);
  return new Date(ms).toISOString();
}

export function normalizeRecord(raw: Record<string, unknown>): MemoryRecord {
  const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
  let evidence: unknown = raw.evidence;
  if (typeof evidence === "string") evidence = JSON.parse(evidence);
  if (!Array.isArray(evidence)) evidence = [];
  return {
    id: String(raw.id), user_id: String(raw.user_id), source: String(raw.source), kind: String(raw.kind), subject: text(raw.subject),
    content: text(raw.content), evidence: evidence as unknown[], status: raw.status === "deleted" ? "deleted" : "active",
    deleted_by: text(raw.deleted_by), fingerprint: String(raw.fingerprint), previous_content: text(raw.previous_content),
    previous_fingerprint: text(raw.previous_fingerprint), created_at: toIso(raw.created_at)!, updated_at: toIso(raw.updated_at)!,
    deleted_at: toIso(raw.deleted_at), last_used_at: toIso(raw.last_used_at),
  };
}

export type Logger = (line: string) => void;

/** Visit every row of one status (or all), page by page, in id order. */
export async function scanEndpoint(endpoint: MemoryEndpoint, pageSize: number, status: PageOptions["status"], visit: (row: MemoryRecord) => void | Promise<void>): Promise<number> {
  let after: string | null = null;
  let total = 0;
  for (;;) {
    const rows = await endpoint.page({ after, limit: pageSize, status });
    for (const row of rows) await visit(row);
    total += rows.length;
    if (rows.length < pageSize) return total;
    after = rows[rows.length - 1].id;
  }
}

export type DuplicateActive = { userId: string; fingerprint: string; count: number };

/** Active rows of one user that share a fingerprint: D1 refuses them (unique index), so they must be reported first. */
export async function findDuplicateActiveFingerprints(endpoint: MemoryEndpoint, pageSize = 500): Promise<DuplicateActive[]> {
  const counts = new Map<string, number>();
  await scanEndpoint(endpoint, pageSize, "active", (row) => {
    const key = `${row.user_id}|${row.fingerprint}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  return [...counts].filter(([, count]) => count > 1).map(([key, count]) => {
    const [userId, fingerprint] = key.split("|");
    return { userId, fingerprint, count };
  });
}

export const shortId = (value: string) => value.slice(0, 8);
export const describeDuplicates = (list: DuplicateActive[]) =>
  list.map((d) => `user ${shortId(d.userId)} fingerprint ${shortId(d.fingerprint)} x${d.count}`);

export type CopyOptions = {
  pageSize?: number;
  /** abort (default): stop before writing anything. skip: copy only the oldest active row of each duplicate group. */
  onDuplicate?: "abort" | "skip";
  log?: Logger;
};
export type CopyReport = { read: number; written: number; skippedDuplicates: number; duplicates: DuplicateActive[] };

export class DuplicateFingerprintError extends Error {
  readonly duplicates: DuplicateActive[];
  constructor(duplicates: DuplicateActive[]) { super(`duplicate_active_fingerprints:${duplicates.length}`); this.duplicates = duplicates; }
}

/**
 * Copy every row from `from` to `to` by id. Repeatable: rows are upserted whole, so a second run converges.
 * Non-active rows go first, then active rows, so a fingerprint that moved from an old row to a new one in between
 * two runs never collides with the unique index of active fingerprints in the target.
 */
export async function copyMemories(from: MemoryEndpoint, to: MemoryEndpoint, options: CopyOptions = {}): Promise<CopyReport> {
  const pageSize = options.pageSize ?? 200;
  const log = options.log ?? (() => {});
  const duplicates = await findDuplicateActiveFingerprints(from, pageSize);
  if (duplicates.length) {
    log(`duplicate active fingerprints in ${from.label}: ${duplicates.length} group(s)`);
    for (const line of describeDuplicates(duplicates)) log(`  ${line}`);
    if ((options.onDuplicate ?? "abort") === "abort") throw new DuplicateFingerprintError(duplicates);
  }
  const duplicateKeys = new Set(duplicates.map((d) => `${d.userId}|${d.fingerprint}`));
  const keeper = new Map<string, string>(); // group -> id of the oldest active row
  if (duplicateKeys.size) {
    const oldest = new Map<string, MemoryRecord>();
    await scanEndpoint(from, pageSize, "active", (row) => {
      const key = `${row.user_id}|${row.fingerprint}`;
      const current = oldest.get(key);
      if (duplicateKeys.has(key) && (!current || (row.created_at + row.id) < (current.created_at + current.id))) oldest.set(key, row);
    });
    for (const [key, row] of oldest) keeper.set(key, row.id);
  }
  const report: CopyReport = { read: 0, written: 0, skippedDuplicates: 0, duplicates };
  for (const status of ["deleted", "active"] as const) {
    let buffer: MemoryRecord[] = [];
    const flush = async () => {
      if (!buffer.length) return;
      await to.upsert(buffer);
      report.written += buffer.length;
      buffer = [];
    };
    await scanEndpoint(from, pageSize, status, async (row) => {
      report.read += 1;
      const key = `${row.user_id}|${row.fingerprint}`;
      if (status === "active" && keeper.has(key) && keeper.get(key) !== row.id) { report.skippedDuplicates += 1; return; }
      buffer.push(row);
      if (buffer.length >= pageSize) await flush();
    });
    await flush();
    log(`${status} rows copied from ${from.label} to ${to.label}: read ${report.read}, written ${report.written}`);
  }
  return report;
}

const sha = (...parts: Array<string | null>) => createHash("sha256").update(parts.map((p) => (p === null ? "\u0000null" : `\u0001${p}`)).join("")).digest("hex");

/** Hash of the three fields the plan compares: content, status, fingerprint. */
export const coreHash = (row: MemoryRecord) => sha(row.content, row.status, row.fingerprint);
/** Hash of everything else that must survive a copy (the undo and tombstone state). Timestamps are compared to the second. */
export const extraHash = (row: MemoryRecord) => sha(row.source, row.kind, row.subject, JSON.stringify(row.evidence), row.deleted_by,
  row.previous_content, row.previous_fingerprint, row.deleted_at && row.deleted_at.slice(0, 19), row.created_at.slice(0, 19));

export type VerifyReport = {
  ok: boolean;
  sourceRows: number; targetRows: number;
  usersCompared: number;
  /** Users whose row counts differ: [short user id, source count, target count]. */
  countMismatches: Array<[string, number, number]>;
  missingInTarget: number; extraInTarget: number;
  coreMismatches: number; extraMismatches: number;
  /** Deleted rows whose content was cleared on one side only (tombstone purge ran on one database): informational. */
  tombstonePurgeDifferences: number;
  duplicates: DuplicateActive[];
};

type Seen = { user: string; core: string; extra: string; status: string; empty: boolean };

async function snapshot(endpoint: MemoryEndpoint, pageSize: number): Promise<Map<string, Seen>> {
  const map = new Map<string, Seen>();
  await scanEndpoint(endpoint, pageSize, undefined, (row) => {
    map.set(row.id, { user: row.user_id, core: coreHash(row), extra: extraHash(row), status: row.status, empty: row.content === null && row.previous_content === null });
  });
  return map;
}

/** Compare two endpoints row by row (hashes only). Duplicate active fingerprints in the source are reported first. */
export async function verifyMemories(source: MemoryEndpoint, target: MemoryEndpoint, options: { pageSize?: number; log?: Logger } = {}): Promise<VerifyReport> {
  const pageSize = options.pageSize ?? 500;
  const log = options.log ?? (() => {});
  const duplicates = await findDuplicateActiveFingerprints(source, pageSize);
  if (duplicates.length) {
    log(`duplicate active fingerprints in ${source.label}: ${duplicates.length} group(s)`);
    for (const line of describeDuplicates(duplicates)) log(`  ${line}`);
  }
  const [a, b] = [await snapshot(source, pageSize), await snapshot(target, pageSize)];
  const perUser = new Map<string, [number, number]>();
  const bump = (user: string, side: 0 | 1) => { const pair = perUser.get(user) || [0, 0]; pair[side] += 1; perUser.set(user, pair); };
  let missingInTarget = 0, extraInTarget = 0, coreMismatches = 0, extraMismatches = 0, tombstonePurgeDifferences = 0;
  for (const [id, row] of a) {
    bump(row.user, 0);
    const other = b.get(id);
    if (!other) { missingInTarget += 1; continue; }
    const purged = row.status === "deleted" && other.status === "deleted" && row.empty !== other.empty;
    if (purged) { tombstonePurgeDifferences += 1; continue; }
    if (row.core !== other.core) coreMismatches += 1;
    if (row.extra !== other.extra) extraMismatches += 1;
  }
  for (const [id, row] of b) { bump(row.user, 1); if (!a.has(id)) extraInTarget += 1; }
  const countMismatches = [...perUser].filter(([, [x, y]]) => x !== y).map(([user, [x, y]]) => [shortId(user), x, y] as [string, number, number]);
  const report: VerifyReport = {
    ok: !countMismatches.length && !missingInTarget && !extraInTarget && !coreMismatches && !extraMismatches && !duplicates.length,
    sourceRows: a.size, targetRows: b.size, usersCompared: perUser.size, countMismatches, missingInTarget, extraInTarget,
    coreMismatches, extraMismatches, tombstonePurgeDifferences, duplicates,
  };
  log(`${source.label}: ${report.sourceRows} rows, ${target.label}: ${report.targetRows} rows, users: ${report.usersCompared}`);
  log(`count mismatches: ${countMismatches.length}; missing in target: ${missingInTarget}; extra in target: ${extraInTarget}`);
  log(`content/status/fingerprint mismatches: ${coreMismatches}; other-field mismatches: ${extraMismatches}; tombstone purge differences (informational): ${tombstonePurgeDifferences}`);
  for (const [user, x, y] of countMismatches.slice(0, 50)) log(`  user ${user}: ${x} vs ${y}`);
  log(report.ok ? "RESULT: identical" : "RESULT: DIFFERENCES FOUND");
  return report;
}
