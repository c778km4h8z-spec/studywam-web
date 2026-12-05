import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { A, B, RESOURCE_URL, TOKEN_KEY, fakeNotion, fullD1, notionD1, tokenBody } from "./support-notion.ts";
import worker from "../cloudflare/worker.ts";
import { createNotionHandler, isNotionApiPath } from "../cloudflare/api/handlers/notion.ts";
import { createNotionStore } from "../cloudflare/api/notion/store.ts";
import { clearNotionMetadataCache } from "../cloudflare/api/notion/oauth.ts";
import { deleteOwnedAccount, purgeBannedMemoriesD1 } from "../cloudflare/api/account-lifecycle.ts";
import { canonicalTimestamp } from "../cloudflare/api/backup/d1Encoding.ts";
import { notionServerCopy } from "../shared/copy/notion.ts";
import { notionResultUrl, safeReturnTo } from "../shared/notion.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";

// /api/notion/*（F22 N1）：开关、鉴权、状态、连接、回调、断开，以及注销和封禁清理。

const ORIGIN = "https://app.test";
const NOW = new Date("2026-11-03T00:00:00.000Z");

async function setup(fake = fakeNotion({ tokenResponses: [tokenBody()] })) {
  clearNotionMetadataCache();
  const d1 = await notionD1();
  const prepared: string[] = [];
  const spied = { ...d1, prepare: (sql: string) => { prepared.push(sql); return d1.prepare(sql); } };
  let user: string = A, authCalls = 0;
  const handle = createNotionHandler({
    getClient: () => ({}) as never,
    requireUser: async () => { authCalls += 1; return { id: user }; },
    fetch: async (input, init) => (String(input) === "https://mcp.notion.com/.well-known/oauth-protected-resource" ? fake.fetch(RESOURCE_URL, init) : fake.fetch(input, init)),
  });
  const env = { NOTION_MCP_ENABLED: "true", NOTION_TOKEN_KEY: TOKEN_KEY, STUDY_DB: spied } as unknown as CloudflareEnv;
  const call = async (method: string, path: string, options: { body?: unknown; env?: Partial<CloudflareEnv>; headers?: Record<string, string> } = {}) => {
    const response = await handle(new Request(`${ORIGIN}${path}`, { method, headers: options.headers, ...(method === "POST" ? { body: JSON.stringify(options.body ?? {}) } : {}) }), { ...env, ...options.env } as CloudflareEnv);
    const text = await response.text();
    let body: Record<string, any> = {};
    try { body = JSON.parse(text); } catch { /* redirects have no body */ }
    return { status: response.status, body, text, location: response.headers.get("Location") };
  };
  const store = createNotionStore(d1, { tokenKey: TOKEN_KEY });
  const startConnect = async (returnTo?: string) => {
    const { body } = await call("POST", "/api/notion/connect", { body: returnTo ? { returnTo } : {} });
    return new URL(body.url).searchParams.get("state")!;
  };
  return { d1, prepared, call, store, fake, startConnect, as: (id: string) => { user = id; }, authCalls: () => authCalls };
}

test("with the switch off every route answers 404 without authenticating or touching D1", async () => {
  const { call, prepared, authCalls } = await setup();
  for (const flag of [undefined, "", "1", "TRUE", "false"]) {
    for (const [method, path] of [["GET", "/api/notion/status"], ["POST", "/api/notion/connect"], ["GET", "/api/notion/callback?state=x&code=y"], ["POST", "/api/notion/disconnect"]] as const) {
      const response = await call(method, path, { env: { NOTION_MCP_ENABLED: flag } });
      assert.deepEqual([response.status, response.body.reason, response.body.error], [404, "not_found", notionServerCopy.notFound], `${flag} ${method} ${path}`);
    }
  }
  assert.deepEqual([prepared.length, authCalls()], [0, 0]);
});

test("the Worker sends /api/notion/* to the handler: off is 404, on without a session is 401", async () => {
  assert.deepEqual(["/api/notion", "/api/notion/status", "/api/notion/callback"].map(isNotionApiPath), [true, true, true]);
  assert.equal(isNotionApiPath("/api/notionx"), false);
  const assets = { fetch: async () => new Response("asset") };
  const off = await worker.fetch(new Request(`${ORIGIN}/api/notion/status`), { ASSETS: assets } as unknown as CloudflareEnv);
  assert.equal(off.status, 404);
  const on = { ASSETS: assets, NOTION_MCP_ENABLED: "true", NOTION_TOKEN_KEY: TOKEN_KEY, SUPABASE_URL: "https://x.supabase.test", SUPABASE_SECRET_KEY: "secret", STUDY_DB: (await notionD1()) } as unknown as CloudflareEnv;
  const anonymous = await worker.fetch(new Request(`${ORIGIN}/api/notion/status`), on);
  assert.equal(anonymous.status, 401);
  const redirected = await worker.fetch(new Request(`${ORIGIN}/api/notion/callback?state=unknown&code=c`), on);
  assert.deepEqual([redirected.status, redirected.headers.get("Location")], [302, "/me?notion=error"]);
  const english = await worker.fetch(new Request(`${ORIGIN}/api/notion/status`, { headers: { "x-studywam-locale": "en" } }), { ...on, NOTION_MCP_ENABLED: "no" } as unknown as CloudflareEnv);
  assert.equal(((await english.json()) as { error: string }).error, "The Notion connection isn't available yet");
});

