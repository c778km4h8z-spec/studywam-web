import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

type Snapshot = {
  id: string;
  subject: string | null;
  payload: Record<string, unknown>;
  deleted_at: string | null;
  updated_at: string;
  created_at: string;
};
type Proposed = Omit<Snapshot, "id">;
const firstUser = "11111111-1111-4111-8111-111111111111";
const secondUser = "22222222-2222-4222-8222-222222222222";
const signature = "public.study_backup_compare_and_set(uuid,text,text,jsonb,jsonb)";
const pruneSignature = "public.study_backup_prune_history(uuid,timestamptz)";
const baseTime = "2026-10-13T10:00:00.123456Z";
const proposal = (payload: Record<string, unknown> = { value: "first" }): Proposed => ({
  subject: null, payload, deleted_at: null, updated_at: baseTime, created_at: baseTime,
});
const db = new PGlite();
await db.exec(`set time zone 'UTC';
  -- Keep timestamptz text deterministic while retaining PostgreSQL microseconds.
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth; create table auth.users(id uuid primary key);
  create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
  insert into auth.users(id) values ('${firstUser}'), ('${secondUser}');`);
for (const name of ["cloud_backup", "notebooks", "cloud_backup_cas"]) {
  await db.exec(await readFile(new URL(`../supabase_${name}.sql`, import.meta.url), "utf8"));
}
test.after(() => db.close());

async function cas(localId: string, expected: Snapshot | null, record: Proposed, recordType = "history", userId = firstUser) {
  const result = await db.query<{ result: { applied: boolean } }>(
    "select public.study_backup_compare_and_set($1::uuid,$2,$3,$4::jsonb,$5::jsonb) as result",
    [userId, recordType, localId, expected === null ? null : JSON.stringify(expected), JSON.stringify(record)],
  );
  return result.rows[0]!.result;
}
async function snapshot(localId: string, recordType = "history", userId = firstUser) {
  // Read JSONB directly, preserving Postgres microseconds that JS Date loses.
  const result = await db.query<{ snapshot: Snapshot }>(`select jsonb_build_object(
    'id',id,'subject',subject,'payload',payload,'deleted_at',deleted_at,
    'updated_at',updated_at,'created_at',created_at) as snapshot
    from public.study_records where user_id=$1 and record_type=$2 and local_id=$3`,
  [userId, recordType, localId]);
  return result.rows[0]?.snapshot ?? null;
}
async function prune(userId: string, deletedAt = "2026-10-13T23:00:00.123456Z") {
  const result = await db.query<{ result: number }>(
    "select public.study_backup_prune_history($1::uuid,$2::timestamptz) as result", [userId, deletedAt],
  );
  return result.rows[0]!.result;
}
async function retentionUser(count: number, tiedTimestamps = false) {
  const userId = crypto.randomUUID();
  await db.query("insert into auth.users(id) values($1)", [userId]);
  await db.query(`insert into public.study_records(id,user_id,record_type,local_id,subject,payload,updated_at,created_at)
    select ('33333333-3333-4333-8333-'||lpad(n::text,12,'0'))::uuid,$1::uuid,'history','retention-'||n,
      'math', jsonb_build_object('answer',n),$2::timestamptz+(case when $3 then 0 else n end)*interval '1 second',$2::timestamptz
      from generate_series(1,$4) n`, [userId, baseTime, tiedTimestamps, count]);
  return userId;
}

test("absent-row CAS inserts once, ignores record-supplied identity, and is isolated by account and type", async () => {
  const original = proposal();
  const recordWithIdentity = { ...original, user_id: secondUser, local_id: "wrong", record_type: "mistake" };
  assert.deepEqual(await cas("insert", null, recordWithIdentity), { applied: true });
  assert.deepEqual(await cas("insert", null, proposal({ value: "stale" })), { applied: false });
  assert.deepEqual((await snapshot("insert"))!.payload, original.payload);
  assert.equal(await snapshot("wrong", "mistake", secondUser), null);
  assert.deepEqual(await cas("insert", null, proposal({ account: "second" }), "history", secondUser), { applied: true });
  assert.deepEqual(await cas("insert", null, proposal({ type: "mistake" }), "mistake"), { applied: true });
});

