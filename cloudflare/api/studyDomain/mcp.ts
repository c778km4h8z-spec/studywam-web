import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv, D1DatabaseLike, D1PreparedStatementLike } from "../types.ts";
import { HttpError } from "../backup/records.ts";
import { studyRecordsStoreMode } from "../backup/storeSelection.ts";
import { STUDY_RECORD_PAYLOAD_LIMIT, STUDY_RECORD_TYPE_LIMIT } from "../backup/d1Store.ts";
import { canonicalJson, canonicalTimestamp, formatMicros, postgresJsonbBytes, timestampMicros } from "../backup/d1Encoding.ts";
import { cloudServerCopy } from "../../../shared/copy/serverCloud.ts";

/**
 * The study records the MCP tools read and write (docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §2, write_mcp_learning_state,
 * prepare_mcp_review / grade_mcp_review; PR 2b-3). Supabase runs the SQL functions; D1 runs the same steps, with the
 * record write and its receipt in one batch. Answers keep the RPC shape ({status,...} or {reason}), so the MCP services
 * map them exactly as before. A storage failure throws McpStorageError; the services turn it into their 503.
 */

export class McpStorageError extends Error {}

export type LearningReadSpec = {
  types: string[]; thin: boolean; notebookId?: string; subject?: string; localId?: string; offset: number; limit: number;
};
export type ReviewBinding = {
  userId: string; clientId: string; operationId: string; cardId: string; expectedUpdatedAt: string; timeZone: string; choice: string;
};

