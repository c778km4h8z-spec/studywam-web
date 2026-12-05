/**
 * D1 transaction-semantics probe. Online use creates only codex_c4_probe_*
 * objects, reads them, and drops them in finally. It never reads app tables.
 * Each online run needs separate user authorization. The REST endpoint must
 * accept the transaction script as a single request; otherwise exit nonzero.
 */
import { randomUUID } from "node:crypto";

export interface ProbeExecutor { exec(sql: string): Promise<Array<Record<string, unknown>>> }

export async function probeD1BatchSemantics(db: ProbeExecutor, nonce = randomUUID().replaceAll("-", "")): Promise<void> {
  if (!/^[a-f0-9]{32}$/.test(nonce)) throw new Error("invalid_probe_nonce");
  const base = `codex_c4_probe_${nonce}`;
  const view = `${base}_abort`;
  const trigger = `${base}_raise`;
  const drop = async () => {
    const failed:string[]=[];
    for(const [name,sql] of [[trigger,`DROP TRIGGER IF EXISTS ${trigger}`],
      [view,`DROP VIEW IF EXISTS ${view}`],[base,`DROP TABLE IF EXISTS ${base}`]] as const) {
      try { await db.exec(sql); } catch { failed.push(name); }
    }
    return failed;
  };
  let originalFailure:unknown;
  try {
    await db.exec(`CREATE TABLE ${base}(id INTEGER PRIMARY KEY, value INTEGER NOT NULL)`);
    await db.exec(`CREATE VIEW ${view} AS SELECT '' AS reason`);
    await db.exec(`CREATE TRIGGER ${trigger} INSTEAD OF INSERT ON ${view}
      BEGIN SELECT RAISE(ABORT,'cas_miss'); END`);
    await db.exec(`INSERT INTO ${base}(id,value) VALUES (1,0)`);
    let aborted = false;
    try {
      await db.exec(`UPDATE ${base} SET value=2 WHERE id=1;
        UPDATE ${base} SET value=1 WHERE id=99;
        INSERT INTO ${view}(reason) SELECT 'cas_miss' WHERE changes() <> 1;`);
    } catch (error) {
      aborted = /cas_miss/.test(String((error as Error)?.message ?? error));
    }
    if (!aborted) throw new Error("d1_probe_failed_zero_row_cas");
    const afterFailure = await db.exec(`SELECT value FROM ${base} WHERE id=1`);
    if (Number(afterFailure[0]?.value) !== 0) throw new Error("d1_probe_failed_rollback");
    await db.exec(`UPDATE ${base} SET value=1 WHERE id=1;
      INSERT INTO ${view}(reason) SELECT 'cas_miss' WHERE changes() <> 1;`);
    const afterSuccess = await db.exec(`SELECT value FROM ${base} WHERE id=1`);
    if (Number(afterSuccess[0]?.value) !== 1) throw new Error("d1_probe_failed_success_path");
  } catch(error) { originalFailure=error;throw error; }
  finally {
    const failed=await drop();
    if(failed.length)throw new Error(`d1_probe_cleanup_incomplete:${failed.join(",")};probe_result:${
      originalFailure ? String((originalFailure as Error)?.message??originalFailure) : "passed"}`);
  }
}

export function requireProbeApproval(args: string[]): void {
  if (!args.includes("--confirm-online") || !args.includes("--confirm-probe-ddl"))
    throw new Error("offline_by_default: separate approval is required before --confirm-online --confirm-probe-ddl");
}

function onlineExecutor(accountId: string, databaseId: string, token: string): ProbeExecutor {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
  return { async exec(sql) {
    const response = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sql }) });
    const body = await response.json() as Record<string, any>;
    if (!response.ok || body.success !== true || body.errors?.length) {
      throw new Error(`d1_probe_query_failed:${response.status}:${body.errors?.[0]?.message || "unknown"}`);
    }
    return (body.result?.at(-1)?.results ?? []) as Array<Record<string, unknown>>;
  } };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  try {
    requireProbeApproval(process.argv.slice(2));
    const need = (name: string) => {
      const value = process.env[name];
      if (!value) throw new Error(`missing_environment_variable:${name}`);
      return value;
    };
    await probeD1BatchSemantics(onlineExecutor(need("CF_ACCOUNT_ID"), need("CF_D1_DATABASE_ID"), need("CF_API_TOKEN")));
    console.log("D1 probe passed: zero-row CAS aborted, transaction rolled back, success path committed; probe objects removed");
  } catch (error) {
    console.error(`D1 probe failed: ${String((error as Error)?.message ?? error)}`);
    process.exitCode = 1;
  }
}
