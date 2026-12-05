import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("服务端读取表有显式 service_role 权限", async () => {
  const sql = await readFile(new URL("../supabase_service_role_grants.sql", import.meta.url), "utf8");

  for (const table of ["profiles", "admin_users"]) {
    assert.match(
      sql,
      new RegExp(`grant select on table public\\.${table} to service_role;`)
    );
  }

  assert.match(
    sql,
    /grant select on table public\.payment_orders to service_role;/
  );

  for (const table of ["usage_entitlements", "app_settings", "token_usage_ledger"]) {
    assert.match(
      sql,
      new RegExp(`grant select, insert, update on table public\\.${table} to service_role;`)
    );
  }

  for (const table of ["study_records", "study_backup_sync_state"]) {
    assert.match(
      sql,
      new RegExp(
        `grant select, insert, update, delete\\s+on table public\\.${table}\\s+to service_role;`,
        "m"
      )
    );
  }
});

test("基础建表和 token 账本迁移也保留显式授权", async () => {
  const [initialSchema, tokenBilling] = await Promise.all([
    readFile(new URL("../supabase_initial_schema.sql", import.meta.url), "utf8"),
    readFile(new URL("../supabase_deepseek_token_billing.sql", import.meta.url), "utf8"),
  ]);

  assert.match(
    initialSchema,
    /grant select on table public\.profiles to service_role;/
  );
  assert.match(
    initialSchema,
    /grant select on table public\.admin_users to service_role;/
  );
  assert.match(
    initialSchema,
    /grant select, insert, update on table public\.payment_orders to service_role;/
  );
  assert.match(
    initialSchema,
    /grant select, insert, update on table public\.usage_entitlements to service_role;/
  );
  assert.match(
    tokenBilling,
    /grant select, insert, update on table public\.token_usage_ledger to service_role;/
  );
  assert.match(
    tokenBilling,
    /grant execute on function public\.mark_deepseek_provider_started\(uuid, text\) to service_role;/
  );
  assert.match(
    tokenBilling,
    /grant execute on function public\.record_deepseek_provider_usage\(uuid, text, integer, integer, integer, integer, integer, boolean, boolean\) to service_role;/
  );
  assert.match(
    tokenBilling,
    /grant execute on function public\.reconcile_pending_deepseek_usage\(uuid, integer\) to service_role;/
  );
});