test("matching full snapshot updates while preserving the server record id", async () => {
  await cas("update", null, proposal());
  const expected = (await snapshot("update"))!;
  const next = { ...proposal({ value: "complete" }), subject: "math", updated_at: "2026-10-13T10:01:00.123456Z" };
  assert.deepEqual(await cas("update", expected, next), { applied: true });
  const current = (await snapshot("update"))!;
  assert.equal(current.id, expected.id);
  assert.deepEqual(current.payload, next.payload);
  assert.equal(current.subject, "math");
  assert.deepEqual(await cas("update", expected, proposal({ value: "old" })), { applied: false });
  assert.deepEqual((await snapshot("update"))!.payload, next.payload);
});

test("queued contenders using the same snapshot cannot both apply", async () => {
  // PGlite queues one connection. This proves stale-snapshot CAS semantics,
  // not a real PostgreSQL multi-connection lock-contention schedule.
  await cas("contenders", null, proposal());
  const expected = (await snapshot("contenders"))!;
  const results = await Promise.all([
    cas("contenders", expected, proposal({ winner: "a" })),
    cas("contenders", expected, proposal({ winner: "b" })),
  ]);
  assert.equal(results.filter((result) => result.applied).length, 1);
  const current = (await snapshot("contenders"))!;
  assert.deepEqual(current.payload, results[0]!.applied ? { winner: "a" } : { winner: "b" });
  assert.deepEqual(await cas("contenders", current, proposal({ winner: "recomputed" })), { applied: true });
});

for (const [field, changed] of [
  ["id", "33333333-3333-4333-8333-333333333333"],
  ["subject", "changed"],
  ["payload", { value: "other device", nested: { retained: true } }],
  ["deleted_at", "2026-10-13T11:00:00.123456Z"],
  ["updated_at", "2026-10-13T10:00:00.123457Z"],
  ["created_at", "2026-10-12T10:00:00.123456Z"],
] as const) {
  test(`CAS compares ${field}, including changes without a logical timestamp increase`, async () => {
    const localId = `field-${field}`;
    await cas(localId, null, proposal());
    const expected = (await snapshot(localId))!;
    const mismatched = { ...expected, [field]: changed } as Snapshot;
    assert.deepEqual(await cas(localId, mismatched, proposal({ overwritten: true })), { applied: false });
    assert.deepEqual(await snapshot(localId), expected);
  });
}

test("snapshot timestamps compare as instants without dropping microseconds or requiring the same text format", async () => {
  await cas("timestamps", null, proposal());
  const expected = (await snapshot("timestamps"))!;
  const equivalent = { ...expected, updated_at: "2026-10-13T12:00:00.123456+02:00", created_at: baseTime };
  assert.deepEqual(await cas("timestamps", equivalent, proposal({ value: "same instant" })), { applied: true });
  const current = (await snapshot("timestamps"))!;
  assert.deepEqual(await cas("timestamps", { ...current, updated_at: "2026-10-13T10:00:00.123Z" }, proposal()), { applied: false });
});

test("a legacy insert after an absent read and a legacy update after a snapshot read cause conflicts", async () => {
  const staleAbsent: Snapshot | null = null;
  await db.query(`insert into public.study_records(user_id,record_type,local_id,payload,updated_at,created_at)
    values($1,'history','legacy-insert',$2::jsonb,$3::timestamptz,$3::timestamptz)`,
  [firstUser, JSON.stringify({ value: "legacy winner" }), baseTime]);
  assert.deepEqual(await cas("legacy-insert", staleAbsent, proposal({ value: "stale" })), { applied: false });
  const before = (await snapshot("legacy-insert"))!;
  await db.query("update public.study_records set payload=$2::jsonb where id=$1", [before.id, JSON.stringify({ value: "legacy edit" })]);
  assert.deepEqual(await cas("legacy-insert", before, proposal()), { applied: false });
  assert.deepEqual((await snapshot("legacy-insert"))!.payload, { value: "legacy edit" });
});

