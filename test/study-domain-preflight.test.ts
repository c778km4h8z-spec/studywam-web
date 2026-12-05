import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { probeD1BatchSemantics, requireProbeApproval } from "../scripts/d1/study-domain-preflight.ts";

test("D1 probe checks changes(), view ABORT and rollback using only temporary probe objects", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const queries: string[] = [];
  await probeD1BatchSemantics({ async exec(sql) {
    queries.push(sql);
    if (sql.trimStart().startsWith("SELECT")) return sqlite.prepare(sql).all() as Array<Record<string, unknown>>;
    sqlite.exec("SAVEPOINT probe_query");
    try { sqlite.exec(sql); sqlite.exec("RELEASE probe_query"); }
    catch (error) { sqlite.exec("ROLLBACK TO probe_query"); sqlite.exec("RELEASE probe_query"); throw error; }
    return [];
  } }, "a".repeat(32));
  assert.deepEqual(sqlite.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'codex_c4_probe_%'").all(), []);
  assert.ok(queries.some(sql => sql.includes("WHERE changes() <> 1")));
  sqlite.close();
});

test("online probe refuses before reading credentials or opening a connection", () => {
  assert.throws(() => requireProbeApproval([]), /offline_by_default/);
  assert.throws(() => requireProbeApproval(["--confirm-online"]), /offline_by_default/);
  assert.doesNotThrow(() => requireProbeApproval(["--confirm-online", "--confirm-probe-ddl"]));
});

test("probe rejects a non-atomic multi-statement executor and removes its objects", async () => {
  const sqlite = new DatabaseSync(":memory:");
  await assert.rejects(probeD1BatchSemantics({ async exec(sql) {
    if (sql.trimStart().startsWith("SELECT")) return sqlite.prepare(sql).all() as Array<Record<string, unknown>>;
    sqlite.exec(sql);
    return [];
  } }, "b".repeat(32)), /d1_probe_failed_rollback/);
  assert.deepEqual(sqlite.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'codex_c4_probe_%'").all(), []);
  sqlite.close();
});

test("probe removes its objects after an unexpected write failure", async () => {
  const sqlite = new DatabaseSync(":memory:");
  await assert.rejects(probeD1BatchSemantics({ async exec(sql) {
    if (sql.includes("VALUES (1,0)")) throw new Error("injected_write_failure");
    if (sql.trimStart().startsWith("SELECT")) return sqlite.prepare(sql).all() as Array<Record<string, unknown>>;
    sqlite.exec(sql);
    return [];
  } }, "c".repeat(32)), /injected_write_failure/);
  assert.deepEqual(sqlite.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'codex_c4_probe_%'").all(), []);
  sqlite.close();
});

test("probe attempts every cleanup step if a DROP fails and reports the remaining object", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const drops:string[]=[];
  await assert.rejects(probeD1BatchSemantics({ async exec(sql) {
    if(sql.startsWith("DROP")) {
      drops.push(sql);
      if(sql.startsWith("DROP TRIGGER")) throw new Error("injected_drop_failure");
    }
    if(sql.trimStart().startsWith("SELECT"))return sqlite.prepare(sql).all() as Array<Record<string,unknown>>;
    sqlite.exec("SAVEPOINT probe_query");
    try{sqlite.exec(sql);sqlite.exec("RELEASE probe_query");}
    catch(error){sqlite.exec("ROLLBACK TO probe_query");sqlite.exec("RELEASE probe_query");throw error;}
    return [];
  } },"d".repeat(32)),/d1_probe_cleanup_incomplete:codex_c4_probe_/);
  assert.equal(drops.length,3);
  sqlite.close();
});
