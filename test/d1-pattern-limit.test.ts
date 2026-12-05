import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";

// Real D1 rejects any LIKE/GLOB pattern over 50 bytes ("LIKE or GLOB pattern too complex"); node:sqlite does not,
// so the other D1 tests cannot notice. 0014 rebuilt the three tables whose 107-byte timestamp GLOB blocked every insert.
const D1_PATTERN_LIMIT = 50;
const migrations = async () => (await readdir(new URL("../d1/", import.meta.url))).filter(name => /^\d{4}_.*\.sql$/.test(name)).sort();
const apply = async (db: DatabaseSync, name: string) => db.exec(await readFile(new URL(`../d1/${name}`, import.meta.url), "utf8"));
const schema = (db: DatabaseSync) => db.prepare("SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").all() as Array<{ type: string; name: string; sql: string }>;

test("final D1 schema has no LIKE/GLOB pattern over D1's 50-byte cap", async () => {
  const db = new DatabaseSync(":memory:");
  for (const name of await migrations()) await apply(db, name);
  const long = schema(db).flatMap(row => [...row.sql.matchAll(/\b(?:GLOB|LIKE)\s+'((?:[^']|'')*)'/gi)]
    .filter(match => Buffer.byteLength(match[1]!) > D1_PATTERN_LIMIT).map(() => `${row.type}:${row.name}`));
  assert.deepEqual(long, []);
  db.close();
});

test("0014 keeps rows, indexes, triggers and the exact timestamp rule", async () => {
  const db = new DatabaseSync(":memory:");
  const names = await migrations();
  const at = names.indexOf("0014_d1_glob_pattern_limit.sql");
  assert.ok(at > 0);
  for (const name of names.slice(0, at)) await apply(db, name);
  const t = "2026-10-20T01:02:03.123456Z";
  db.exec(`INSERT INTO study_records(id,user_id,record_type,local_id,subject,payload,payload_bytes,deleted_at,updated_at,created_at,revision)
      VALUES('00000000-0000-4000-8000-000000000001','u','flashcard','l1',NULL,'{"a":1}',7,NULL,'${t}','${t}',3);
    INSERT INTO notebook_study_settings VALUES('u','nb1','brief','${t}');
    INSERT INTO study_conversations VALUES('u','c1',2,'${"a".repeat(64)}','k','text','${t}');`);
  const tables = ["study_records", "notebook_study_settings", "study_conversations"];
  const dump = () => tables.map(table => db.prepare(`SELECT * FROM ${table}`).all());
  const others = () => schema(db).filter(row => row.type !== "table" || !tables.includes(row.name)).map(row => `${row.type}|${row.name}|${row.sql}`).sort();
  const before = dump(), objects = others();
  await apply(db, names[at]!); // 0014 itself; later migrations add objects of their own
  assert.deepEqual(dump(), before);
  assert.deepEqual(others(), objects);
  const settings = db.prepare("INSERT INTO notebook_study_settings VALUES('u2','nb1','',?)");
  for (const bad of ["2026-10-20T01:02:03.12345Z", "2026-10-20 01:02:03.123456Z", "2026-10-20T01:02:03.123456z",
    "2026-1a-20T01:02:03.123456Z", "2026-10-20T01:02:03,123456Z", "2026-10-20T01:02:03.123456ZZ"])
    assert.throws(() => settings.run(bad), /CHECK constraint failed/, bad);
  settings.run("1999-12-31T23:59:59.000000Z");
  assert.throws(() => db.exec(`UPDATE study_records SET deleted_at='2026-10-20T01:02:03Z'`), /CHECK constraint failed/);
  db.close();
});
