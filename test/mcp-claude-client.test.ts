import test from "node:test";
import assert from "node:assert/strict";
import { mcpHarness, alice } from "./helpers/mcpHarness.ts";
import { handleOAuth, authenticateMcp, config, pkce } from "../cloudflare/api/mcp/oauth.ts";
import { mcpAccessAllowed, assertMcpAccess, type McpAccessCheck } from "../cloudflare/api/mcp/access.ts";
import { MCP_BROWSER_ORIGINS } from "../cloudflare/api/mcp/server.ts";
import { mcpClientName } from "../src/chatgpt/clientName.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";

const CHATGPT_ID = "https://chatgpt.com/oauth/client.json";
const CHATGPT_CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";
const CLAUDE_ID = "studywam-claude";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

function withClaude(env: CloudflareEnv) {
  env.STUDY_MCP_CLAUDE_CLIENT_ID = CLAUDE_ID;
  env.STUDY_MCP_CLAUDE_REDIRECT_URIS = JSON.stringify([CLAUDE_CALLBACK, "https://claude.com/api/mcp/auth_callback"]);
  return env;
}
const form = { "Content-Type": "application/x-www-form-urlencoded" };

async function connect(h: Awaited<ReturnType<typeof mcpHarness>>, access?: McpAccessCheck) {
  const req = (path: string, init: RequestInit = {}) => handleOAuth(new Request(`https://study.test${path}`, init), h.env, () => h.client, access);
  const verifier = "c".repeat(64);
  // Claude omits nothing required, but resource/scope may be absent; both default to this server.
  const query = new URLSearchParams({ client_id: CLAUDE_ID, redirect_uri: CLAUDE_CALLBACK, response_type: "code",
    state: "claude-state", code_challenge_method: "S256", code_challenge: await pkce(verifier) });
  const approve = (q = query) => req("/oauth/authorize", { method: "POST",
    headers: { Origin: "https://study.test", Authorization: `Bearer session-${alice}` },
    body: JSON.stringify({ query: q.toString(), approve: true }) });
  return { req, verifier, query, approve };
}

test('OAuth refusal issues no code or token and does not authorize individual learning writes',async()=>{
  const h=await mcpHarness();withClaude(h.env);
  try {
    const {req,query}=await connect(h);
    const response=await req('/oauth/authorize',{method:'POST',headers:{Origin:'https://study.test',Authorization:`Bearer session-${alice}`},body:JSON.stringify({query:query.toString(),approve:false})});
    const body:any=await response.json();
    assert.equal(new URL(body.redirect).searchParams.get('error'),'access_denied');
    for(const table of ['study_mcp_codes','study_mcp_tokens','study_mcp_refresh_tokens'])assert.equal((await h.db.query(`select * from ${table}`)).rows.length,0);
  } finally {await h.db.close();}
});

test("F12 Claude: consent, code, token and refresh work with the Claude client and callback", async () => {
  const h = await mcpHarness(); withClaude(h.env);
  try {
    const { req, verifier, query, approve } = await connect(h);
    assert.equal((await req(`/oauth/authorize?${query}`)).status, 200);
    const grant: any = await (await approve()).json();
    const callback = new URL(grant.redirect);
    assert.equal(callback.origin + callback.pathname, CLAUDE_CALLBACK);
    assert.equal(callback.searchParams.get("state"), "claude-state");
    const code = callback.searchParams.get("code")!;
    const codeRow: any = (await h.db.query("select client_id, scope from study_mcp_codes")).rows[0];
    assert.equal(codeRow.client_id, CLAUDE_ID);
    assert.equal(codeRow.scope, "study:read study:write");

    // A code issued to Claude cannot be redeemed by the ChatGPT client.
    const stolen = await req("/oauth/token", { method: "POST", headers: form, body: new URLSearchParams({
      grant_type: "authorization_code", client_id: CHATGPT_ID, redirect_uri: CHATGPT_CALLBACK, code, code_verifier: verifier }) });
    assert.equal(stolen.status, 400);

    const exchanged = await req("/oauth/token", { method: "POST", headers: form, body: new URLSearchParams({
      grant_type: "authorization_code", client_id: CLAUDE_ID, redirect_uri: CLAUDE_CALLBACK, code, code_verifier: verifier }) });
    assert.equal(exchanged.status, 200);
    const tokens: any = await exchanged.json();
    const identity = await authenticateMcp(new Request("https://study.test/mcp", { headers: { Authorization: `Bearer ${tokens.access_token}` } }), h.env, h.client);
    assert.equal(identity.user.id, alice);

    const refreshedByChatgpt = await req("/oauth/token", { method: "POST", headers: form, body: new URLSearchParams({
      grant_type: "refresh_token", client_id: CHATGPT_ID, refresh_token: tokens.refresh_token }) });
    assert.equal(refreshedByChatgpt.status, 400);
    const refreshed = await req("/oauth/token", { method: "POST", headers: form, body: new URLSearchParams({
      grant_type: "refresh_token", client_id: CLAUDE_ID, refresh_token: tokens.refresh_token }) });
    assert.equal(refreshed.status, 200);

    // A wrong resource is still rejected even though an absent one is accepted.
    const wrong = new URLSearchParams(query); wrong.set("resource", "https://other.test/mcp");
    assert.equal((await req(`/oauth/authorize?${wrong}`)).status, 400);
    // Claude cannot use ChatGPT's callback, and vice versa.
    const crossed = new URLSearchParams(query); crossed.set("redirect_uri", CHATGPT_CALLBACK);
    assert.equal((await req(`/oauth/authorize?${crossed}`)).status, 400);
  } finally { await h.db.close(); }
});

