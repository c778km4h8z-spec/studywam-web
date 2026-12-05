import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { createTestD1 } from "./support-d1.ts";
import { STUDY_TABLES, pgStudyEndpoint, studyRows, type StudyTable } from "../scripts/d1/studyDomainMigration.ts";
import { assertServiceRoleKey, assertStudyCutoverReadyRest, createSupabaseRest, restIntegerArray, restStudyEndpoint,
  restTimestamp, unreadableStudyTables, type RestFetch } from "../scripts/d1/studyDomainRest.ts";

const table = STUDY_TABLES.find(entry => entry[0] === "study_conversation_receipts")! as StudyTable;
const response = (status: number, body: unknown, range?: string) => ({
  ok: status >= 200 && status < 300, status, headers: { get: (name: string) => (name.toLowerCase() === "content-range" ? range ?? null : null) },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

/** PostgREST stand-in over PGlite: casts in `select`, limit/offset, Content-Range. Rows come back in DESC order to
 * prove the adapter does its own byte ordering instead of trusting the server collation. */
function fakePostgrest(pg: PGlite, calls: string[] = []): RestFetch {
  return async (url, init) => {
    assert.equal(init.headers.apikey, "sb_secret_test");
    assert.equal(init.headers.Authorization, undefined);
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/^\/rest\/v1\/?/, "");
    calls.push(path);
    if (!path) {
      const { rows } = await pg.query<{ name: string; format: string; notnull: boolean }>(`SELECT a.attname AS name,
        format_type(a.atttypid,a.atttypmod) AS format,a.attnotnull AS notnull FROM pg_attribute a
        WHERE a.attrelid='public.${table[0]}'::regclass AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`);
      return response(200, { definitions: { [table[0]]: { required: rows.filter(r => r.notnull).map(r => r.name),
        properties: Object.fromEntries(rows.map(r => [r.name, { format: r.format }])) } } });
    }
    const select = parsed.searchParams.get("select")!.split(",").map(item => {
      const [name, cast] = item.split("::");
      assert.match(name!, /^[a-z_]+$/);
      return cast ? `${name}::${cast} AS ${name}` : name;
    });
    const limit = Number(parsed.searchParams.get("limit") ?? 1000), offset = Number(parsed.searchParams.get("offset") ?? 0);
    const total = Number((await pg.query<{ n: string }>(`SELECT count(*)::text AS n FROM public.${path}`)).rows[0]!.n);
    const { rows } = await pg.query(`SELECT ${select.join(",")} FROM public.${path}
      ORDER BY ${table[1].map(key => `${key} DESC`).join(",")} LIMIT ${limit} OFFSET ${offset}`);
    return response(200, rows, `${offset}-${offset + rows.length - 1}/${total}`);
  };
}

test("REST source yields byte-identical rows, order and column types to the pg source", async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`SET TimeZone='UTC';CREATE TABLE public.study_conversation_receipts(
      user_id uuid NOT NULL, conversation_id text NOT NULL, operation_id text NOT NULL, content_hash text,
      revision bigint, at timestamptz, pages integer[], flag boolean, meta jsonb, PRIMARY KEY(user_id,conversation_id,operation_id))`);
    const ids = ["Zeta", "alpha", "Ä-umlaut", "多字节-😀", "a b", "a_b", "A"];
    let n = 0;
    for (const user of ["00000000-0000-4000-8000-00000000000a", "00000000-0000-4000-8000-000000000001"])
      for (const conversation of ids) for (const operation of ["op-2", "op-10", "Op-1"]) {
        n++;
        await pg.query(`INSERT INTO public.study_conversation_receipts VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`, [
          user, conversation, operation, n % 5 ? `h${n}` : null, n % 4 ? String(9007199254740991 - n) : null,
          ["2026-10-20 01:02:03+00", "2026-10-20 01:02:03.12+00", "1999-12-31 23:59:59.999999+00", null][n % 4],
          n % 3 ? `{${n},-${n},0}` : n % 2 ? "{}" : null, n % 2 === 0,
          n % 3 ? `{"n":900719925474099312345678901234567890,"s":"x y","k":[1, 2],"${n}":true}` : null]);
      }
    const source = pgStudyEndpoint(pg);
    const rest = restStudyEndpoint(createSupabaseRest({ url: "https://example.supabase.co", key: "sb_secret_test", fetch: fakePostgrest(pg), pageSize: 7 }));
    const pgColumns = await source.columns(table);
    const restColumns = await rest.columns(table);
    assert.deepEqual(restColumns.map(c => [c.name, c.type]), pgColumns.map(c => [c.name, c.type]));
    const collect = async (endpoint: typeof source, limit: number) => { const out = []; for await (const row of studyRows(endpoint, table, pgColumns, limit)) out.push(row); return out; };
    const expected = await collect(source, 5);
    assert.equal(expected.length, n);
    assert.deepEqual(await collect(rest, 5), expected);
    assert.deepEqual(await collect(rest, 100), expected);
    assert.ok(expected.some(row => row.at === "2026-10-20T01:02:03.000000Z") && expected.some(row => row.pages === "[]"));
    await assert.rejects(rest.put(table, pgColumns, expected[0]!), /read_only/);
  } finally { await pg.close(); }
});

