/**
 * HTTPS-only Supabase source for the study-domain copy/verify (2026-10-20). Reads PostgREST with the service_role
 * key instead of opening a Postgres TCP connection (the operator box only has HTTPS egress). Every column is
 * selected as `column::text`, i.e. Postgres' own text output, then reshaped to exactly what pgStudyEndpoint's
 * SELECT produces (to_char microsecond UTC timestamps, array_to_json arrays) and passed through the same fromPg.
 * Ordering matches `key::text COLLATE "C"`: each table is read whole (offset pages under the write freeze, row
 * count pinned by Content-Range) and sorted by UTF-8 bytes in memory. Read-only: put/remove throw.
 * Never imported by Worker code; the key is only sent as a header and never logged.
 */
import { compareKey, fromPg, rowKey, STUDY_TABLES, type StudyEndpoint, type StudyTable, type TableColumn } from "./studyDomainMigration.ts";
import { assertD1CutoverReady, assertZero, requireStudyOnlineApproval, type StudyOperation } from "./studyDomainOnline.ts";
import type { D1DatabaseLike } from "../../cloudflare/api/types.ts";
import { createD1HttpDatabase } from "./adapters.ts";
import { d1StudyEndpoint } from "./studyDomainMigration.ts";

export type RestFetch = (url: string, init: { method: string; headers: Record<string, string> }) =>
  Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;
export interface RestConfig { url: string; key: string; fetch?: RestFetch; pageSize?: number }
export interface SupabaseRest {
  get(path: string, params: Record<string, string>, options?: { offset?: number; limit?: number }): Promise<{ rows: Array<Record<string, unknown>>; total: number | null }>;
  count(path: string, params: Record<string, string>): Promise<number>;
  openapi(): Promise<Record<string, any>>;
  readonly pageSize: number;
}

export function createSupabaseRest(config: RestConfig): SupabaseRest {
  const doFetch: RestFetch = config.fetch ?? ((url, init) => fetch(url, init) as ReturnType<RestFetch>);
  const base = config.url.replace(/\/+$/, "");
  // New sb_secret_ keys go in apikey only; legacy JWT keys also need Authorization.
  const auth: Record<string, string> = config.key.startsWith("sb_") ? { apikey: config.key } : { apikey: config.key, Authorization: `Bearer ${config.key}` };
  const headers = (extra: Record<string, string> = {}) => ({ ...auth, ...extra });
  const total = (range: string | null): number | null => {
    const matched = range?.match(/\/(\d+|\*)$/);
    return !matched || matched[1] === "*" ? null : Number(matched[1]);
  };
  const failure = async (response: Awaited<ReturnType<RestFetch>>, path: string) => {
    let code = "";
    try { code = String(JSON.parse(await response.text())?.code ?? ""); } catch { /* body is not JSON */ }
    if (code === "42501") return new Error(`supabase_rest_forbidden:${path}`);
    return new Error(`supabase_rest_failed:${path}:${response.status}${code ? `:${code}` : ""}`);
  };
  const url = (path: string, params: Record<string, string>) => {
    const search = new URLSearchParams(params).toString();
    return `${base}/rest/v1/${path}${search ? `?${search}` : ""}`;
  };
  let spec: Promise<Record<string, any>> | undefined;
  return {
    pageSize: config.pageSize ?? 1000,
    async get(path, params, options = {}) {
      const query = { ...params };
      if (options.limit !== undefined) query.limit = String(options.limit);
      if (options.offset) query.offset = String(options.offset);
      const response = await doFetch(url(path, query), { method: "GET", headers: headers({ Prefer: "count=exact", Accept: "application/json" }) });
      if (!response.ok) throw await failure(response, path);
      const rows = JSON.parse(await response.text());
      if (!Array.isArray(rows)) throw new Error(`supabase_rest_not_array:${path}`);
      return { rows, total: total(response.headers.get("content-range")) };
    },
    async count(path, params) {
      const response = await doFetch(url(path, params), { method: "HEAD", headers: headers({ Prefer: "count=exact" }) });
      if (!response.ok) throw await failure(response, path);
      const value = total(response.headers.get("content-range"));
      if (value === null) throw new Error(`supabase_rest_count_unknown:${path}`);
      return value;
    },
    openapi() {
      spec ??= (async () => {
        const response = await doFetch(`${base}/rest/v1/`, { method: "GET", headers: headers({ Accept: "application/openapi+json" }) });
        if (!response.ok) throw await failure(response, "openapi");
        return JSON.parse(await response.text());
      })();
      return spec;
    },
  };
}