test("insert conflict at the actual write preserves the winner instead of using an unconditional upsert", async () => {
  // A local trigger injects a competing insert after the RPC's absent SELECT.
  // This exercises ON CONFLICT without claiming multi-connection coverage.
  await db.exec(`create function public.test_backup_insert_race() returns trigger language plpgsql as $$ begin
    if new.local_id='insert-race' and new.payload->>'writer'='cas' then
      insert into public.study_records(user_id,record_type,local_id,subject,payload,deleted_at,updated_at,created_at)
        values(new.user_id,new.record_type,new.local_id,new.subject,'{"writer":"legacy"}'::jsonb,
          new.deleted_at,new.updated_at,new.created_at);
    end if;
    return new;
  end $$;
  create trigger test_backup_insert_race before insert on public.study_records
    for each row execute function public.test_backup_insert_race();`);
  try {
    assert.deepEqual(await cas("insert-race", null, proposal({ writer: "cas" })), { applied: false });
    assert.deepEqual((await snapshot("insert-race"))!.payload, { writer: "legacy" });
  } finally {
    await db.exec("drop trigger test_backup_insert_race on public.study_records; drop function public.test_backup_insert_race()");
  }
});

test("tombstone changes conflict and the Worker can explicitly apply a deletion using its matching snapshot", async () => {
  await cas("deleted", null, proposal());
  const expected = (await snapshot("deleted"))!;
  const tombstone = { ...proposal({}), subject: null, deleted_at: "2026-10-13T11:00:00.123456Z", updated_at: "2026-10-13T11:00:00.123456Z" };
  assert.deepEqual(await cas("deleted", expected, tombstone), { applied: true });
  assert.deepEqual(await cas("deleted", expected, proposal({ value: "resurrection" })), { applied: false });
  assert.equal((await snapshot("deleted"))!.deleted_at, "2026-10-13T11:00:00.123456+00:00");
});

test("missing and deleted/reinserted records do not match an earlier snapshot", async () => {
  await cas("replaced", null, proposal());
  const expected = (await snapshot("replaced"))!;
  await db.query("delete from public.study_records where id=$1", [expected.id]);
  assert.deepEqual(await cas("replaced", expected, proposal()), { applied: false });
  assert.deepEqual(await cas("replaced", null, proposal()), { applied: true });
  assert.notEqual((await snapshot("replaced"))!.id, expected.id);
  assert.deepEqual(await cas("replaced", expected, proposal({ stale: true })), { applied: false });
});

test("notebook union stays an application responsibility; CAS preserves the supplied payload exactly", async () => {
  const notebook = { id: "notebook", questions: [{ id: "q1" }], customFields: { source: "merged by Worker" } };
  assert.deepEqual(await cas("notebook", null, proposal(notebook), "notebook"), { applied: true });
  assert.deepEqual((await snapshot("notebook", "notebook"))!.payload, notebook);
});