test("F12 Claude: unconfigured Claude is rejected while ChatGPT keeps working; bad config fails closed", async () => {
  const h = await mcpHarness();
  try {
    const { req, query } = await connect(h);
    assert.equal((await req(`/oauth/authorize?${query}`)).status, 400);
    assert.deepEqual(config(h.env).clients.map(c => c.id), [CHATGPT_ID]);
    assert.deepEqual(config(withClaude(h.env)).clients.map(c => c.id), [CHATGPT_ID, CLAUDE_ID]);
    for (const [id, uris] of [[CLAUDE_ID, ""], ["", JSON.stringify([CLAUDE_CALLBACK])], [CHATGPT_ID, JSON.stringify([CLAUDE_CALLBACK])], [CLAUDE_ID, JSON.stringify(["http://claude.ai/cb"])], [CLAUDE_ID, "not json"]]) {
      const env = { ...h.env, STUDY_MCP_CLAUDE_CLIENT_ID: id, STUDY_MCP_CLAUDE_REDIRECT_URIS: uris } as CloudflareEnv;
      assert.throws(() => config(env), (e: any) => e.reason === "mcp_configuration", `${id} ${uris}`);
    }
  } finally { await h.db.close(); }
});

test("F12 Max only: consent and every tool call require Max-equivalent access", async () => {
  const h = await mcpHarness(); withClaude(h.env);
  try {
    let allowed = true;
    // The real check, fed a Plus account while `allowed` is false.
    const access: McpAccessCheck = async (_client, userId) => {
      if (!allowed) await assertMcpAccess(fakeClient({ admin: false, entitlement: { plan_key: "plus" } }).client, userId);
    };
    const { req, verifier, approve } = await connect(h, access);
    allowed = false;
    const denied = await approve();
    assert.equal(denied.status, 403);
    assert.equal(((await denied.json()) as any).error, "mcp_plan_required");
    assert.equal(((await h.db.query("select count(*)::int as n from study_mcp_codes")).rows[0] as any).n, 0);

    allowed = true;
    const code = new URL(((await (await approve()).json()) as any).redirect).searchParams.get("code")!;
    const tokens: any = await (await req("/oauth/token", { method: "POST", headers: form, body: new URLSearchParams({
      grant_type: "authorization_code", client_id: CLAUDE_ID, redirect_uri: CLAUDE_CALLBACK, code, code_verifier: verifier }) })).json();
    const call = new Request("https://study.test/mcp", { headers: { Authorization: `Bearer ${tokens.access_token}` } });
    allowed = false;
    await assert.rejects(() => authenticateMcp(call, h.env, h.client, access), (e: any) => e.statusCode === 403 && e.reason === "mcp_plan_required");
  } finally { await h.db.close(); }
});

function fakeClient({ admin, entitlement, pending = null }: { admin: boolean; entitlement: Record<string, unknown> | null; pending?: Record<string, unknown> | null }) {
  const reads: string[] = [];
  const result = (table: string) => ({ data: table === "app_settings" ? { setting_value: { mode: "subscriptions" } }
    : table === "admin_users" ? (admin ? { user_id: "u" } : null) : table === "usage_entitlements" ? entitlement : pending, error: null });
  const client: any = { from(table: string) {
    reads.push(table);
    const b: any = { select: () => b, eq: () => b, not: () => b, limit: () => b, abortSignal: () => b, maybeSingle: async () => result(table) };
    return b;
  } };
  return { client, reads };
}

test("F12 Max only: developers, Max, lifetime and unlocked pass; Plus, Pro, free and expired Max do not", async () => {
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const past = new Date(Date.now() - 86_400_000).toISOString();
  const developer = fakeClient({ admin: true, entitlement: null });
  assert.equal(await mcpAccessAllowed(developer.client, "u"), true);
  assert.deepEqual(developer.reads, ["app_settings", "admin_users"]);
  const cases: [Record<string, unknown>, boolean][] = [
    [{ plan_key: "max", period_ends_at: future }, true],
    [{ plan_key: "max", period_ends_at: past }, false],
    [{ plan_key: "lifetime" }, true],
    [{ plan_key: "free", unlocked: true }, true],
    [{ plan_key: "pro", period_ends_at: future }, false],
    [{ plan_key: "plus", period_ends_at: future }, false],
    [{ plan_key: "free" }, false],
  ];
  for (const [row, expected] of cases) {
    assert.equal(await mcpAccessAllowed(fakeClient({ admin: false, entitlement: row }).client, "u"), expected, JSON.stringify(row));
  }
  await assert.rejects(() => assertMcpAccess(fakeClient({ admin: false, entitlement: { plan_key: "plus", period_ends_at: future } }).client, "u"),
    (e: any) => e.statusCode === 403 && e.reason === "mcp_plan_required");
});

test("F12 display and origins: consent page names the client; Claude browser origins are accepted", () => {
  assert.equal(mcpClientName(CHATGPT_ID), "ChatGPT");
  assert.equal(mcpClientName(CLAUDE_ID), "Claude");
  assert.equal(mcpClientName("https://unknown.example/client"), "https://unknown.example/client");
  assert.ok(MCP_BROWSER_ORIGINS.includes("https://claude.ai"));
  assert.ok(MCP_BROWSER_ORIGINS.includes("https://chatgpt.com"));
});