test("REST text conversions reject anything the pg path would not produce", () => {
  assert.equal(restTimestamp("2026-10-20 01:02:03.5+00", "timestamp with time zone"), "2026-10-20T01:02:03.500000Z");
  assert.throws(() => restTimestamp("2026-10-20 09:02:03+08", "timestamp with time zone"), /not_utc/);
  assert.throws(() => restTimestamp("2026-10-20T01:02:03Z", "timestamp with time zone"), /not_utc/);
  assert.equal(restIntegerArray("{1,-2,3}"), "[1,-2,3]");
  assert.throws(() => restIntegerArray("{1,NULL}"), /not_integer/);
  assert.throws(() => restIntegerArray('{"a"}'), /not_integer/);
  assertServiceRoleKey("sb_secret_x");
  const jwt = (role: string) => `x.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.y`;
  assertServiceRoleKey(jwt("service_role"));
  assert.throws(() => assertServiceRoleKey(jwt("anon")), /service_role_key_required/);
  assert.throws(() => assertServiceRoleKey("sb_publishable_x"), /service_role_key_required/);
});

test("REST reads fail closed on forbidden tables and on rows changing mid-read", async () => {
  const forbidden: RestFetch = async (url) => url.includes("study_mcp_") || url.includes("study_domain_write_gate")
    ? response(403, { code: "42501", message: "permission denied" }) : response(200, [], "*/0");
  const rest = createSupabaseRest({ url: "https://example.supabase.co", key: "sb_secret_test", fetch: forbidden });
  assert.deepEqual((await unreadableStudyTables(rest)).map(t => t[0]), ["study_mcp_learning_writes", "study_mcp_review_grants"]);
  await assert.rejects(assertStudyCutoverReadyRest(rest, createTestD1(), "copy"), /supabase_rest_forbidden:study_domain_write_gate/);
  let total = 3;
  const moving: RestFetch = async (url) => {
    if (url.endsWith("/rest/v1/")) return response(200, { definitions: { [table[0]]: { properties: { user_id: { format: "uuid" }, conversation_id: { format: "text" }, operation_id: { format: "text" } } } } });
    const offset = Number(new URL(url).searchParams.get("offset") ?? 0);
    return response(200, [{ user_id: `u${offset}`, conversation_id: "c", operation_id: "o" }], `${offset}-${offset}/${total++}`);
  };
  const endpoint = restStudyEndpoint(createSupabaseRest({ url: "https://example.supabase.co", key: "sb_secret_test", fetch: moving, pageSize: 1 }));
  await assert.rejects(endpoint.page(table, await endpoint.columns(table), null, 100), /supabase_source_changed_during_read/);
});