test("invalid identities, partial snapshots, non-object payloads and non-finite timestamps cannot write", async () => {
  for (const [type, localId] of [["unknown", "invalid"], ["history", ""], ["history", "  "], ["history", "x".repeat(257)]] as const) {
    await assert.rejects(cas(localId, null, proposal(), type), /invalid study backup identity/);
  }
  await assert.rejects(cas("missing-user", null, proposal(), "history", null as unknown as string), /invalid study backup identity/);
  for (const invalid of [null, {}, { ...proposal(), subject: 42 }, { ...proposal(), subject: "x".repeat(81) },
    { ...proposal(), payload: [] }, { ...proposal(), payload: null }, { ...proposal(), deleted_at: 42 },
    { ...proposal(), updated_at: null }, { ...proposal(), created_at: null }, { ...proposal(), updated_at: "infinity" }]) {
    await assert.rejects(cas("invalid-proposal", null, invalid as unknown as Proposed), /invalid study backup proposed/);
  }
  await cas("invalid-snapshot", null, proposal());
  const expected = (await snapshot("invalid-snapshot"))!;
  for (const invalid of [{}, { ...expected, id: null }, { ...expected, subject: 42 }, { ...expected, deleted_at: 42 },
    { ...expected, updated_at: null }, { ...expected, created_at: "infinity" }]) {
    await assert.rejects(cas("invalid-snapshot", invalid as unknown as Snapshot, proposal()), /invalid study backup expected/);
  }
  const { subject: _subject, ...partial } = expected;
  await assert.rejects(cas("invalid-snapshot", partial as Snapshot, proposal()), /invalid study backup expected snapshot/);
  assert.deepEqual(await snapshot("invalid-snapshot"), expected);
  assert.equal(await snapshot("invalid-proposal"), null);
});

test("payload and per-type limits remain enforced, including tombstones, and existing records still update at the limit", async () => {
  await assert.rejects(cas("oversized", null, proposal({ content: "x".repeat(100 * 1024) }), "flashcard"), /payload exceeds 100 KiB/);
  assert.equal(await snapshot("oversized", "flashcard"), null);
  await db.query(`insert into public.study_records(user_id,record_type,local_id,payload,deleted_at)
    select $1::uuid,'flashcard','limit-'||n,'{}'::jsonb,
      case when n=5000 then now() else null end from generate_series(1,5000) n`, [secondUser]);
  await assert.rejects(cas("limit-over", null, proposal(), "flashcard", secondUser), /per-user record limit reached/);
  const expected = (await snapshot("limit-1", "flashcard", secondUser))!;
  assert.deepEqual(await cas("limit-1", expected, proposal({ valid: "update at cap" }), "flashcard", secondUser), { applied: true });
  assert.deepEqual(await cas("other-type", null, proposal(), "mistake", secondUser), { applied: true });
});

test("CAS writes roll back with the caller transaction", async () => {
  await db.exec("begin");
  try {
    assert.deepEqual(await cas("rollback", null, proposal()), { applied: true });
  } finally {
    await db.exec("rollback");
  }
  assert.equal(await snapshot("rollback"), null);
});

test("history prune retains the latest 30 active rows, counts actual writes, and isolates accounts and types", async () => {
  const userId = await retentionUser(40);
  try {
    await cas("other-type", null, proposal({ retained: true }), "mistake", userId);
    for (const localId of ["already-deleted-1", "already-deleted-2"]) {
      await cas(localId, null, { ...proposal({}), deleted_at: baseTime }, "history", userId);
    }
    const otherAccount = await snapshot("insert");
    assert.equal(await prune(userId), 10);
    const rows = (await db.query<{ local_id: string; subject: string | null; payload: Record<string, unknown>; deleted: boolean }>(
      "select local_id,subject,payload,deleted_at is not null as deleted from public.study_records where user_id=$1 and record_type='history' order by local_id", [userId],
    )).rows;
    assert.equal(rows.filter((row) => !row.deleted).length, 30);
    for (let n = 1; n <= 40; n++) {
      const row = rows.find((value) => value.local_id === `retention-${n}`)!;
      assert.equal(row.deleted, n <= 10);
      assert.equal(row.subject, n <= 10 ? null : "math");
      assert.deepEqual(row.payload, n <= 10 ? {} : { answer: n });
    }
    assert.equal(await prune(userId), 0);
    assert.deepEqual(await snapshot("insert"), otherAccount);
    assert.deepEqual((await snapshot("other-type", "mistake", userId))!.payload, { retained: true });
  } finally {
    await db.query("delete from auth.users where id=$1", [userId]);
  }
});