test("wrong methods and unknown actions are refused", async () => {
  const { call } = await setup();
  const post = await call("POST", "/api/notion/status");
  const get = await call("GET", "/api/notion/connect");
  assert.deepEqual([post.status, get.status], [405, 405]);
  assert.equal((await call("GET", "/api/notion/nope")).status, 404);
  assert.equal((await call("GET", "/api/notion")).status, 404);
});

test("status reports disconnected, connected and needs-reconnect without any token", async () => {
  const { call, store, startConnect } = await setup();
  assert.deepEqual((await call("GET", "/api/notion/status")).body, { ok: true, enabled: true, connected: false });

  const state = await startConnect();
  assert.equal((await call("GET", `/api/notion/callback?state=${state}&code=abc`)).status, 302);
  await store.setExportPage(A, "12345678-aaaa-bbbb-cccc-1234567890ab");
  const connected = await call("GET", "/api/notion/status");
  assert.deepEqual(connected.body, { ok: true, enabled: true, connected: true, workspaceName: "Test Workspace", exportPageUrl: "https://www.notion.so/12345678aaaabbbbcccc1234567890ab" });
  assert.doesNotMatch(connected.text, /access-1|refresh-1|token/i);

  await store.markNeedsReconnect(A);
  assert.deepEqual((await call("GET", "/api/notion/status")).body, { ok: true, enabled: true, connected: false, workspaceName: "Test Workspace", needsReconnect: true, exportPageUrl: "https://www.notion.so/12345678aaaabbbbcccc1234567890ab" });
});

test("status does not leak another account's connection", async () => {
  const { call, as, startConnect } = await setup();
  await call("GET", `/api/notion/callback?state=${await startConnect()}&code=abc`);
  as(B);
  assert.deepEqual((await call("GET", "/api/notion/status")).body, { ok: true, enabled: true, connected: false });
});

test("status degrades to disabled when the key is missing or migration 0017 has not run", async () => {
  const { call } = await setup();
  assert.deepEqual((await call("GET", "/api/notion/status", { env: { NOTION_TOKEN_KEY: undefined } })).body, { ok: true, enabled: false, connected: false });
  const bare = await (await import("./support-d1.ts")).createTestD1();
  assert.deepEqual((await call("GET", "/api/notion/status", { env: { STUDY_DB: bare } })).body, { ok: true, enabled: false, connected: false });
  assert.equal((await call("GET", "/api/notion/status", { env: { STUDY_DB: undefined } })).status, 503);
});

test("connect returns the Notion authorization URL for the signed-in account", async () => {
  const { call, d1 } = await setup();
  const response = await call("POST", "/api/notion/connect", { body: { returnTo: "/me?tab=notion" } });
  assert.equal(response.status, 200);
  const url = new URL(response.body.url);
  assert.deepEqual([url.origin, url.pathname, url.searchParams.get("redirect_uri"), url.searchParams.get("code_challenge_method")], ["https://auth.notion.test", "/authorize", `${ORIGIN}/api/notion/callback`, "S256"]);
  const stored = d1.sqlite.prepare("SELECT user_id, return_to FROM notion_oauth_states").get() as Record<string, string>;
  assert.deepEqual({ ...stored }, { user_id: A, return_to: "/me?tab=notion" });
});

test("connect refuses return_to values that leave the site", async () => {
  const { call, d1 } = await setup();
  for (const returnTo of ["https://evil.test/", "//evil.test", "/\\evil.test", "javascript:alert(1)", "evil", "/me\nx", "http://app.test/me"]) {
    const response = await call("POST", "/api/notion/connect", { body: { returnTo } });
    assert.deepEqual([response.status, response.body.reason], [400, "invalid_return_to"], returnTo);
  }
  assert.equal((d1.sqlite.prepare("SELECT count(*) AS n FROM notion_oauth_states").get() as { n: number }).n, 0);
  assert.equal((await call("POST", "/api/notion/connect", { body: { returnTo: "/me/settings?a=1#b" } })).status, 200);
  assert.deepEqual([safeReturnTo("//x"), safeReturnTo("/ok"), safeReturnTo(undefined), safeReturnTo("/\\x")], ["/me", "/ok", "/me", "/me"]);
  assert.equal(notionResultUrl("/me?tab=notion", "connected"), "/me?tab=notion&notion=connected");
});