/** Every row of a table, all pages, under one pinned row count. Caller orders; offsets assume the write freeze. */
async function readAll(rest: SupabaseRest, path: string, params: Record<string, string>): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  let expected: number | null = null;
  while (true) {
    const { rows, total } = await rest.get(path, params, { offset: out.length, limit: rest.pageSize });
    if (total === null) throw new Error(`supabase_rest_count_unknown:${path}`);
    if (expected === null) expected = total;
    else if (total !== expected) throw new Error(`supabase_source_changed_during_read:${path}`);
    out.push(...rows);
    if (out.length > expected) throw new Error(`supabase_source_changed_during_read:${path}`);
    if (out.length === expected) return out;
    if (!rows.length) throw new Error(`supabase_source_changed_during_read:${path}`);
  }
}

/** PostgREST's OpenAPI `format` -> information_schema.columns.data_type, as pgStudyEndpoint.columns reports it. */
export function restColumnType(format: unknown): string {
  if (typeof format !== "string" || !format) throw new Error("rest_column_format_unknown");
  return format.endsWith("[]") ? "ARRAY" : format;
}
const ident = (name: string) => {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error("unsafe_column_name");
  return name;
};
/** Postgres timestamp(tz)::text (session TimeZone UTC) -> to_char(... AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'). */
export function restTimestamp(value: string, type: string): string {
  const matched = value.match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(\+00)?$/);
  const zoned = type === "timestamp with time zone";
  if (!matched || (zoned ? matched[4] !== "+00" : matched[4] !== undefined)) throw new Error("rest_timestamp_not_utc_text");
  return `${matched[1]}T${matched[2]}.${(matched[3] ?? "").padEnd(6, "0")}Z`;
}
/** integer[]::text ("{1,2}") -> array_to_json(...)::text ("[1,2]"). Other arrays are rejected, like toPg does. */
export function restIntegerArray(value: string): string {
  const matched = value.match(/^\{((?:-?\d+)(?:,-?\d+)*)?\}$/);
  if (!matched) throw new Error("rest_array_not_integer");
  return `[${matched[1] ?? ""}]`;
}
function fromRest(value: unknown, column: TableColumn): unknown {
  if (value === null) return fromPg(null, column);
  if (typeof value !== "string") throw new Error(`rest_text_encoding_required:${column.name}`);
  if (column.type.includes("timestamp")) return fromPg(restTimestamp(value, column.type), column);
  if (column.type === "ARRAY") return fromPg(restIntegerArray(value), column);
  return fromPg(value, column);
}