test("history retention ranks current rows after a newer CAS reply, protecting that reply from the old prune position", async () => {
  const userId = await retentionUser(31);
  try {
    const earliest = (await snapshot("retention-1", "history", userId))!;
    const complete = { ...proposal({ answer: "new complete reply" }), updated_at: "2026-10-13T12:00:00.123456Z" };
    assert.deepEqual(await cas("retention-1", earliest, complete, "history", userId), { applied: true });
    assert.equal(await prune(userId), 1);
    const retained = (await snapshot("retention-1", "history", userId))!;
    assert.equal(retained.deleted_at, null);
    assert.deepEqual(retained.payload, complete.payload);
    assert.notEqual((await snapshot("retention-2", "history", userId))!.deleted_at, null);
  } finally {
    await db.query("delete from auth.users where id=$1", [userId]);
  }
});

test("history retention resolves timestamp ties by descending server id and rejects invalid inputs", async () => {
  const userId = await retentionUser(32, true);
  try {
    assert.equal(await prune(userId), 2);
    assert.notEqual((await snapshot("retention-1", "history", userId))!.deleted_at, null);
    assert.notEqual((await snapshot("retention-2", "history", userId))!.deleted_at, null);
    assert.equal((await snapshot("retention-3", "history", userId))!.deleted_at, null);
    await assert.rejects(prune(null as unknown as string), /invalid study backup history prune arguments/);
    await assert.rejects(prune(userId, null as unknown as string), /invalid study backup history prune arguments/);
    await assert.rejects(prune(userId, "infinity"), /invalid study backup history prune arguments/);
  } finally {
    await db.query("delete from auth.users where id=$1", [userId]);
  }
});

test("history prune tombstones remain strictly later in browser milliseconds even when a device clock is in the future", async () => {
  const userId = await retentionUser(31);
  try {
    await db.query("update public.study_records set updated_at=$2::timestamptz+substring(local_id from 11)::integer*interval '1 second' where user_id=$1",
      [userId, "2030-01-01T10:00:00.123456Z"]);
    const before = (await snapshot("retention-1", "history", userId))!;
    assert.equal(await prune(userId), 1);
    const after = (await snapshot("retention-1", "history", userId))!;
    assert.equal(Date.parse(after.updated_at), Date.parse(before.updated_at) + 1);
    assert.equal(after.deleted_at, after.updated_at);
    assert.equal(after.created_at, before.created_at);
  } finally {
    await db.query("delete from auth.users where id=$1", [userId]);
  }
});

test("migration repeats without changing rows or grants; only service_role executes the invoker RPC", async () => {
  const before = await snapshot("insert");
  await db.exec(await readFile(new URL("../supabase_cloud_backup_cas.sql", import.meta.url), "utf8"));
  assert.deepEqual(await snapshot("insert"), before);
  for (const functionSignature of [signature, pruneSignature]) {
    const flags = (await db.query<{ security_definer: boolean; config: string[] }>(`select prosecdef as security_definer, proconfig as config
      from pg_proc where oid=$1::regprocedure`, [functionSignature])).rows[0]!;
    assert.equal(flags.security_definer, false);
    assert.deepEqual(flags.config, ["search_path=\"\""]);
  }
  for (const role of ["anon", "authenticated", "service_role"]) {
    for (const functionSignature of [signature, pruneSignature]) {
      const allowed = (await db.query<{ allowed: boolean }>("select has_function_privilege($1,$2,'EXECUTE') as allowed", [role, functionSignature])).rows[0]!.allowed;
      assert.equal(allowed, role === "service_role");
    }
    await db.exec(`set role ${role}`);
    try {
      if (role === "service_role") {
        assert.deepEqual(await cas("role-write", null, proposal()), { applied: true });
        assert.equal(await prune(firstUser), 0);
      } else {
        await assert.rejects(cas(`role-${role}`, null, proposal()), /permission denied for function study_backup_compare_and_set/);
        await assert.rejects(prune(firstUser), /permission denied for function study_backup_prune_history/);
      }
    } finally {
      await db.exec("reset role");
    }
  }
});