export interface McpLearningStore {
  /** Live rows ordered by (record_type, local_id); `thin` returns the projection without question bodies. */
  readPage(userId: string, spec: LearningReadSpec, signal?: AbortSignal): Promise<Record<string, unknown>[]>;
  /** A live flashcard for the review widget. */
  card(userId: string, cardId: string, signal?: AbortSignal): Promise<{ payload: unknown; updated_at: string; subject: string | null } | null>;
  writeLearningState(userId: string, tool: string, operationId: string, inputHash: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
  prepareReview(binding: ReviewBinding, tokenHash: string, signal?: AbortSignal): Promise<Record<string, unknown>>;
  gradeReview(binding: ReviewBinding, tokenHash: string, patch: Record<string, unknown> | null, signal?: AbortSignal): Promise<Record<string, unknown>>;
}

const THIN = "record_type,local_id,subject,deleted_at,updated_at,notebookId:payload->>notebookId,sectionId:payload->>sectionId,status:payload->>status,nextReview:payload->>nextReview,stuckPoint:payload->stuckPoint,name:payload->>name,title:payload->>title";
const FULL = "record_type,local_id,subject,deleted_at,updated_at,payload";

export function createSupabaseMcpLearningStore(client: SupabaseClient): McpLearningStore {
  const rpc = async (name: string, params: Record<string, unknown>, signal?: AbortSignal) => {
    const { data, error } = await client.rpc(name, params).abortSignal(signal ?? AbortSignal.timeout(15000));
    if (error || !data || typeof data !== "object") throw new McpStorageError(name);
    return data as Record<string, unknown>;
  };
  const binding = (b: ReviewBinding) => ({ p_user_id: b.userId, p_client_id: b.clientId, p_operation_id: b.operationId, p_card_id: b.cardId,
    p_expected_updated_at: b.expectedUpdatedAt, p_time_zone: b.timeZone, p_choice: b.choice });
  return {
    async readPage(userId, spec, signal) {
      let query = client.from("study_records").select(spec.thin ? THIN : FULL).eq("user_id", userId).is("deleted_at", null).in("record_type", spec.types);
      if (spec.notebookId) query = query.eq("payload->>notebookId", spec.notebookId);
      if (spec.subject) query = query.eq("subject", spec.subject);
      let ordered = query.order("record_type", { ascending: true }).order("local_id", { ascending: true });
      if (spec.localId) ordered = ordered.eq("local_id", spec.localId);
      const { data, error } = await ordered.range(spec.offset, spec.offset + spec.limit - 1).abortSignal(signal ?? AbortSignal.timeout(8000));
      if (error || !Array.isArray(data)) throw new McpStorageError("read");
      return data as unknown as Record<string, unknown>[];
    },
    async card(userId, cardId, signal) {
      const { data, error } = await client.from("study_records").select("payload,updated_at,subject")
        .eq("user_id", userId).eq("record_type", "flashcard").eq("local_id", cardId).is("deleted_at", null)
        .range(0, 0).abortSignal(signal ?? AbortSignal.timeout(8000));
      if (error || !Array.isArray(data)) throw new McpStorageError("card");
      return (data[0] as { payload: unknown; updated_at: string; subject: string | null } | undefined) ?? null;
    },
    writeLearningState: (userId, tool, operationId, inputHash, input, signal) => rpc("write_mcp_learning_state",
      { p_user_id: userId, p_tool: tool, p_operation_id: operationId, p_input_hash: inputHash, p_input: input }, signal),
    prepareReview: (b, tokenHash, signal) => rpc("prepare_mcp_review", { ...binding(b), p_token_hash: tokenHash }, signal),
    gradeReview: (b, tokenHash, patch, signal) => rpc("grade_mcp_review", { ...binding(b), p_token_hash: tokenHash, p_patch: patch }, signal),
  };
}

// ---- D1 ----

const OPERATION = /^[A-Za-z0-9_-]{16,80}$/;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const SUBJECTS = new Set(["math", "physics", "chemistry", "biology", "english", "chinese"]);
const MAX_ATTEMPTS = 4;
const chars = (value: unknown) => (typeof value === "string" ? [...value].length : -1);
const isObject = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** `payload->>key`: text for strings, the JSON text of anything else, NULL for JSON null or a missing key. */
const textAt = (key: string) => `CASE json_type(payload, '$.${key}') WHEN 'null' THEN NULL WHEN 'true' THEN 'true' WHEN 'false' THEN 'false'
  WHEN 'text' THEN json_extract(payload, '$.${key}') ELSE CAST(json_extract(payload, '$.${key}') AS TEXT) END`;
const D1_THIN = `record_type, local_id, subject, deleted_at, updated_at, ${["notebookId", "sectionId", "status", "nextReview", "name", "title"]
  .map((key) => `${textAt(key)} AS ${key}`).join(", ")}, json_extract(payload, '$.stuckPoint') AS stuckPoint, json_type(payload, '$.stuckPoint') AS stuckPointType`;
const D1_FULL = "record_type, local_id, subject, deleted_at, updated_at, payload";

/** Every fixed statement the D1 store prepares; the test asserts each one names user_id. readPage is built from these parts. */
export const D1_MCP_SQL = {
  readPage: (spec: Pick<LearningReadSpec, "types" | "thin" | "notebookId" | "subject" | "localId">) => {
    let n = 1;
    const where = [`user_id = ?${n}`, "deleted_at IS NULL", `record_type IN (${spec.types.map(() => `?${++n}`).join(",")})`];
    if (spec.notebookId) where.push(`json_extract(payload, '$.notebookId') = ?${++n}`);
    if (spec.subject) where.push(`subject = ?${++n}`);
    if (spec.localId) where.push(`local_id = ?${++n}`);
    return `SELECT ${spec.thin ? D1_THIN : D1_FULL} FROM study_records WHERE ${where.join(" AND ")}
ORDER BY record_type ASC, local_id ASC LIMIT ?${n + 1} OFFSET ?${n + 2}`;
  },
  record: `SELECT payload, deleted_at, updated_at, revision FROM study_records WHERE user_id = ?1 AND record_type = ?2 AND local_id = ?3`,
  card: `SELECT payload, updated_at, subject FROM study_records WHERE user_id = ?1 AND record_type = 'flashcard' AND local_id = ?2 AND deleted_at IS NULL`,
  writeReceipt: `SELECT input_hash, receipt FROM study_mcp_learning_writes WHERE user_id = ?1 AND operation_id = ?2`,
  typeCount: `SELECT count(*) AS n FROM study_records WHERE user_id = ?1 AND record_type = ?2`,
  // ?1 id ?2 user ?3 type ?4 local id ?5 subject ?6 payload ?7 bytes ?8 time ?9 limit
  insertRecord: `INSERT INTO study_records (id, user_id, record_type, local_id, subject, payload, payload_bytes, deleted_at, updated_at, created_at, revision)
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?8, 1
WHERE (SELECT count(*) FROM study_records WHERE user_id = ?2 AND record_type = ?3) < ?9
ON CONFLICT (user_id, record_type, local_id) DO NOTHING`,
  // ?1 user ?2 type ?3 local id ?4 revision ?5 payload ?6 bytes ?7 time
  updateRecord: `UPDATE study_records SET payload = ?5, payload_bytes = ?6, updated_at = ?7, revision = revision + 1
WHERE user_id = ?1 AND record_type = ?2 AND local_id = ?3 AND revision = ?4 AND deleted_at IS NULL`,
  casGuard: `INSERT INTO study_batch_abort (reason) SELECT 'cas_miss' WHERE changes() <> 1`,
  // The notebook read for placement must still be the live version this write checked.
  notebookGuard: `INSERT INTO study_batch_abort (reason) SELECT 'cas_miss'
WHERE NOT EXISTS (SELECT 1 FROM study_records WHERE user_id = ?1 AND record_type = 'notebook' AND local_id = ?2 AND revision = ?3 AND deleted_at IS NULL)`,
  insertWriteReceipt: `INSERT INTO study_mcp_learning_writes (user_id, operation_id, input_hash, receipt) VALUES (?1, ?2, ?3, ?4)`,
  grant: `SELECT client_id, card_id, expected_updated_at, tz, choice, token_hash, expires_at, receipt FROM study_mcp_review_grants WHERE user_id = ?1 AND operation_id = ?2`,
  // ?1 user ?2 op ?3 client ?4 card ?5 expected ?6 tz ?7 choice ?8 token hash ?9 now ?10 expiry
  upsertGrant: `INSERT INTO study_mcp_review_grants (user_id, operation_id, client_id, card_id, expected_updated_at, tz, choice, token_hash, created_at, expires_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
ON CONFLICT (user_id, operation_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at
WHERE study_mcp_review_grants.receipt IS NULL`,
  // ?1 user ?2 op ?3 receipt ?4 token hash
  completeGrant: `UPDATE study_mcp_review_grants SET receipt = ?3 WHERE user_id = ?1 AND operation_id = ?2 AND receipt IS NULL AND token_hash = ?4`,
  deleteUser: [`DELETE FROM study_mcp_learning_writes WHERE user_id = ?1`, `DELETE FROM study_mcp_review_grants WHERE user_id = ?1`],
} as const;

/** The day in `timeZone` (YYYY-MM-DD), as Postgres `(stamp at time zone tz)::date`. */
function localDay(date: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
const addDays = (day: string, days: number) => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const validTimeZone = (value: string) => { try { new Intl.DateTimeFormat("en-US", { timeZone: value }); return true; } catch { return false; } };
/** date_trunc('milliseconds', t) + `ms`, as epoch milliseconds. */
const truncatedPlus = (stored: string, ms: number) => Number(timestampMicros(stored) / 1000n) + ms;
const msText = (ms: number) => new Date(ms).toISOString();
const micro = (ms: number) => formatMicros(BigInt(ms) * 1000n);
const sameInstant = (left: string, right: string) => { try { return canonicalTimestamp(left) === canonicalTimestamp(right); } catch { return false; } };

export interface D1McpLearningStoreOptions {
  now?: () => Date;
  newId?: () => string;
  /** prepare/grade refuse an account that is deleted, banned or being deleted (Supabase owns accounts). */
  accountUsable?: (userId: string) => Promise<boolean>;
}

export function createD1McpLearningStore(db: D1DatabaseLike, options: D1McpLearningStoreOptions = {}): McpLearningStore & { deleteUser(userId: string): Promise<void> } {
  const sql = (text: string, ...values: unknown[]): D1PreparedStatementLike => db.prepare(text).bind(...values);
  const nowMs = () => (options.now?.() ?? new Date()).getTime();
  const newId = options.newId || (() => crypto.randomUUID());
  const accountUsable = options.accountUsable || (async () => true);
  const parse = (text: string | null) => { try { return text ? JSON.parse(text) : null; } catch { return null; } };
  type RecordRow = { payload: string; deleted_at: string | null; updated_at: string; revision: number };
  const record = async (userId: string, type: string, localId: string) => {
    const row = await sql(D1_MCP_SQL.record, userId, type, localId).first<RecordRow>();
    return row ? { ...row, payload: parse(row.payload) as Record<string, any> | null, revision: Number(row.revision) } : null;
  };
  const sized = (payload: Record<string, unknown>) => {
    const bytes = postgresJsonbBytes(payload);
    // The Postgres limit trigger raises inside the RPC: a storage failure, not a business reason.
    if (bytes > STUDY_RECORD_PAYLOAD_LIMIT) throw new McpStorageError("payload_too_large");
    return { text: canonicalJson(payload), bytes };
  };
  /** Run a batch; false when a guard aborted it (re-read and decide again). */
  const commit = async (statements: D1PreparedStatementLike[]) => {
    try { await db.batch(statements); return true; } catch (error) {
      const message = String((error as { message?: unknown })?.message ?? error);
      if (/cas_miss|UNIQUE constraint failed/.test(message)) return false;
      throw new McpStorageError("batch", { cause: error });
    }
  };

  return {
    async readPage(userId, spec) {
      const values: unknown[] = [userId, ...spec.types];
      if (spec.notebookId) values.push(spec.notebookId);
      if (spec.subject) values.push(spec.subject);
      if (spec.localId) values.push(spec.localId);
      const result = await sql(D1_MCP_SQL.readPage(spec), ...values, spec.limit, spec.offset).all<Record<string, unknown>>();
      return result.results.map((row) => {
        if (!spec.thin) return { ...row, payload: parse(row.payload as string) };
        const { stuckPointType, ...rest } = row;
        const stuckPoint = stuckPointType === "object" || stuckPointType === "array" ? parse(row.stuckPoint as string)
          : stuckPointType === "true" ? true : stuckPointType === "false" ? false : row.stuckPoint ?? null;
        return { ...rest, stuckPoint };
      });
    },

    async card(userId, cardId) {
      const row = await sql(D1_MCP_SQL.card, userId, cardId)
        .first<{ payload: string; updated_at: string; subject: string | null }>();
      return row ? { ...row, payload: parse(row.payload) } : null;
    },

    async writeLearningState(userId, tool, operationId, inputHash, input) {
      if (!OPERATION.test(operationId) || !HEX64.test(inputHash) || !isObject(input) || input.operationId !== operationId) return { reason: "invalid_learning_write" };
      const allowed = tool === "save_wrong_question" ? ["operationId", "notebookId", "sectionId", "subject", "chapter", "timeZone", "problem"]
        : tool === "create_flashcard" ? ["operationId", "notebookId", "sectionId", "subject", "chapter", "timeZone", "front", "back"]
        : tool === "record_stuck_point" ? ["operationId", "questionId", "expectedUpdatedAt", "text"] : null;
      if (!allowed || Object.keys(input).some((key) => !allowed.includes(key))) return { reason: "invalid_learning_write" };
      const text = (key: string) => (typeof input[key] === "string" ? input[key] as string : null);

      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const previous = await sql(D1_MCP_SQL.writeReceipt, userId, operationId).first<{ input_hash: string; receipt: string }>();
        if (previous) {
          if (previous.input_hash !== inputHash) return { reason: "operation_reused" };
          return { ...parse(previous.receipt), replayed: true };
        }
        let stamp = nowMs();
        const statements: D1PreparedStatementLike[] = [];
        let recordKind: string, recordId: string;
        if (tool === "record_stuck_point") {
          const note = text("text");
          if (note === null || chars(note.trim()) < 1 || chars(note.trim()) > 240 || !IDENTIFIER.test(text("questionId") ?? "") || !text("expectedUpdatedAt")) {
            return { reason: "invalid_learning_write" };
          }
          recordKind = "mistake"; recordId = text("questionId")!;
          const current = await record(userId, recordKind, recordId);
          if (!current || current.deleted_at !== null || !current.payload) return { reason: "learning_record_not_found" };
          const cleared = current.payload.stuckPoint?.cleared;
          if (cleared === true || cleared === "true") return { reason: "stuck_point_cleared" };
          let expected: string;
          try { expected = canonicalTimestamp(text("expectedUpdatedAt")!); } catch { throw new McpStorageError("invalid_timestamp"); }
          if (current.updated_at !== expected) return { reason: "learning_version_conflict" };
          stamp = Math.max(stamp, truncatedPlus(current.updated_at, 1));
          // Student-approved note, not an AI evaluation; preserve every unrelated field.
          const payload = { ...current.payload, updatedAt: msText(stamp), stuckPoint: { text: note.trim(), source: "student", confirmed: true } };
          const body = sized(payload);
          statements.push(sql(D1_MCP_SQL.updateRecord, userId, recordKind, recordId, current.revision, body.text, body.bytes, micro(stamp)), sql(D1_MCP_SQL.casGuard));
        } else {
          const notebookId = text("notebookId") ?? "", subject = text("subject") ?? "", chapter = text("chapter");
          if (!IDENTIFIER.test(notebookId) || !SUBJECTS.has(subject) || chapter === null || chars(chapter.trim()) < 1 || chars(chapter.trim()) > 200) {
            return { reason: "invalid_learning_write" };
          }
          const book = await record(userId, "notebook", notebookId);
          if (!book || book.deleted_at !== null) return { reason: "learning_notebook_not_found" };
          const sectionId = input.sectionId === undefined || input.sectionId === null ? null : String(input.sectionId);
          const sections = Array.isArray(book.payload?.sections) ? book.payload!.sections as Array<Record<string, unknown>> : [];
          if (sectionId !== null && !sections.some((section) => isObject(section) && String(section.id) === sectionId)) return { reason: "learning_section_not_found" };
          const timeZone = text("timeZone") ?? "UTC";
          if (!validTimeZone(timeZone)) throw new McpStorageError("invalid_time_zone");
          const studyDay = localDay(new Date(stamp), timeZone);
          recordKind = tool === "save_wrong_question" ? "mistake" : "flashcard";
          recordId = `mcp-${recordKind}-${operationId}`;
          // Initial scheduling is server-owned and matches website creation, never model-written.
          let payload: Record<string, unknown> = { id: recordId, subject, chapter: chapter.trim(), notebookId, sectionId, dateAdded: studyDay,
            updatedAt: msText(stamp), nextReview: addDays(studyDay, recordKind === "mistake" ? 1 : 0),
            easiness: 2.5, repetition: 0, interval: 0, status: "active", reviewCount: 0 };
          if (recordKind === "mistake") {
            const problem = text("problem");
            if (problem === null || chars(problem.trim()) < 1 || chars(problem.trim()) > 20000) return { reason: "invalid_learning_write" };
            payload = { ...payload, problem: problem.trim(), source: "manual", imageIds: [], category: "" };
          } else {
            const front = text("front"), back = text("back");
            if (front === null || chars(front.trim()) < 1 || chars(front.trim()) > 4000 || back === null || chars(back.trim()) < 1 || chars(back.trim()) > 8000) {
              return { reason: "invalid_learning_write" };
            }
            payload = { ...payload, front: front.trim(), back: back.trim() };
          }
          const existing = await record(userId, recordKind, recordId);
          if (existing) return { reason: "learning_record_exists" };
          const count = await sql(D1_MCP_SQL.typeCount, userId, recordKind).first<{ n: number }>();
          if (Number(count?.n) >= STUDY_RECORD_TYPE_LIMIT) throw new McpStorageError("record_limit_reached");
          const body = sized(payload);
          statements.push(sql(D1_MCP_SQL.notebookGuard, userId, notebookId, book.revision),
            sql(D1_MCP_SQL.insertRecord, newId(), userId, recordKind, recordId, subject, body.text, body.bytes, micro(stamp), STUDY_RECORD_TYPE_LIMIT),
            sql(D1_MCP_SQL.casGuard));
        }
        const receipt = { status: "learning_state_saved", operationId, recordType: recordKind, recordId, updatedAt: msText(stamp), replayed: false };
        // Do not touch last_sync_at: it denotes actual browser backup synchronization.
        statements.push(sql(D1_MCP_SQL.insertWriteReceipt, userId, operationId, inputHash, canonicalJson(receipt)));
        if (await commit(statements)) return receipt;
      }
      throw new McpStorageError("contended");
    },

    async prepareReview(b, tokenHash) {
      if (chars(b.clientId) < 1 || chars(b.clientId) > 2048 || !OPERATION.test(b.operationId) || !IDENTIFIER.test(b.cardId)
        || !validTimeZone(b.timeZone) || (b.choice !== "know" && b.choice !== "again") || !HEX64.test(tokenHash)) return { reason: "invalid_review" };
      let expected: string;
      try { expected = canonicalTimestamp(b.expectedUpdatedAt); } catch { return { reason: "invalid_review" }; }
      if (!await accountUsable(b.userId)) return { reason: "account_unavailable" };
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const previous = await sql(D1_MCP_SQL.grant, b.userId, b.operationId).first<Record<string, string | null>>();
        if (previous) {
          if (previous.client_id !== b.clientId || previous.card_id !== b.cardId || previous.expected_updated_at !== expected
            || previous.tz !== b.timeZone || previous.choice !== b.choice) return { reason: "operation_reused" };
          if (previous.receipt) return { ...parse(previous.receipt), replayed: true };
        }
        const card = await record(b.userId, "flashcard", b.cardId);
        if (!card || card.deleted_at !== null) return { reason: "learning_record_not_found" };
        if (card.updated_at !== expected) return { reason: "learning_version_conflict" };
        const now = nowMs(), expiry = now + 5 * 60_000;
        // Retrying lost issuance rotates an unconsumed capability; a completed one replays above.
        if (await commit([sql(D1_MCP_SQL.upsertGrant, b.userId, b.operationId, b.clientId, b.cardId, expected, b.timeZone, b.choice, tokenHash, micro(now), micro(expiry)),
          sql(D1_MCP_SQL.casGuard)])) {
          return { status: "review_ready", expiresAt: msText(expiry), cardId: b.cardId, operationId: b.operationId, choice: b.choice,
            expectedUpdatedAt: expected, timeZone: b.timeZone };
        }
      }
      throw new McpStorageError("contended");
    },

    async gradeReview(b, tokenHash, patch) {
      if (!OPERATION.test(b.operationId)) return { reason: "invalid_review" };
      if (!await accountUsable(b.userId)) return { reason: "account_unavailable" };
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const previous = await sql(D1_MCP_SQL.grant, b.userId, b.operationId).first<Record<string, string | null>>();
        // Validate the entire capability before revealing even an old receipt.
        if (!previous || previous.client_id !== b.clientId || previous.card_id !== b.cardId || !sameInstant(previous.expected_updated_at!, b.expectedUpdatedAt)
          || previous.tz !== b.timeZone || previous.choice !== b.choice || previous.token_hash !== tokenHash) return { reason: "review_grant_invalid" };
        if (previous.receipt) return { ...parse(previous.receipt), replayed: true };
        const now = nowMs();
        if (previous.expires_at! < micro(now)) return { reason: "review_grant_expired" };
        const card = await record(b.userId, "flashcard", b.cardId);
        if (!card || card.deleted_at !== null || !card.payload) return { reason: "learning_record_not_found" };
        if (card.updated_at !== previous.expected_updated_at) return { reason: "learning_version_conflict" };
        if (!validPatch(patch, card.payload)) return { reason: "invalid_review" };
        const stamp = Math.max(now, truncatedPlus(card.updated_at, 2));
        const body = sized({ ...card.payload, ...patch, updatedAt: msText(stamp) });
        const result = { status: "review_saved", cardId: b.cardId, operationId: b.operationId, choice: b.choice, updatedAt: msText(stamp),
          nextReview: patch!.nextReview, interval: patch!.interval, repetition: patch!.repetition, easiness: patch!.easiness,
          reviewCount: patch!.reviewCount, replayed: false };
        if (await commit([
          sql(D1_MCP_SQL.updateRecord, b.userId, "flashcard", b.cardId, card.revision, body.text, body.bytes, micro(stamp)), sql(D1_MCP_SQL.casGuard),
          sql(D1_MCP_SQL.completeGrant, b.userId, b.operationId, canonicalJson(result), tokenHash), sql(D1_MCP_SQL.casGuard),
        ])) return result;
      }
      throw new McpStorageError("contended");
    },

