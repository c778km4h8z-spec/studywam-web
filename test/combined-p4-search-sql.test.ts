import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

type Row = Record<string, any>;
type Metadata = { schemaVersion: 1; entries: Row[] };
const root = fileURLToPath(new URL("../", import.meta.url));
const frozenMain = "816533ee0f86b1ada5dfa14a43f10f23a7b936bb";
const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const signature = "public.commit_study_conversation_search_metadata(uuid,text,bigint,text,text,text,text,jsonb,jsonb,jsonb)";
const helperSignature = "public.conversation_search_metadata_json_bytes(jsonb)";
const originalSignature = "public.commit_study_conversation(uuid,text,bigint,text,text,text,text)";

// Execute the actual immutable Git object, not a reconstructed whitelist or
// operation-ID formula. Only dependency resolution changes for this /tmp copy;
// these cases have no diagrams or annotations that call those dependencies.
// The bytes are vendored under test/fixtures so shallow clones (CI, cloud sessions) can run this test;
// each copy must hash to the Git blob recorded for that path in the frozen commit.
const provenance = JSON.parse(await readFile(new URL("./fixtures/frozen-816533ee.provenance.json", import.meta.url), "utf8")) as {
  commit: string; files: Record<string, { fixture: string; gitBlob: string }>;
};
assert.equal(provenance.commit, frozenMain);
const gitBlobId = (source: string) => {
  const bytes = Buffer.from(source, "utf8");
  return createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])).digest("hex");
};
const readFrozen = async (path: string) => {
  const entry = provenance.files[path];
  assert.ok(entry, `frozen fixture missing for ${path}`);
  const source = await readFile(new URL(`./fixtures/${entry.fixture}`, import.meta.url), "utf8");
  assert.equal(gitBlobId(source), entry.gitBlob, `${path} fixture must be the unmodified ${frozenMain} blob`);
  return source;
};
const frozenSource = await readFrozen("shared/conversationCloud.ts");
const frozenDirectory = await mkdtemp(resolve(tmpdir(), "combined-frozen-p4-sql-"));
const frozenPath = resolve(frozenDirectory, "conversationCloud.ts");
await writeFile(frozenPath, frozenSource.replace(/from (["'])(\.\/[^"']+)\1/g,
  (_match, _quote, relative: string) => `from ${JSON.stringify(pathToFileURL(resolve(root, "shared", relative)).href)}`));
const frozen = await import(pathToFileURL(frozenPath).href) as {
  canonicalSession: (session: Row) => Row;
  validateConversation: (document: Row) => void;
  stableJson: (value: any) => string;
  contentHash: (value: string) => Promise<string>;
};
const frozenWriterSource = await readFrozen("src/cloud/conversationSync.ts");
const frozenWriterPath = resolve(frozenDirectory, "conversationSync.ts");
await writeFile(frozenWriterPath, frozenWriterSource.replace(/from (["'])(\.[^"']+)\1/g,
  (_match, _quote, relative: string) => `from ${JSON.stringify(pathToFileURL(relative === "../../shared/conversationCloud.ts"
    ? frozenPath : resolve(root, "src/cloud", relative)).href)}`));
const frozenWriter = await import(pathToFileURL(frozenWriterPath).href) as {
  syncOneConversation: (dependencies: Row, id: string) => Promise<void>;
  localConversationHash: (session: Row) => Promise<string>;
};
const migration = await readFile(new URL("../supabase_conversation_search_metadata.sql", import.meta.url), "utf8");
const db = new PGlite();
await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
 create schema auth;create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql as $$select null::uuid$$;`);
await db.query("insert into auth.users(id) values($1),($2)", [alice, bob]);
for (const path of ["supabase_cloud_backup.sql", "supabase_notebooks.sql", "supabase_conversations.sql", "supabase_notebook_study.sql"]) {
  await db.exec(await readFile(new URL(`../${path}`, import.meta.url), "utf8"));
}
const originalDefinition = (await db.query<{ definition: string }>("select pg_get_functiondef($1::regprocedure) as definition", [originalSignature])).rows[0]!.definition;
await db.exec(migration);
after(async () => { await db.close(); await rm(frozenDirectory, { recursive: true, force: true }); });

const source = (title = "Definition") => ({ title, url: "https://cambridgeinternational.org/programmes-and-qualifications/", site: "cambridgeinternational.org" });
async function document(id: string, changes: Row = {}, assistantCount = 1) {
  const raw = { id, historyType: "chat", createdAt: "2026-10-13T00:00:00Z", updatedAt: "2026-10-13T00:00:00Z",
    messages: [{ id: "student", role: "user", displayText: "Find a definition", webSearch: true },
      ...Array.from({ length: assistantCount }, (_, index) => ({ id: `assistant-${index}`, role: "assistant", displayText: `Recall the quantity ${index}.`, searchSources: [source()] }))], ...changes };
  const wire = { schemaVersion: 1, imageMode: "text", session: frozen.canonicalSession(raw), assets: [] };
  frozen.validateConversation(wire);
  assert.equal(wire.session.messages.every((message: Row) => !Object.hasOwn(message, "webSearch") && !Object.hasOwn(message, "searchSources") && !Object.hasOwn(message, "searchStatus")), true);
  const hash = await frozen.contentHash(frozen.stableJson(wire));
  const versions = Object.fromEntries(await Promise.all(wire.session.messages.map(async (message: Row) => [message.id, await frozen.contentHash(frozen.stableJson(message))])));
  const metadata: Metadata = { schemaVersion: 1, entries: [
    { messageId: "student", role: "user", messageHash: versions.student, webSearch: true },
    { messageId: "assistant-0", role: "assistant", messageHash: versions["assistant-0"], searchSources: [source()] },
  ] };
  return { raw, wire, hash, versions, metadata };
}
type Body = Awaited<ReturnType<typeof document>>;
async function oldOperationId(id: string, revision: number, body: Body): Promise<string> {
  const predecessor = structuredClone(body.wire);
  predecessor.session.messages[0].displayText = "Earlier acknowledged student question";
  const predecessorHash = await frozen.contentHash(frozen.stableJson(predecessor));
  let state: Row = revision ? { baseline: { revision, hash: predecessorHash,
    localHash: await frozenWriter.localConversationHash(predecessor.session) } } : {};
  const puts: Row[] = [];
  await frozenWriter.syncOneConversation({ ownerId: alice, writable: true, images: false,
    signal: new AbortController().signal, listLocal: async () => [body.wire.session], getImage: async () => null,
    state: async (_id: string, next?: Row) => { if (next) state = structuredClone(next); return structuredClone(state); },
    request: async (input: Row) => {
      if (input.action === "get") return revision ? { row: { revision, content_hash: predecessorHash }, document: predecessor } : { row: null };
      puts.push(input); return { ok: true, revision: revision + 1, contentHash: body.hash };
    }, upload: async () => { throw new Error("Frozen text writer must not upload images"); },
    download: async () => { throw new Error("Frozen writer fixture has no remote images"); },
    restore: async () => { throw new Error("Frozen writer fixture must not restore"); },
  }, id);
  assert.equal(puts.length, 1);
  assert.deepEqual(Object.keys(puts[0]).sort(), ["action", "conversationId", "document", "expectedRevision", "operationId"]);
  assert.equal(puts[0].expectedRevision, revision);
  assert.equal(frozen.stableJson(puts[0].document), frozen.stableJson(body.wire));
  return puts[0].operationId;
}
async function commit(id: string, revision: number, body: Body, metadata: Metadata | null = body.metadata,
  placement: Row | null = null, owner = alice, versions: Row = body.versions, operation?: string) {
  const hashSuffix = placement ? `:${await frozen.contentHash(frozen.stableJson(placement))}` : "";
  const metadataSuffix = metadata ? `:search:${await frozen.contentHash(frozen.stableJson(metadata))}` : "";
  const operationId = operation || await frozen.contentHash(`${id}:${revision}:${body.hash}${hashSuffix}${metadataSuffix}`);
  const result = (await db.query<{ result: Row }>("select public.commit_study_conversation_search_metadata($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb) as result",
    [owner, id, revision, operationId, body.hash, `${owner}/documents/${body.hash}.json`, "text",
      placement === null ? null : JSON.stringify(placement), metadata === null ? null : JSON.stringify(metadata), JSON.stringify(versions)])).rows[0]!.result;
  return { result, operationId };
}
async function oldCommit(id: string, revision: number, body: Body, owner = alice) {
  const operationId = await oldOperationId(id, revision, body);
  return (await db.query<{ result: Row }>("select public.commit_study_conversation($1,$2,$3,$4,$5,$6,$7) as result",
    [owner, id, revision, operationId, body.hash, `${owner}/documents/${body.hash}.json`, "text"])).rows[0]!.result;
}
const row = async (id: string, owner = alice) => (await db.query<Row>("select * from public.study_conversations where user_id=$1 and conversation_id=$2", [owner, id])).rows[0];
const sidecar = async (id: string, owner = alice) => (await db.query<Row>("select * from public.study_conversation_search_metadata where user_id=$1 and conversation_id=$2", [owner, id])).rows[0];

test("additive search sidecar migration reruns with RLS/private ACL and leaves the original frozen CAS definition unchanged", async () => {
  await db.exec("grant all on public.study_conversation_search_metadata to public,anon,authenticated;" +
    `grant execute on function ${signature},${helperSignature} to public,anon,authenticated;`);
  await db.exec(migration);
  assert.equal((await db.query<{ definition: string }>("select pg_get_functiondef($1::regprocedure) as definition", [originalSignature])).rows[0]!.definition, originalDefinition);
  for (const role of ["anon", "authenticated", "service_role"]) {
    const actual = (await db.query<Row>("select has_table_privilege($1,'study_conversation_search_metadata','SELECT') as read," +
      "has_function_privilege($1,$2,'EXECUTE') as commit,has_function_privilege($1,$3,'EXECUTE') as helper", [role, signature, helperSignature])).rows[0]!;
    assert.deepEqual(actual, { read: role === "service_role", commit: role === "service_role", helper: role === "service_role" });
  }
  assert.equal((await db.query<Row>("select relrowsecurity from pg_class where oid='public.study_conversation_search_metadata'::regclass")).rows[0]!.relrowsecurity, true);
  const functions = (await db.query<Row>("select prosecdef,proconfig from pg_proc where oid in ($1::regprocedure,$2::regprocedure)", [signature, helperSignature])).rows;
  assert.equal(functions.length, 2); assert.ok(functions.every(value => !value.prosecdef && value.proconfig.includes('search_path=""')));
  await db.exec("set role authenticated");
  try {
    await assert.rejects(db.query("select * from public.study_conversation_search_metadata"), /permission denied/);
    const body = await document("denied");
    await assert.rejects(commit("denied", 0, body), /permission denied/);
  } finally { await db.exec("reset role"); }
});

test("metadata and original body receipt commit atomically while the actual frozen main reader accepts the immutable body", async t => {
  const body = await document("atomic-search");
  const saved = await commit("atomic-search", 0, body);
  assert.equal(saved.result.ok, true); assert.equal(Number(saved.result.revision), 1);
  const stored = (await sidecar("atomic-search"))!;
  assert.equal(Number(stored.revision), 1);
  assert.deepEqual(new Map(stored.metadata.entries.map((entry: Row) => [entry.messageId, entry])), new Map(body.metadata.entries.map(entry => [entry.messageId, entry])));
  assert.equal((await row("atomic-search"))!.content_hash, body.hash);
  frozen.validateConversation(body.wire);
  t.diagnostic(JSON.stringify({ frozenMain, readerSha256: createHash("sha256").update(frozenSource).digest("hex"),
    writerSha256: createHash("sha256").update(frozenWriterSource).digest("hex"), onlyImportResolutionRelocated: true }));
});

test("metadata-free native writes use the actual frozen writer operation ID and create no sidecar", async () => {
  const body = await document("plain-original");
  const operationId = await oldOperationId("plain-original", 0, body);
  const saved = await commit("plain-original", 0, body, null, null, alice, body.versions, operationId);
  assert.equal(saved.result.ok, true);
  assert.equal(saved.operationId, operationId);
  assert.equal(await sidecar("plain-original"), undefined);
  const replay = await oldCommit("plain-original", 0, body);
  assert.equal(replay.replayed, true); assert.equal(Number((await row("plain-original"))!.revision), 1);
});

test("a metadata-free wrapper preserves only unchanged full message versions after the true old writer advances the body", async () => {
  const first = await document("legacy-rewrite");
  await commit("legacy-rewrite", 0, first);
  const changed = await document("legacy-rewrite", { messages: [
    { ...first.raw.messages[0], displayText: "A different student question" }, first.raw.messages[1],
  ] });
  assert.equal((await oldCommit("legacy-rewrite", 1, changed)).ok, true);
  assert.equal(Number((await sidecar("legacy-rewrite"))!.revision), 1, "a true old writer never accesses the new table");
  await commit("legacy-rewrite", 2, changed, null);
  assert.deepEqual((await sidecar("legacy-rewrite"))!.metadata.entries.map((entry: Row) => entry.messageId), ["assistant-0"]);
  const replaced = await document("legacy-rewrite", { messages: [changed.raw.messages[0], { ...changed.raw.messages[1], displayText: "A changed teacher answer" }] });
  await commit("legacy-rewrite", 3, replaced, null);
  assert.deepEqual((await sidecar("legacy-rewrite"))!.metadata.entries, []);
});

test("stale CAS and a later replay never overwrite newer search metadata", async () => {
  const first = await document("stale-and-replay");
  const saved = await commit("stale-and-replay", 0, first);
  const unavailable: Metadata = { schemaVersion: 1, entries: [{ messageId: "assistant-0", role: "assistant", messageHash: first.versions["assistant-0"], searchStatus: "unavailable" }] };
  assert.equal((await commit("stale-and-replay", 0, first, unavailable)).result.reason, "conversation_conflict");
  await commit("stale-and-replay", 1, first, unavailable);
  const before = await sidecar("stale-and-replay");
  const replay = await commit("stale-and-replay", 0, first, first.metadata, null, alice, first.versions, saved.operationId);
  assert.equal(replay.result.replayed, true);
  assert.deepEqual(await sidecar("stale-and-replay"), before);
  assert.equal(Number((await row("stale-and-replay"))!.revision), 2);
});

test("an empty incoming entry list preserves matching entries, and an explicit source empty list replaces only that message", async () => {
  const body = await document("explicit-clear");
  await commit("explicit-clear", 0, body);
  await commit("explicit-clear", 1, body, { schemaVersion: 1, entries: [] });
  assert.equal((await sidecar("explicit-clear"))!.metadata.entries.length, 2);
  await commit("explicit-clear", 2, body, { schemaVersion: 1, entries: [
    { messageId: "assistant-0", role: "assistant", messageHash: body.versions["assistant-0"], searchSources: [] },
  ] });
  const entries = (await sidecar("explicit-clear"))!.metadata.entries as Row[];
  assert.deepEqual(entries.find(entry => entry.messageId === "assistant-0")!.searchSources, []);
  assert.equal(entries.find(entry => entry.messageId === "student")!.webSearch, true);
});

test("metadata shape, role, message hash, duplicate IDs and missing complete version maps fail closed before any CAS", async () => {
  const body = await document("invalid-search");
  await commit("invalid-search", 0, body);
  const before = await sidecar("invalid-search");
  for (const entry of [
    { ...body.metadata.entries[0], role: null },
    { ...body.metadata.entries[0], webSearch: false },
    { ...body.metadata.entries[0], searchSources: [] },
    { ...body.metadata.entries[1], messageHash: "a".repeat(64) },
    { ...body.metadata.entries[1], messageId: "missing" },
    { ...body.metadata.entries[1], webSearch: true },
    { ...body.metadata.entries[1], searchStatus: "searching" },
    { ...body.metadata.entries[1], searchSources: [{ ...source(), snippet: "Private provider excerpt" }] },
    { ...body.metadata.entries[1], arbitrary: "not allowed" },
  ]) {
    await assert.rejects(commit("invalid-search", 1, body, { schemaVersion: 1, entries: [entry] }), /invalid_conversation_search_metadata/);
  }
  await assert.rejects(commit("invalid-search", 1, body, { schemaVersion: 1, entries: [body.metadata.entries[0], body.metadata.entries[0]] }), /invalid_conversation_search_metadata/);
  await assert.rejects(commit("invalid-search", 1, body, body.metadata, null, alice, {}), /invalid_conversation_search_metadata/);
  await assert.rejects(commit("invalid-search", 1, body, null, null, alice, { student: false }), /invalid_conversation_message_versions/);
  assert.deepEqual(await sidecar("invalid-search"), before);
  assert.equal(Number((await row("invalid-search"))!.revision), 1);
});

test("metadata errors roll back body, operation receipt and notebook placement in the same transaction", async () => {
  const book = { id: "sql-search-book", name: "Book", cover: "plain", sections: [], sortOrder: 0, createdAt: "2026-10-13", updatedAt: "2026-10-13" };
  await db.query("insert into public.study_records(user_id,record_type,local_id,payload,updated_at) values($1,'notebook',$2,$3::jsonb,now())", [alice, book.id, JSON.stringify(book)]);
  await db.exec(`create function public.test_search_metadata_fail() returns trigger language plpgsql as $$begin
   if new.conversation_id='forced-rollback' then raise exception 'forced_metadata_failure';end if;return new;end$$;
   create trigger test_search_metadata_fail before insert on public.study_conversation_search_metadata for each row execute function public.test_search_metadata_fail();`);
  const body = await document("forced-rollback");
  try { await assert.rejects(commit("forced-rollback", 0, body, body.metadata, { notebookId: book.id, studyMode: "learn" }), /forced_metadata_failure/); }
  finally { await db.exec("drop trigger test_search_metadata_fail on public.study_conversation_search_metadata;drop function public.test_search_metadata_fail()"); }
  assert.equal(await row("forced-rollback"), undefined);
  assert.equal((await db.query("select * from public.study_conversation_receipts where conversation_id='forced-rollback'")).rows.length, 0);
  assert.equal((await db.query("select * from public.notebook_study_conversation_placement where conversation_id='forced-rollback'")).rows.length, 0);
  assert.equal((await commit("forced-rollback", 0, body, body.metadata, { notebookId: book.id, studyMode: "learn" })).result.ok, true);
  assert.equal((await db.query<Row>("select notebook_id from public.notebook_study_conversation_placement where conversation_id='forced-rollback'")).rows[0]!.notebook_id, book.id);
});

test("merging two individually valid bounded envelopes cannot publish an oversized sidecar or a partial body receipt", async () => {
  const body = await document("bounded-merge", {}, 8);
  const entries = Array.from({ length: 8 }, (_, message) => ({ messageId: `assistant-${message}`, role: "assistant", messageHash: body.versions[`assistant-${message}`],
    searchSources: Array.from({ length: 10 }, (_, index) => ({ title: "T".repeat(200), site: "cambridgeinternational.org", url: `https://cambridgeinternational.org/programmes-and-qualifications/${message}-${index}?q=${"x".repeat(1000)}` })) }));
  const first: Metadata = { schemaVersion: 1, entries: entries.slice(0, 4) };
  const next: Metadata = { schemaVersion: 1, entries: entries.slice(4) };
  assert.ok(new TextEncoder().encode(frozen.stableJson(first)).length < 65536);
  assert.ok(new TextEncoder().encode(frozen.stableJson(next)).length < 65536);
  await commit("bounded-merge", 0, body, first);
  const before = await sidecar("bounded-merge");
  await assert.rejects(commit("bounded-merge", 1, body, next), /conversation_search_metadata_too_large/);
  assert.deepEqual(await sidecar("bounded-merge"), before);
  assert.equal(Number((await row("bounded-merge"))!.revision), 1);
  assert.equal((await db.query("select * from public.study_conversation_receipts where conversation_id='bounded-merge'")).rows.length, 1);
});

test("compact byte bounds match real JSON Unicode and escaping without PostgreSQL separator inflation", async () => {
  const value = { schemaVersion: 1, entries: [{ messageId: "unicode", role: "assistant", messageHash: "a".repeat(64), searchSources: [{ title: '中文 🙂 "quoted"', site: "cambridgeinternational.org", url: "https://cambridgeinternational.org/programmes-and-qualifications/" }] }] };
  const actual = Number((await db.query<Row>("select public.conversation_search_metadata_json_bytes($1::jsonb) as bytes", [JSON.stringify(value)])).rows[0]!.bytes);
  assert.equal(actual, new TextEncoder().encode(frozen.stableJson(value)).length);
});

test("queued same-revision contenders publish exactly one body and its matching metadata, not two commits", async () => {
  // PGlite is one queued connection. This tests CAS outcomes and atomic metadata
  // association, not production multi-connection contention or Worker delivery.
  const body = await document("contenders-search");
  const other: Metadata = { schemaVersion: 1, entries: [{ ...body.metadata.entries[1], searchSources: [source("Other definition")] }] };
  const replies = await Promise.all([commit("contenders-search", 0, body), commit("contenders-search", 0, body, other)]);
  assert.equal(replies.filter(value => value.result.ok).length, 1);
  const saved = (await sidecar("contenders-search"))!;
  assert.equal(Number(saved.revision), 1);
  const titles = saved.metadata.entries.flatMap((entry: Row) => (entry.searchSources || []).map((item: Row) => item.title));
  assert.deepEqual(titles, replies[0].result.ok ? ["Definition"] : ["Other definition"]);
});

test("same conversation IDs stay account scoped and Auth deletion cascades only that account's sidecar", async () => {
  const body = await document("account-search");
  await commit("account-search", 0, body);
  const other: Metadata = { schemaVersion: 1, entries: [{ ...body.metadata.entries[1], searchSources: [source("Bob definition")] }] };
  await commit("account-search", 0, body, other, null, bob);
  assert.notDeepEqual((await sidecar("account-search", alice))!.metadata, (await sidecar("account-search", bob))!.metadata);
  await db.query("delete from auth.users where id=$1", [bob]);
  assert.equal(await sidecar("account-search", bob), undefined);
  assert.equal(await row("account-search", bob), undefined);
  assert.equal((await sidecar("account-search", alice))!.metadata.entries.length, 2);
});
