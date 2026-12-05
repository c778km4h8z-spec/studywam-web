import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createTestD1 } from "./support-d1.ts";
import { A, B, TOKEN_KEY, notionD1 } from "./support-notion.ts";
import { NOTION_REFRESH_LEASE_MS, NOTION_SQL, createNotionStore, deleteNotionData, notionEnabled } from "../cloudflare/api/notion/store.ts";
import { decryptSecret, encryptSecret, pkceChallenge } from "../cloudflare/api/notion/crypto.ts";
import { NOTION_STATE_TTL_MS } from "../shared/notion.ts";

// Notion 连接的 D1 存储（F22 N1，d1/0017_notion_connections.sql）。

const tokens = (suffix = "1") => ({ accessToken: `access-${suffix}`, refreshToken: `refresh-${suffix}`, accessExpiresAt: 2_000_000, refreshCapAt: 9_000_000 });
const conn = (suffix = "1") => ({ workspaceId: "ws", workspaceName: "Space", notionUserId: "nu", ...tokens(suffix) });

async function setup(start = 1_000_000) {
  const d1 = await notionD1();
  let clock = start;
  const store = createNotionStore(d1, { tokenKey: TOKEN_KEY, now: () => clock });
  return { d1, store, tick: (ms: number) => { clock += ms; }, now: () => clock };
}
const row = (d1: Awaited<ReturnType<typeof notionD1>>, table: string, where = "") => d1.sqlite.prepare(`SELECT * FROM ${table} ${where}`).all() as Array<Record<string, any>>;