export function restStudyEndpoint(rest: SupabaseRest): StudyEndpoint {
  const snapshots = new Map<string, Array<{ key: string[]; row: Record<string, unknown> }>>();
  return { label: "supabase",
    async columns(table) {
      const definition = (await rest.openapi())?.definitions?.[table[0]];
      const properties = definition?.properties as Record<string, { format?: unknown }> | undefined;
      if (!properties || !Object.keys(properties).length) throw new Error(`missing_pg_table:${table[0]}`);
      const required = new Set<string>(Array.isArray(definition.required) ? definition.required : []);
      return Object.entries(properties).map(([name, property]) => ({ name: ident(name), type: restColumnType(property.format), nullable: !required.has(name) }));
    },
    async page(table, columns, after, limit) {
      const signature = `${table[0]}|${columns.map(column => `${column.name}:${column.type}`).join(",")}`;
      if (!after) {
        const rows = await readAll(rest, table[0], {
          select: columns.map(column => `${ident(column.name)}::text`).join(","),
          order: table[1].map(key => `${ident(key)}.asc`).join(","),
        });
        const converted = rows.map(raw => {
          const row = Object.fromEntries(columns.map(column => {
            if (!(column.name in raw)) throw new Error(`missing_column:${column.name}`);
            return [column.name, fromRest(raw[column.name], column)];
          }));
          return { key: rowKey(table, row), row };
        }).sort((a, b) => compareKey(a.key, b.key));
        for (let i = 1; i < converted.length; i++)
          if (compareKey(converted[i - 1]!.key, converted[i]!.key) === 0) throw new Error(`duplicate_primary_key:${table[0]}`);
        snapshots.set(signature, converted);
      }
      const snapshot = snapshots.get(signature);
      if (!snapshot) throw new Error("rest_snapshot_missing");
      if (after && after.length !== table[1].length) throw new Error("invalid_cursor");
      let start = 0;
      if (after) { let high = snapshot.length; while (start < high) { const mid = (start + high) >> 1; if (compareKey(snapshot[mid]!.key, after) <= 0) start = mid + 1; else high = mid; } }
      return snapshot.slice(start, start + limit).map(entry => ({ ...entry.row }));
    },
    async put() { throw new Error("supabase_rest_source_is_read_only"); },
    async remove() { throw new Error("supabase_rest_source_is_read_only"); },
  };
}

/** sb_secret_ keys are service_role; legacy JWT keys must say role=service_role. Only the claim is inspected. */
export function assertServiceRoleKey(key: string): void {
  if (key.startsWith("sb_secret_")) return;
  const payload = key.split(".")[1];
  let role: unknown;
  try { role = payload ? JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))?.role : undefined; } catch { role = undefined; }
  if (role !== "service_role") throw new Error("service_role_key_required");
}

/** Tables the key cannot SELECT (42501). The cutover refuses to start unless this is empty. */
export async function unreadableStudyTables(rest: SupabaseRest, tables: readonly StudyTable[] = STUDY_TABLES): Promise<StudyTable[]> {
  const out: StudyTable[] = [];
  for (const table of tables) {
    try { await rest.get(table[0], { select: table[1].map(ident).join(",") }, { limit: 0 }); }
    catch (error) { if (/^supabase_rest_forbidden:/.test(String((error as Error)?.message))) out.push(table); else throw error; }
  }
  return out;
}

const SCAN_OPEN = "in.(reserved,provider_started,provider_completed)";
/**
 * assertStudyCutoverReady over HTTPS: same gate, D1 runtime and drain conditions. `session_user='postgres'` cannot
 * be asked over PostgREST; assertServiceRoleKey plus service_role's BYPASSRLS gives the same "sees every row" read.
 * `skipGate` exists only for rehearsals against a scratch D1 (the live gate stays open).
 */
