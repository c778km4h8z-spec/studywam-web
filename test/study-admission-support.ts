import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";

export async function admissionDatabase() {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema storage; create table auth.users(id uuid primary key,email text);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);`);
  for (const name of ["initial_schema", "subscription_runtime", "topup_runtime", "advance_credit_v2", "usage_refund_runtime",
    "advance_credit_v3", "payment_state_machine_v2", "payment_state_machine_v2_tighten", "community", "app_settings",
    "card_generation", "practice_generation", "deepseek_token_billing", "provider_token_billing_v2", "payment_release_closure",
    "subscription_billing_v3", "study_admission"]) {
    await db.exec(await readFile(new URL(`../supabase_${name}.sql`, import.meta.url), "utf8"));
  }
  return db;
}
let next = 0;
export async function admissionUser(db: PGlite, plan = "plus", expired = false, unlocked = false) {
  const id = `11111111-1111-4111-8111-${String(++next).padStart(12, "0")}`;
  await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${next}@example.test`]);
  await db.query(`update public.usage_entitlements set plan_key=$2, unlocked=$3, quota_limit=200,quota_used=0,
    period_started_at=now()-interval '2 days',period_ends_at=now()+($4::integer * interval '1 day') where user_id=$1`,
  [id, plan, unlocked, expired ? -1 : 30]);
  return id;
}
export async function admissionOrder(db: PGlite, id: string, expired: boolean) {
  const orderId = `order-${id}`;
  await db.query(`insert into public.payment_orders(order_id,user_id,status,amount_cents,currency,plan_key,payment_kind,advance_tier,expires_at,proof_path,submitted_at)
    values($1,$2::uuid,'pending_review',100,'CNY','pro','new','new',now()+($3::integer*interval '1 day'),$2::text||'/'||$1,now())`,
  [orderId,id,expired ? -1 : 1]);
}
export function admissionReadClient(db: PGlite): Pick<SupabaseClient, "from"> {
  return { from(table: string) {
    let userId: unknown;
    const query = { select() { return query; }, eq(key: string, value: unknown) { if (key === "user_id") userId = value; return query; },
      not() { return query; }, limit() { return query; }, abortSignal() { return query; },
      async maybeSingle() {
        if (!["usage_entitlements", "payment_orders"].includes(table)) throw new Error(`Unexpected table ${table}`);
        const result = await db.query<Record<string,unknown>>(`select * from public.${table} where user_id=$1 limit 1`, [userId]);
        const row = result.rows[0];
        if (row) for (const [key, value] of Object.entries(row)) if (value instanceof Date) row[key] = value.toISOString();
        return { data: row || null, error: null };
      } };
    return query;
  } } as unknown as Pick<SupabaseClient, "from">;
}
export async function admit(db: PGlite, user: string, key = crypto.randomUUID(), start = true, plans: string[] | null = null) {
  return (await db.query<Record<string, unknown>>(`select * from public.admit_study_answer($1,$2::text[],$3,'default',2,'deepseek','deepseek-flash',$4)`, [user,plans,key,start])).rows[0]!;
}