test("0017 applies twice and creates its three tables (plus 0018 throttle)", async () => {
  const d1 = await notionD1();
  d1.sqlite.exec(await readFile(new URL("../d1/0017_notion_connections.sql", import.meta.url), "utf8"));
  const names = (d1.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'notion_%'").all() as Array<{ name: string }>).map(r => r.name).sort();
  assert.deepEqual(names, ["notion_connection_epochs", "notion_connections", "notion_export_operations", "notion_export_throttle", "notion_export_window", "notion_import_receipts", "notion_oauth_client", "notion_oauth_states"]);
  assert.throws(() => d1.sqlite.exec("INSERT INTO notion_oauth_client (id, client_id, redirect_uri, registered_at) VALUES ('other','c','r','t')"), /CHECK/);
});

test("the switch is on only for the exact string true", () => {
  assert.equal(notionEnabled({ NOTION_MCP_ENABLED: "true" }), true);
  for (const value of [undefined, "", "1", "TRUE", "false"]) assert.equal(notionEnabled({ NOTION_MCP_ENABLED: value }), false);
});

test("tokens, verifier and client secret are stored as ciphertext and read back", async () => {
  const { d1, store } = await setup();
  await store.saveConnection(A, conn());
  const stored = row(d1, "notion_connections")[0];
  for (const column of ["access_enc", "refresh_enc"]) {
    assert.match(stored[column], /^v1\./);
    assert.doesNotMatch(stored[column], /access-1|refresh-1/);
  }
  assert.deepEqual(await store.getTokens(A), { accessToken: "access-1", refreshToken: "refresh-1", accessExpiresAt: 2_000_000, refreshCapAt: 9_000_000, revision: 1, refreshCiphertext: stored.refresh_enc, needsReconnect: false });

  const state = await store.createState(A, { codeVerifier: "verifier-secret-value", returnTo: "/me" });
  const pending = row(d1, "notion_oauth_states")[0];
  assert.equal(pending.state, state);
  assert.doesNotMatch(pending.code_verifier_enc, /verifier-secret-value/);

  await store.saveOAuthClient({ clientId: "cid", clientSecret: "client-secret-value", redirectUri: "https://app.test/api/notion/callback" });
  const client = row(d1, "notion_oauth_client")[0];
  assert.doesNotMatch(JSON.stringify(client), /client-secret-value/);
  assert.deepEqual(await store.getOAuthClient(), { clientId: "cid", clientSecret: "client-secret-value", redirectUri: "https://app.test/api/notion/callback" });
  // no token text anywhere in the database file
  const dump = JSON.stringify(["notion_connections", "notion_oauth_states", "notion_oauth_client"].map(table => row(d1, table)));
  assert.doesNotMatch(dump, /access-1|refresh-1|verifier-secret-value|client-secret-value/);
});

test("ciphertext is bound to the account and the purpose", async () => {
  const { d1, store } = await setup();
  await store.saveConnection(A, conn("a"));
  await store.saveConnection(B, conn("b"));
  const a = row(d1, "notion_connections", `WHERE user_id='${A}'`)[0];
  d1.sqlite.prepare("UPDATE notion_connections SET access_enc = ? WHERE user_id = ?").run(a.access_enc, B);
  await assert.rejects(store.getTokens(B), /decrypted/);
  d1.sqlite.prepare("UPDATE notion_connections SET access_enc = ?, refresh_enc = ? WHERE user_id = ?").run(a.refresh_enc, a.refresh_enc, A);
  await assert.rejects(store.getTokens(A), /decrypted/);
});

test("a missing or malformed NOTION_TOKEN_KEY fails closed", async () => {
  const d1 = await notionD1();
  for (const key of [undefined, "", "not base64 !!", Buffer.alloc(16, 1).toString("base64")]) {
    const store = createNotionStore(d1, { tokenKey: key });
    await assert.rejects(store.saveConnection(A, conn()), (error: any) => error.code === "notion_not_configured", String(key));
  }
  assert.equal(row(d1, "notion_connections").length, 0);
  const sealed = await encryptSecret(TOKEN_KEY, "hello", "ctx");
  assert.equal(await decryptSecret(TOKEN_KEY, sealed, "ctx"), "hello");
  assert.notEqual(sealed, await encryptSecret(TOKEN_KEY, "hello", "ctx")); // fresh IV every time
  await assert.rejects(decryptSecret(TOKEN_KEY, sealed, "other"), /decrypted/);
  await assert.rejects(decryptSecret(Buffer.alloc(32, 9).toString("base64"), sealed, "ctx"), /decrypted/);
});

test("PKCE S256 challenge matches the RFC 7636 example", async () => {
  assert.equal(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("an OAuth state works once", async () => {
  const { store } = await setup();
  const state = await store.createState(A, { codeVerifier: "v", returnTo: "/me?x=1" });
  assert.deepEqual(await store.consumeState(state), { userId: A, codeVerifier: "v", returnTo: "/me?x=1" });
  assert.equal(await store.consumeState(state), null); // replay
  assert.equal(await store.consumeState("unknown"), null);
  assert.equal(await store.consumeState(""), null);
});

test("an OAuth state expires after ten minutes", async () => {
  const { store, tick } = await setup();
  const state = await store.createState(A, { codeVerifier: "v", returnTo: "/me" });
  tick(NOTION_STATE_TTL_MS - 1);
  const live = await store.createState(A, { codeVerifier: "v2", returnTo: "/me" });
  assert.equal((await store.consumeState(live))?.codeVerifier, "v2");
  tick(1);
  assert.equal(await store.consumeState(state), null);
});

test("another account cannot consume a state, and the attempt burns it", async () => {
  const { store } = await setup();
  const state = await store.createState(A, { codeVerifier: "v", returnTo: "/me" });
  assert.equal(await store.consumeState(state, B), null);
  assert.equal(await store.consumeState(state, A), null);
  const own = await store.createState(A, { codeVerifier: "v", returnTo: "/me" });
  assert.equal((await store.consumeState(own, A))?.userId, A);
});

test("an account keeps at most five open states and expired ones are pruned", async () => {
  const { d1, store, tick } = await setup();
  for (let i = 0; i < 8; i += 1) await store.createState(A, { codeVerifier: `v${i}`, returnTo: "/me" });
  await store.createState(B, { codeVerifier: "b", returnTo: "/me" });
  assert.equal(row(d1, "notion_oauth_states", `WHERE user_id='${A}'`).length, 5);
  assert.equal(row(d1, "notion_oauth_states", `WHERE user_id='${B}'`).length, 1);
  tick(NOTION_STATE_TTL_MS + 1);
  await store.createState(A, { codeVerifier: "late", returnTo: "/me" });
  assert.equal(row(d1, "notion_oauth_states", `WHERE user_id='${A}'`).length, 1);
});

test("the OAuth client is saved once and the first registration wins", async () => {
  const { store } = await setup();
  assert.equal(await store.getOAuthClient(), null);
  await store.saveOAuthClient({ clientId: "first", clientSecret: null, redirectUri: "https://one.test/cb" });
  const second = await store.saveOAuthClient({ clientId: "second", clientSecret: null, redirectUri: "https://two.test/cb" });
  assert.deepEqual(second, { clientId: "first", clientSecret: null, redirectUri: "https://one.test/cb" });
});

test("refresh lease expiry fails closed; an old holder cannot release a reconnected lease", async () => {
  const { store, tick } = await setup();
  assert.equal(await store.acquireRefreshLease(A), null);
  await store.saveConnection(A, conn());
  const first = await store.acquireRefreshLease(A);
  assert.ok(first);
  assert.equal(await store.acquireRefreshLease(A), null);
  tick(NOTION_REFRESH_LEASE_MS + 1);
  assert.equal(await store.acquireRefreshLease(A), null);
  assert.equal((await store.getTokens(A))?.needsReconnect, true);
  await store.saveConnection(A, conn("new"));
  const second = await store.acquireRefreshLease(A);
  assert.ok(second);
  await store.releaseRefreshLease(A, first);
  assert.equal(await store.acquireRefreshLease(A), null);
  await store.releaseRefreshLease(A, second);
  assert.ok(await store.acquireRefreshLease(A));
});

test("reacquiring in the same millisecond gives a different lease identity", async () => {
  const { store } = await setup();
  await store.saveConnection(A, conn());
  const first = (await store.acquireRefreshLease(A))!;
  await store.releaseRefreshLease(A, first);
  const second = (await store.acquireRefreshLease(A))!;
  assert.equal(first.until, second.until);
  assert.notEqual(first.revision, second.revision);
  await store.releaseRefreshLease(A, first);
  assert.equal(await store.acquireRefreshLease(A), null);
});

test("committing refreshed tokens compares revision, encrypted identity and unexpired lease", async () => {
  const { store } = await setup();
  await store.saveConnection(A, conn());
  const lease = (await store.acquireRefreshLease(A))!;
  assert.equal(await store.commitRefreshedTokens(A, { ...lease, revision: 99 }, tokens("stale")), false);
  assert.equal((await store.getTokens(A))?.accessToken, "access-1");
  assert.equal(await store.commitRefreshedTokens(A, lease, tokens("2")), true);
  assert.equal(await store.commitRefreshedTokens(A, lease, tokens("3")), false);
  const now = await store.getTokens(A);
  assert.deepEqual([now?.accessToken, now?.refreshToken, now?.revision], ["access-2", "refresh-2", 3]);
});

test("delete/recreate cannot reuse a token snapshot even when revision resets", async () => {
  const { store } = await setup();
  await store.saveConnection(A, conn());
  const first = (await store.acquireRefreshLease(A))!;
  await store.deleteConnection(A);
  await store.saveConnection(A, conn());
  const second = (await store.acquireRefreshLease(A))!;
  assert.equal(first.revision, second.revision);
  assert.equal(first.until, second.until);
  assert.notEqual(first.refreshCiphertext, second.refreshCiphertext);
  assert.equal(await store.commitRefreshedTokens(A, first, tokens("old")), false);
  assert.equal(await store.markNeedsReconnect(A, first), false);
  await store.releaseRefreshLease(A, first);
  assert.equal(await store.acquireRefreshLease(A), null);
  assert.equal((await store.getTokens(A))?.accessToken, "access-1");
});

test("markNeedsReconnect deletes the tokens and keeps the workspace name", async () => {
  const { d1, store } = await setup();
  await store.saveConnection(A, conn());
  await store.setExportPage(A, "page-1");
  await store.markNeedsReconnect(A);
  const stored = row(d1, "notion_connections")[0];
  assert.deepEqual([stored.access_enc, stored.refresh_enc, stored.needs_reconnect], [null, null, 1]);
  assert.deepEqual(await store.getSummary(A), { workspaceName: "Space", needsReconnect: true, exportPageId: "page-1" });
  assert.equal(await store.acquireRefreshLease(A), null);
  // A new authorization resets the old export page binding.
  await store.saveConnection(A, conn("9"));
  assert.deepEqual(await store.getSummary(A), { workspaceName: "Space", needsReconnect: false, exportPageId: null });
});

test("accounts never see each other's connection", async () => {
  const { store } = await setup();
  await store.saveConnection(A, conn("a"));
  assert.equal(await store.getSummary(B), null);
  assert.equal(await store.getTokens(B), null);
  await store.deleteConnection(B);
  assert.equal((await store.getTokens(A))?.accessToken, "access-a");
});

test("every per-account statement binds the account as ?1", () => {
  const exempt = new Set(["client", "insertClient", "consumeState"]); // the shared client row, and the state key itself
  for (const [name, sql] of Object.entries(NOTION_SQL)) {
    if (exempt.has(name)) continue;
    if (name === "insertState") { assert.match(sql, /\(state, user_id,[^)]*\) VALUES \(\?1, \?2,/, name); continue; } // user is ?2
    if (name === "takeExportSlot") { assert.match(sql, /user_id = \?1/, name); continue; }
    if (name === "upsertConnection") { assert.match(sql, /\(user_id,[^)]*\)\s+VALUES \(\?1,/, name); continue; }
    assert.match(sql, /user_id = \?1/, name);
  }
});

test("the account fence blocks writes for a banned or deleting account", async () => {
  const { d1, store } = await setup();
  await store.saveConnection(A, conn());
  d1.sqlite.prepare("INSERT INTO study_domain_account_fences (user_id, reason, created_at) VALUES (?, 'deleting', 't')").run(A);
  await assert.rejects(store.saveConnection(A, conn("2")), /study_account_fenced/);
  await assert.rejects(store.markNeedsReconnect(A), /study_account_fenced/);
  await assert.rejects(store.createState(A, { codeVerifier: "v", returnTo: "/me" }), /study_account_fenced/);
  await store.saveConnection(B, conn("b")); // other accounts unaffected
  await store.deleteConnection(A); // deletes stay possible
  assert.equal(await store.getSummary(A), null);
});

test("deleteNotionData removes one account's rows from both tables", async () => {
  const { d1, store } = await setup();
  for (const user of [A, B]) {
    await store.saveConnection(user, conn(user.slice(0, 1)));
    await store.createState(user, { codeVerifier: "v", returnTo: "/me" });
  }
  await deleteNotionData(d1, A);
  assert.deepEqual([row(d1, "notion_connections").map(r => r.user_id), row(d1, "notion_oauth_states").map(r => r.user_id)], [[B], [B]]);
  await deleteNotionData(d1, A); // nothing left is fine
});

test("deleteNotionData skips tables that are not created yet and rethrows anything else", async () => {
  await deleteNotionData(createTestD1(), A); // before d1/0017
  const partial = createTestD1();
  partial.sqlite.exec(`CREATE TABLE notion_connections (user_id TEXT PRIMARY KEY); INSERT INTO notion_connections VALUES ('${A}'), ('${B}')`);
  await deleteNotionData(partial, A);
  assert.deepEqual((partial.sqlite.prepare("SELECT user_id FROM notion_connections").all() as Array<{ user_id: string }>).map(r => r.user_id), [B]);

  const d1 = await notionD1();
  const broken = { ...d1, prepare: (sql: string) => { if (/notion_oauth_states/.test(sql)) throw new Error("d1 offline"); return d1.prepare(sql); } };
  await assert.rejects(deleteNotionData(broken, A), /d1 offline/);
});