    async deleteUser(userId) {
      await db.batch(D1_MCP_SQL.deleteUser.map((text) => sql(text, userId)));
    },
  };
}

/** grade_mcp_review's patch checks: exactly the six scheduling fields, bounded integers, reviewCount + 1, a real date. */
function validPatch(patch: Record<string, unknown> | null, payload: Record<string, any>): patch is Record<string, any> {
  const keys = ["easiness", "repetition", "interval", "nextReview", "status", "reviewCount"];
  if (!isObject(patch) || Object.keys(patch).length !== 6 || Object.keys(patch).some((key) => !keys.includes(key))) return false;
  const { easiness, repetition, interval, reviewCount, nextReview, status } = patch;
  if (![easiness, repetition, interval, reviewCount].every((value) => typeof value === "number" && Number.isFinite(value))
    || typeof nextReview !== "string" || typeof status !== "string") return false;
  const stored = payload.reviewCount === undefined || payload.reviewCount === null ? "0"
    : typeof payload.reviewCount === "string" ? payload.reviewCount : JSON.stringify(payload.reviewCount);
  if (!/^[0-9]{1,10}$/.test(stored)) return false;
  const numbers = { easiness: easiness as number, repetition: repetition as number, interval: interval as number, reviewCount: reviewCount as number };
  if (numbers.easiness < 1.3 || numbers.easiness > 100 || numbers.repetition < 0 || numbers.repetition > 1e9 || numbers.interval < 1 || numbers.interval > 365000
    || numbers.reviewCount < 1 || numbers.reviewCount > 1e9 || !Number.isInteger(numbers.repetition) || !Number.isInteger(numbers.interval)
    || !Number.isInteger(numbers.reviewCount) || numbers.reviewCount !== Number(stored) + 1
    || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(nextReview) || status !== (numbers.interval >= 60 ? "mastered" : "active")) return false;
  const date = new Date(`${nextReview}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === nextReview;
}

type SelectionEnv = Pick<CloudflareEnv, "STUDY_RECORDS_STORE" | "STUDY_DB">;

/** Account checks prepare/grade_mcp_review make inside Postgres; on D1 they are read-only Supabase reads. */
export function supabaseAccountUsable(client: SupabaseClient) {
  return async (userId: string) => {
    const [{ data: user, error: userError }, restriction] = await Promise.all([
      client.auth.admin.getUserById(userId),
      client.from("account_restrictions").select("banned,deleting").eq("user_id", userId).maybeSingle(),
    ]);
    if (userError && !/not.?found/i.test(String(userError.message))) throw new McpStorageError("account_lookup");
    if (restriction.error) throw new McpStorageError("account_lookup");
    return Boolean(user?.user) && restriction.data?.banned !== true && restriction.data?.deleting !== true;
  };
}

/** Same switch as the rest of the study domain. readonly keeps reads and refuses MCP writes and reviews. */
export function selectMcpLearningStore(env: Partial<SelectionEnv>, client: SupabaseClient): McpLearningStore {
  const mode = studyRecordsStoreMode(env);
  if (mode === null) throw new HttpError(503, cloudServerCopy.backupUnavailable, "study_records_store_invalid");
  if (mode === "readonly") {
    const refuse = async (): Promise<never> => { throw new McpStorageError("study_records_readonly"); };
    return { ...createSupabaseMcpLearningStore(client), writeLearningState: refuse, prepareReview: refuse, gradeReview: refuse };
  }
  if (mode === "d1") {
    if (!env.STUDY_DB) throw new HttpError(503, cloudServerCopy.backupUnavailable, "study_records_store_unbound");
    return createD1McpLearningStore(env.STUDY_DB, { accountUsable: supabaseAccountUsable(client) });
  }
  return createSupabaseMcpLearningStore(client);
}

export const isMcpLearningStore = (value: unknown): value is McpLearningStore =>
  Boolean(value) && typeof (value as McpLearningStore).writeLearningState === "function";
