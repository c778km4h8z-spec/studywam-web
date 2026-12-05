import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";

// PGlite 上的 Supabase 学习领域：契约测试拿它和 D1 版对照（docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md）。

/** Just enough of the supabase-js query builder for the Supabase study-domain stores, executed on PGlite. */
/** PostgREST column syntax to SQL: `payload->>key` and `payload->key` paths, `alias:expression` in select lists. */
const column = (expression: string) => expression.trim().replace(/(\w+)->>(\w+)/g, "$1->>'$2'").replace(/(\w+)->(\w+)/g, "$1->'$2'");
const selectList = (cols: string) => cols === "*" ? "*" : cols.split(",").map((part) => {
  const [alias, expression] = part.includes(":") ? part.split(":") : [null, part];
  return alias ? `${column(expression)} as "${alias.trim()}"` : column(expression);
}).join(", ");

export function pgClient(db: PGlite): SupabaseClient {
  const call = async (name: string, params: Record<string, unknown>) => {
    const keys = Object.keys(params);
    // Arrays go to Postgres arrays (text[]), objects to jsonb.
    const values = keys.map((key) => (params[key] !== null && typeof params[key] === "object" && !Array.isArray(params[key]) ? JSON.stringify(params[key]) : params[key]));
    try {
      const { rows } = await db.query<{ r: unknown }>(`select public.${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(", ")}) as r`, values);
      return { data: rows[0].r, error: null };
    } catch (error: any) { return { data: null, error: { code: error.code, message: error.message } }; }
  };
  // supabase-js returns a builder: awaitable, with abortSignal().
  const rpc = (name: string, params: Record<string, unknown>) => {
    const promise = call(name, params);
    return Object.assign(promise, { abortSignal: () => promise });
  };
  const from = (table: string) => {
    const state: { cols: string; where: string[]; params: unknown[]; order: string[]; range?: [number, number]; single?: boolean; upsert?: Record<string, unknown>; conflict?: string } =
      { cols: "*", where: [], params: [], order: [] };
    const ph = (value: unknown) => { state.params.push(value); return `$${state.params.length}`; };
    const run = async () => {
      try {
        if (state.upsert) {
          const cols = Object.keys(state.upsert);
          const values = cols.map((col) => ph(state.upsert![col]));
          await db.query(`insert into public.${table} (${cols.join(",")}) values (${values.join(",")})
            on conflict (${state.conflict}) do update set ${cols.map((col) => `${col} = excluded.${col}`).join(", ")}`, state.params);
          return { data: null, error: null };
        }
        // row_to_json prints timestamptz as PostgREST does, keeping microseconds.
        const sql = `select row_to_json(t) as r from (select ${selectList(state.cols)} from public.${table} where ${state.where.join(" and ")}${state.order.length ? ` order by ${state.order.join(", ")}` : ""}${state.range ? ` limit ${state.range[1] - state.range[0] + 1} offset ${state.range[0]}` : ""}) t`;
        const { rows } = await db.query<{ r: any }>(sql, state.params);
        const data = rows.map((row) => row.r);
        return { data: state.single ? data[0] ?? null : data, error: null };
      } catch (error) { return { data: null, error }; }
    };
    const builder: any = {
      select: (cols: string) => { state.cols = cols; return builder; },
      eq: (col: string, value: unknown) => { state.where.push(`${column(col)} = ${ph(value)}`); return builder; },
      abortSignal: () => builder,
      gt: (col: string, value: unknown) => { state.where.push(`${col} > ${ph(value)}`); return builder; },
      is: (col: string, value: null) => { state.where.push(`${col} is ${value === null ? "null" : "not null"}`); return builder; },
      in: (col: string, values: unknown[]) => { state.where.push(`${col} = any(${ph(values)})`); return builder; },
      order: (col: string, options: { ascending?: boolean } = {}) => { state.order.push(`${col} ${options.ascending === false ? "desc" : "asc"}`); return builder; },
      like: (col: string, pattern: string) => { state.where.push(`${col} like ${ph(pattern)}`); return builder; },
      not: (col: string, op: string, value: unknown) => { if (op !== "like") throw new Error(`unsupported not ${op}`); state.where.push(`${col} not like ${ph(value)}`); return builder; },
      range: (start: number, end: number) => { state.range = [start, end]; return builder; },
      upsert: (row: Record<string, unknown>, options: { onConflict: string }) => { state.upsert = row; state.conflict = options.onConflict; return builder; },
      maybeSingle: () => { state.single = true; return run(); },
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => run().then(resolve, reject),
    };
    return builder;
  };
  return { rpc, from } as unknown as SupabaseClient;
}

/** The study-domain SQL files in the order production applied them, with the given auth users. */
export async function postgresStudyDb(users: string[], files = ["cloud_backup", "notebooks", "cloud_backup_cas"], prelude = "") {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;`);
  if (prelude) await db.exec(prelude);
  for (const user of users) await db.query("insert into auth.users(id) values ($1)", [user]);
  for (const name of files) {
    await db.exec(await readFile(new URL(`../supabase_${name}.sql`, import.meta.url), "utf8"));
  }
  return db;
}