test("connect without the key is unavailable and writes nothing", async () => {
  const { call, d1 } = await setup();
  const response = await call("POST", "/api/notion/connect", { env: { NOTION_TOKEN_KEY: undefined } });
  assert.deepEqual([response.status, response.body.reason], [503, "notion_not_configured"]);
  assert.equal((d1.sqlite.prepare("SELECT count(*) AS n FROM notion_oauth_client").get() as { n: number }).n, 0);
});

test("the callback connects the account that started the flow and sends the browser back", async () => {
  const { call, d1, as, startConnect } = await setup();
  const state = await startConnect("/me?tab=notion");
  as(B); // the callback is a plain browser redirect: identity comes from the state, not from whoever is signed in
  const response = await call("GET", `/api/notion/callback?state=${state}&code=abc`);
  assert.deepEqual([response.status, response.location], [302, "/me?tab=notion&notion=connected"]);
  assert.deepEqual((d1.sqlite.prepare("SELECT user_id FROM notion_connections").all() as Array<{ user_id: string }>).map(row => row.user_id), [A]);
});

test("a replayed, unknown or expired state redirects to the error page and connects nothing", async () => {
  const fake = fakeNotion({ tokenResponses: [tokenBody(), tokenBody()] });
  const { call, d1, startConnect } = await setup(fake);
  const state = await startConnect();
  assert.equal((await call("GET", `/api/notion/callback?state=${state}&code=abc`)).location, "/me?notion=connected");
  assert.equal((await call("GET", `/api/notion/callback?state=${state}&code=abc`)).location, "/me?notion=error");
  assert.equal((await call("GET", "/api/notion/callback?state=nope&code=abc")).location, "/me?notion=error");
  assert.equal((await call("GET", "/api/notion/callback?code=abc")).location, "/me?notion=error");

  const stale = await startConnect();
  d1.sqlite.prepare("UPDATE notion_oauth_states SET expires_at = 1 WHERE state = ?").run(stale);
  assert.equal((await call("GET", `/api/notion/callback?state=${stale}&code=abc`)).location, "/me?notion=error");
  assert.equal(fake.tokenCalls().length, 1);
});

test("the user declining on Notion burns the state and returns with an error", async () => {
  const { call, d1, startConnect } = await setup();
  const state = await startConnect("/me?tab=notion");
  const response = await call("GET", `/api/notion/callback?state=${state}&error=access_denied`);
  assert.equal(response.location, "/me?tab=notion&notion=error");
  assert.equal((d1.sqlite.prepare("SELECT count(*) AS n FROM notion_oauth_states").get() as { n: number }).n, 0);
  assert.equal((d1.sqlite.prepare("SELECT count(*) AS n FROM notion_connections").get() as { n: number }).n, 0);
});

test("a failed code exchange redirects with an error and stores no connection", async () => {
  const { call, d1, startConnect } = await setup(fakeNotion({ tokenResponses: [new Response("{}", { status: 400 })] }));
  const state = await startConnect();
  assert.equal((await call("GET", `/api/notion/callback?state=${state}&code=bad`)).location, "/me?notion=error");
  assert.equal((d1.sqlite.prepare("SELECT count(*) AS n FROM notion_connections").get() as { n: number }).n, 0);
});

test("disconnect revokes the grant, deletes the connection and leaves other accounts alone", async () => {
  const fake = fakeNotion({ tokenResponses: [tokenBody(), tokenBody({ refresh_token: "refresh-b" })] });
  const { call, d1, as, startConnect } = await setup(fake);
  await call("GET", `/api/notion/callback?state=${await startConnect()}&code=abc`);
  as(B);
  await call("GET", `/api/notion/callback?state=${await startConnect()}&code=abc`);
  await startConnect(); // an unused state for B
  as(A);
  const response = await call("POST", "/api/notion/disconnect");
  assert.deepEqual([response.status, response.body], [200, { ok: true, enabled: true, connected: false }]);
  assert.ok(fake.calls.some(item => item.url.endsWith("/revoke") && item.body.includes("refresh-1")));
  assert.deepEqual((d1.sqlite.prepare("SELECT user_id FROM notion_connections").all() as Array<{ user_id: string }>).map(row => row.user_id), [B]);
  assert.equal((d1.sqlite.prepare("SELECT count(*) AS n FROM notion_oauth_states").get() as { n: number }).n, 1);
  assert.equal((await call("POST", "/api/notion/disconnect")).status, 200); // idempotent
});