export async function assertStudyCutoverReadyRest(rest: SupabaseRest, d1: D1DatabaseLike, operation: StudyOperation,
  options: { skipGate?: boolean } = {}): Promise<void> {
  if (!options.skipGate) {
    const { rows } = await rest.get("study_domain_write_gate", { select: "state", id: "eq.1" });
    if (rows.length !== 1) throw new Error("preflight_pg_result_unknown");
    if (rows[0]!.state !== "frozen") throw new Error("supabase_gate_not_frozen");
  }
  const counts: Record<string, number> = {
    recognition: await rest.count("notebook_material_recognition_pages", {
      or: "(status.in.(running,provider_completed,unknown),and(status.eq.queued,approved_at.not.is.null),billing_status.in.(reserved,provider_started,provider_completed))" }),
    pending_assets: await rest.count("notebook_material_assets", { status: "eq.pending" }),
    pending_materials: await rest.count("notebook_materials", { status: "in.(pending,extracting,deleting)" }),
    scan_ledger: await rest.count("token_usage_ledger", { reservation_key: "like.scan:*", status: SCAN_OPEN }),
  };
  const receipts = await readAll(rest, "notebook_scan_billing_receipts", {
    select: "reservation_key,user_id,reserve_result,ok:reserve_result->>ok,reason:reserve_result->>reason", order: "reservation_key.asc,user_id.asc" });
  let unreserved = 0;
  if (receipts.length) {
    const ledger = await readAll(rest, "token_usage_ledger", { select: "reservation_key,user_id", order: "reservation_key.asc,user_id.asc" });
    const known = new Set(ledger.map(row => JSON.stringify([row.reservation_key, row.user_id])));
    for (const receipt of receipts) {
      if (known.has(JSON.stringify([receipt.reservation_key, receipt.user_id]))) continue;
      const value = receipt.reserve_result;
      const isObject = typeof value === "object" && value !== null && !Array.isArray(value);
      const reason = typeof receipt.reason === "string" ? receipt.reason.replace(/^ +| +$/g, "") : "";
      if (!(isObject && receipt.ok === "false" && reason.length > 0)) unreserved++;
    }
  }
  counts.unreserved_receipts = unreserved;
  for (const [name, value] of Object.entries(counts)) assertZero(`supabase_${name}`, value);
  await assertD1CutoverReady(d1, operation);
}

/** wrangler.jsonc's production study D1. --rehearsal refuses to write it. */
export const LIVE_STUDY_D1_ID = "YOUR_D1_DATABASE_ID";

/**
 * CLI connection for `--source=rest`. Real runs need the same operator proofs as the pg path. `--rehearsal` swaps the
 * freeze/drain proofs for a scratch-D1 guard: it skips the (open) Supabase gate check, skips tables the key may not
 * read and reports them, and never accepts the live D1 id.
 */
export async function connectStudyRest(args: string[], operation: "copy" | "verify"): Promise<{
  d1: D1DatabaseLike; supabase: StudyEndpoint; destination: StudyEndpoint; tables: StudyTable[]; skipped: StudyTable[]; close(): Promise<void>;
}> {
  const rehearsal = args.includes("--rehearsal");
  if (rehearsal) {
    if (!args.includes("--confirm-online") || !args.includes(`--confirm-${operation}`))
      throw new Error("offline_by_default: --rehearsal still needs --confirm-online and --confirm-" + operation);
  } else {
    requireStudyOnlineApproval(args, operation);
  }
  const need = (name: string) => { const value = process.env[name]; if (!value) throw new Error(`missing_environment_variable:${name}`); return value; };
  const key = need("SUPABASE_SERVICE_ROLE_KEY");
  assertServiceRoleKey(key);
  const databaseId = need("CF_D1_DATABASE_ID");
  if (rehearsal && databaseId === LIVE_STUDY_D1_ID) throw new Error("rehearsal_refuses_live_d1");
  const rest = createSupabaseRest({ url: need("SUPABASE_URL"), key });
  const d1 = createD1HttpDatabase({ accountId: need("CF_ACCOUNT_ID"), databaseId, apiToken: need("CF_API_TOKEN"), atomicBatch: true });
  const skipped = await unreadableStudyTables(rest);
  if (skipped.length && !rehearsal) throw new Error(`supabase_rest_forbidden:${skipped.map(table => table[0]).join(",")}`);
  await assertStudyCutoverReadyRest(rest, d1, operation, { skipGate: rehearsal });
  return { d1, supabase: restStudyEndpoint(rest), destination: d1StudyEndpoint(d1),
    tables: STUDY_TABLES.filter(table => !skipped.includes(table)), skipped, close: async () => {} };
}
