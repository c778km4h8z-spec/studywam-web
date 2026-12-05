/**
 * Endpoints for the learning-memory migration scripts (see learningMemories.ts).
 *
 *  - postgresEndpoint(db)        any object with query(sql, params) -> { rows }: PGlite in tests, a `pg` client online.
 *  - supabaseClientEndpoint(c)   a supabase-js client created with the service_role key (online; bypasses RLS).
 *  - d1Endpoint(db)              any D1DatabaseLike: node:sqlite stand-in in tests, the D1 HTTP API online.
 *  - createD1HttpDatabase(...)   a D1DatabaseLike over Cloudflare's REST API (fetch is injectable).
 *
 * Nothing in this file opens a connection by itself.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { D1DatabaseLike, D1PreparedStatementLike } from "../../cloudflare/api/types.ts";
import { MEMORY_COLUMNS, normalizeRecord, type MemoryEndpoint, type MemoryRecord, type PageOptions } from "./learningMemories.ts";

export interface PostgresLike { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> }

const COLUMN_LIST = MEMORY_COLUMNS.join(", ");

export function postgresEndpoint(db: PostgresLike, label = "supabase"): MemoryEndpoint {
  const select = MEMORY_COLUMNS.map((column) => (column === "id" || column === "user_id" ? `${column}::text AS ${column}` : column)).join(", ");
  const assignments = MEMORY_COLUMNS.filter((column) => column !== "id").map((column) => `${column} = excluded.${column}`).join(", ");
  const placeholders = MEMORY_COLUMNS.map((column, i) => (column === "evidence" ? `$${i + 1}::jsonb` : `$${i + 1}`)).join(", ");
  return {
    label,
    async page({ after, limit, status }: PageOptions) {
      const { rows } = await db.query(
        `SELECT ${select} FROM public.learning_memories WHERE ($1::uuid IS NULL OR id > $1::uuid) AND ($2::text IS NULL OR status = $2) ORDER BY id LIMIT $3`,
        [after, status ?? null, limit]);
      return rows.map(normalizeRecord);
    },
    async upsert(rows) {
      for (const row of rows) {
        await db.query(`INSERT INTO public.learning_memories (${COLUMN_LIST}) VALUES (${placeholders}) ON CONFLICT (id) DO UPDATE SET ${assignments}`,
          MEMORY_COLUMNS.map((column) => (column === "evidence" ? JSON.stringify(row.evidence) : row[column])));
      }
    },
  };
}

export function supabaseClientEndpoint(client: SupabaseClient, label = "supabase"): MemoryEndpoint {
  return {
    label,
    async page({ after, limit, status }) {
      let query = client.from("learning_memories").select(COLUMN_LIST);
      if (after) query = query.gt("id", after);
      if (status) query = query.eq("status", status);
      const { data, error } = await query.order("id", { ascending: true }).limit(limit);
      if (error || !Array.isArray(data)) throw new Error("supabase_read_failed");
      return (data as unknown as Array<Record<string, unknown>>).map(normalizeRecord);
    },
    async upsert(rows) {
      const { error } = await client.from("learning_memories").upsert(rows, { onConflict: "id" });
      if (error) throw new Error("supabase_write_failed");
    },
  };
}

const D1_UPSERT = `INSERT INTO learning_memories (${COLUMN_LIST}) VALUES (${MEMORY_COLUMNS.map((_, i) => `?${i + 1}`).join(", ")})
ON CONFLICT(id) DO UPDATE SET ${MEMORY_COLUMNS.filter((column) => column !== "id").map((column) => `${column} = excluded.${column}`).join(", ")}`;
const D1_UPSERT_CHUNK = 25;

export function d1Endpoint(db: D1DatabaseLike, label = "d1"): MemoryEndpoint {
  return {
    label,
    async page({ after, limit, status }) {
      const { results } = await db.prepare(
        `SELECT ${COLUMN_LIST} FROM learning_memories WHERE (?1 IS NULL OR id > ?1) AND (?2 IS NULL OR status = ?2) ORDER BY id LIMIT ?3`,
      ).bind(after, status ?? null, limit).all<Record<string, unknown>>();
      return results.map(normalizeRecord);
    },
    async upsert(rows) {
      for (let i = 0; i < rows.length; i += D1_UPSERT_CHUNK) {
        const chunk: MemoryRecord[] = rows.slice(i, i + D1_UPSERT_CHUNK);
        await db.batch(chunk.map((row) => db.prepare(D1_UPSERT).bind(
          ...MEMORY_COLUMNS.map((column) => (column === "evidence" ? JSON.stringify(row.evidence) : row[column])))));
      }
    },
  };
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

/**
 * D1 through Cloudflare's REST API (POST /accounts/{account}/d1/database/{database}/query). The REST API has no
 * multi-statement transaction with bound parameters, so batch() runs the statements one after another; the copy
 * scripts only issue idempotent upserts, which is safe to repeat after a partial failure.
 * Needs an API token with D1 edit permission: create it, use it and delete it only with the user's approval.
 */