test("responses never contain tokens, even on errors", async () => {
  const { call, startConnect } = await setup();
  const texts = [
    (await call("POST", "/api/notion/connect")).text,
    (await call("GET", `/api/notion/callback?state=${await startConnect()}&code=abc`)).text,
    (await call("GET", "/api/notion/status")).text,
    (await call("POST", "/api/notion/disconnect")).text,
  ];
  for (const text of texts) assert.doesNotMatch(text, /access-1|refresh-1|code_verifier/);
});

// ---------- account deletion and ban purge ----------

const deletionClient = (calls: string[]) => ({
  from: () => { const query: any = { select: () => query, eq: () => query, range: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: null, error: null }) }; return query; },
  rpc: async (name: string) => { calls.push(name); return { data: null, error: null }; },
  storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) },
  auth: { admin: { deleteUser: async (owner: string) => { calls.push(`auth:${owner}`); return { error: null }; } } },
}) as unknown as SupabaseClient;

async function seedTwo() {
  const d1 = await fullD1({ notion: true });
  const store = createNotionStore(d1, { tokenKey: TOKEN_KEY });
  for (const user of [A, B]) {
    await store.saveConnection(user, { workspaceId: "w", workspaceName: "W", notionUserId: null, accessToken: `a-${user}`, refreshToken: `r-${user}`, accessExpiresAt: 2, refreshCapAt: 3 });
    await store.createState(user, { codeVerifier: "v", returnTo: "/me" });
    await store.takeExportSlot(user);
    d1.sqlite.prepare("INSERT OR REPLACE INTO notion_export_throttle(user_id,next_at) VALUES(?,?)").run(user, 1);
  }
  const ids = (table: string) => (d1.sqlite.prepare(`SELECT user_id FROM ${table}`).all() as Array<{ user_id: string }>).map(row => row.user_id);
  return { d1, ids };
}

test("deleting an account removes its Notion connection and pending states before Auth, and only its own", async () => {
  const { d1, ids } = await seedTwo();
  const calls: string[] = [];
  const order: string[] = [];
  const watched = { ...d1, prepare: (sql: string) => { if (/^DELETE FROM notion_/.test(sql)) order.push("notion-delete"); return d1.prepare(sql); } };
  const client = deletionClient(calls);
  const withOrder = new Proxy(client, { get: (target, prop) => prop === "auth" ? { admin: { deleteUser: async (owner: string) => { order.push("auth"); return (target as any).auth.admin.deleteUser(owner); } } } : (target as any)[prop] });
  await deleteOwnedAccount(withOrder as SupabaseClient, A, { STUDY_DB: watched } as unknown as CloudflareEnv);
  assert.deepEqual([ids("notion_connections"), ids("notion_oauth_states"), ids("notion_export_throttle")], [[B], [B], [B]]);
  assert.deepEqual(order, [...Array(7).fill("notion-delete"), "auth"]);
});

test("deleting an account before migration 0017 still succeeds", async () => {
  const calls: string[] = [];
  await deleteOwnedAccount(deletionClient(calls), A, { STUDY_DB: await fullD1({ notion: false }) } as unknown as CloudflareEnv);
  assert.equal(calls.at(-1), `auth:${A}`);
});

test("the banned-account purge removes the Notion rows of that account only", async () => {
  const { d1, ids } = await seedTwo();
  const bannedAt = "2026-06-01T00:00:00Z";
  d1.sqlite.prepare("INSERT INTO study_domain_account_fences (user_id, reason, source_banned_at, created_at) VALUES (?, 'banned', ?, 't')").run(A, canonicalTimestamp(bannedAt));
  const row = { banned: true, banned_at: bannedAt, delete_after: "2026-09-01T00:00:00Z", purged_at: null };
  const query: any = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: row, error: null }) };
  const client = { from: () => query } as unknown as SupabaseClient;
  assert.equal(await purgeBannedMemoriesD1(client, d1, A, NOW, bannedAt), true);
  assert.deepEqual([ids("notion_connections"), ids("notion_oauth_states"), ids("notion_export_throttle")], [[B], [B], [B]]);
});

test("a banned or deleting account cannot start a new Notion connection", async () => {
  const { call, d1 } = await setup();
  d1.sqlite.prepare("INSERT INTO study_domain_account_fences (user_id, reason, created_at) VALUES (?, 'deleting', 't')").run(A);
  const response = await call("POST", "/api/notion/connect");
  assert.equal(response.status >= 400, true);
  assert.equal((d1.sqlite.prepare("SELECT count(*) AS n FROM notion_oauth_states").get() as { n: number }).n, 0);
});