test("REST preflight: frozen gate, drained queues and registered scan receipts, plus the D1 half", async () => {
  const state = { gate: "frozen", counts: {} as Record<string, number>, receipts: [] as unknown[], ledger: [] as unknown[] };
  const fetcher: RestFetch = async (url, init) => {
    const parsed = new URL(url);
    const path = parsed.pathname.replace("/rest/v1/", "");
    if (init.method === "HEAD") return response(200, "", `*/${state.counts[path] ?? 0}`);
    if (path === "study_domain_write_gate") return response(200, [{ state: state.gate }], "0-0/1");
    const rows = path === "notebook_scan_billing_receipts" ? state.receipts : state.ledger;
    return response(200, rows, rows.length ? `0-${rows.length - 1}/${rows.length}` : "*/0");
  };
  const rest = createSupabaseRest({ url: "https://example.supabase.co", key: "sb_secret_test", fetch: fetcher });
  const d1 = createTestD1();
  try {
    d1.sqlite.exec(`CREATE TABLE study_domain_runtime(id INTEGER PRIMARY KEY, active_source TEXT);INSERT INTO study_domain_runtime VALUES(1,'supabase');
      CREATE TABLE notebook_material_recognition_pages(status TEXT, approved_at TEXT, billing_status TEXT);
      CREATE TABLE notebook_material_assets(status TEXT);CREATE TABLE notebook_materials(status TEXT);`);
    await assertStudyCutoverReadyRest(rest, d1, "copy");
    state.counts.token_usage_ledger = 1;
    await assert.rejects(assertStudyCutoverReadyRest(rest, d1, "copy"), /preflight_not_drained:supabase_scan_ledger/);
    state.counts = {};
    state.receipts = [{ reservation_key: "scan:a:0", user_id: "u", reserve_result: null, ok: null, reason: null }];
    await assert.rejects(assertStudyCutoverReadyRest(rest, d1, "copy"), /supabase_unreserved_receipts/);
    state.receipts = [{ reservation_key: "scan:a:0", user_id: "u", reserve_result: { ok: false, reason: "  " }, ok: "false", reason: "  " }];
    await assert.rejects(assertStudyCutoverReadyRest(rest, d1, "copy"), /supabase_unreserved_receipts/);
    state.receipts = [{ reservation_key: "scan:a:0", user_id: "u", reserve_result: { ok: false, reason: "quota" }, ok: "false", reason: "quota" }];
    await assertStudyCutoverReadyRest(rest, d1, "copy");
    state.receipts = [{ reservation_key: "scan:b:0", user_id: "u", reserve_result: null, ok: null, reason: null }];
    state.ledger = [{ reservation_key: "scan:b:0", user_id: "u" }];
    await assertStudyCutoverReadyRest(rest, d1, "copy");
    state.counts.notebook_material_recognition_pages = 2;
    await assert.rejects(assertStudyCutoverReadyRest(rest, d1, "copy"), /supabase_recognition/);
    state.counts = {};
    d1.sqlite.exec(`INSERT INTO notebook_materials VALUES('extracting')`);
    await assert.rejects(assertStudyCutoverReadyRest(rest, d1, "copy"), /d1_pending_materials/);
    d1.sqlite.exec(`DELETE FROM notebook_materials;UPDATE study_domain_runtime SET active_source='d1'`);
    await assert.rejects(assertStudyCutoverReadyRest(rest, d1, "copy"), /active_source_mismatch/);
    d1.sqlite.exec(`UPDATE study_domain_runtime SET active_source='supabase'`);
    state.gate = "open";
    await assert.rejects(assertStudyCutoverReadyRest(rest, d1, "copy"), /supabase_gate_not_frozen/);
    await assertStudyCutoverReadyRest(rest, d1, "copy", { skipGate: true });
  } finally { d1.sqlite.close(); }
});

test("D1 HTTP atomicBatch sends one { batch } request and surfaces D1's error text", async () => {
  const { createD1HttpDatabase } = await import("../scripts/d1/adapters.ts");
  const bodies: any[] = [];
  const db = createD1HttpDatabase({ accountId: "a", databaseId: "d", apiToken: "t", atomicBatch: true, fetch: async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [], meta: { changes: 1 } }, { results: [], meta: { changes: 1 } }] }) };
  } });
  const out = await db.batch([db.prepare("insert into t values(?1)").bind(1), db.prepare("insert into t values(?1)").bind("x")]);
  assert.deepEqual(bodies, [{ batch: [{ sql: "insert into t values(?1)", params: [1] }, { sql: "insert into t values(?1)", params: ["x"] }] }]);
  assert.deepEqual(out.map(r => r.meta?.changes), [1, 1]);
  const failing = createD1HttpDatabase({ accountId: "a", databaseId: "d", apiToken: "t", atomicBatch: true,
    fetch: async () => ({ ok: false, status: 400, json: async () => ({ success: false, errors: [{ message: "LIKE or GLOB pattern too complex" }] }) }) });
  await assert.rejects(failing.batch([failing.prepare("select 1")]), /d1_http_failed:400:LIKE or GLOB pattern too complex/);
});