export function createD1HttpDatabase(config: { accountId: string; databaseId: string; apiToken: string; fetch?: FetchLike;
  /** Send batch() as ONE `{ batch: [...] }` request, which D1 runs as a single transaction (all or nothing). */
  atomicBatch?: boolean }): D1DatabaseLike {
  const doFetch: FetchLike = config.fetch ?? ((url, init) => fetch(url, init) as ReturnType<FetchLike>);
  const url = `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/d1/database/${config.databaseId}/query`;
  const run = async (sql: string, params: unknown[]) => {
    const response = await doFetch(url, { method: "POST", headers: { Authorization: `Bearer ${config.apiToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ sql, params }) });
    const body = await response.json();
    if (!response.ok || body?.success === false) {
      // D1's own error text (e.g. a constraint or RAISE message) only; never the SQL params.
      const reason = String(body?.errors?.[0]?.message ?? "").replace(/\s+/g, " ").slice(0, 200);
      throw new Error(`d1_http_failed:${response.status}${reason ? `:${reason}` : ""}`);
    }
    const first = body?.result?.[0] ?? {};
    return { results: (first.results ?? []) as Array<Record<string, unknown>>, meta: { changes: Number(first.meta?.changes ?? 0) } };
  };
  const statement = (sql: string, params: unknown[] = []): D1PreparedStatementLike & { sql: string; params: unknown[] } => ({
    sql, params,
    bind: (...values) => statement(sql, values.map((value) => (value === undefined ? null : value))),
    all: async <T>() => (await run(sql, params)) as unknown as { results: T[]; meta?: { changes?: number } },
    first: async <T>() => ((await run(sql, params)).results[0] as T | undefined) ?? null,
    run: async () => ({ meta: (await run(sql, params)).meta }),
  });
  return {
    prepare: (sql) => statement(sql),
    async batch<T>(list: D1PreparedStatementLike[]) {
      if (config.atomicBatch && list.length) {
        const items = list as Array<ReturnType<typeof statement>>;
        const response = await doFetch(url, { method: "POST", headers: { Authorization: `Bearer ${config.apiToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ batch: items.map(item => ({ sql: item.sql, params: item.params })) }) });
        const body = await response.json();
        if (!response.ok || body?.success === false) {
          const reason = String(body?.errors?.[0]?.message ?? "").replace(/\s+/g, " ").slice(0, 200);
          throw new Error(`d1_http_failed:${response.status}${reason ? `:${reason}` : ""}`);
        }
        const results = Array.isArray(body?.result) ? body.result : [];
        if (results.length !== items.length) throw new Error("d1_http_batch_result_count");
        return results.map((r: any) => ({ results: (r?.results ?? []) as T[], meta: { changes: Number(r?.meta?.changes ?? 0) } }));
      }
      const out = [];
      for (const item of list as Array<ReturnType<typeof statement>>) out.push((await run(item.sql, item.params)) as unknown as { results: T[]; meta?: { changes?: number } });
      return out;
    },
  };
}
