import test from "node:test";
import assert from "node:assert/strict";
import { A, B, AUTH_SERVER, RESOURCE_URL, TOKEN_KEY, fakeNotion, invalidGrant, notionD1, tokenBody } from "./support-notion.ts";
import { clearNotionMetadataCache, createNotionOAuth } from "../cloudflare/api/notion/oauth.ts";
import { createNotionStore } from "../cloudflare/api/notion/store.ts";
import { pkceChallenge } from "../cloudflare/api/notion/crypto.ts";
import { NOTION_STATE_TTL_MS } from "../shared/notion.ts";

// Notion OAuth（F22 N1）：发现、注册、PKCE、一次性 state、换码、串行刷新、invalid_grant。

const ORIGIN = "https://app.test";
const HOUR = 3_600_000;

async function setup(fake = fakeNotion({ tokenResponses: [tokenBody()] }), options: { sleep?: (ms: number) => Promise<void> } = {}) {
  clearNotionMetadataCache();
  const d1 = await notionD1();
  let clock = 1_000_000;
  const store = createNotionStore(d1, { tokenKey: TOKEN_KEY, now: () => clock });
  const oauth = createNotionOAuth({ store, fetch: fake.fetch, now: () => clock, resourceMetadataUrl: RESOURCE_URL, sleep: options.sleep ?? (() => new Promise(resolve => setTimeout(resolve, 1))) });
  return { d1, store, oauth, fake, tick: (ms: number) => { clock += ms; }, now: () => clock };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

/** 走完授权，让用户 A 有一条连接；返回 state。 */
async function connect(ctx: Ctx, user = A) {
  const url = new URL(await ctx.oauth.beginAuthorization(user, { origin: ORIGIN, returnTo: "/me" }));
  const result = await ctx.oauth.completeAuthorization({ state: url.searchParams.get("state")!, code: "code-1" });
  assert.equal(result.ok, true, JSON.stringify(result));
}
const form = (body: string) => Object.fromEntries(new URLSearchParams(body));

test("discovery follows protected-resource metadata to the first authorization server and is cached", async () => {
  const { oauth, fake } = await setup();
  const meta = await oauth.discover();
  assert.deepEqual(meta, {
    authorizationEndpoint: `${AUTH_SERVER}/authorize`, tokenEndpoint: `${AUTH_SERVER}/token`,
    registrationEndpoint: `${AUTH_SERVER}/register`, revocationEndpoint: `${AUTH_SERVER}/revoke`,
  });
  await oauth.discover();
  assert.deepEqual(fake.calls.map(call => call.url), [RESOURCE_URL, `${AUTH_SERVER}/.well-known/oauth-authorization-server`]);
});

test("discovery rejects metadata that is not https or does not offer S256", async () => {
  for (const mutate of [
    (meta: Record<string, unknown>) => { meta.token_endpoint = "http://auth.notion.test/token"; },
    (meta: Record<string, unknown>) => { meta.code_challenge_methods_supported = ["plain"]; },
    (meta: Record<string, unknown>) => { delete meta.authorization_endpoint; },
  ]) {
    const base = fakeNotion();
    const fetchImpl: typeof fetch = async (input, init) => {
      const response = await base.fetch(input, init);
      if (String(input).endsWith("oauth-authorization-server")) { const meta = await response.json() as Record<string, unknown>; mutate(meta); return new Response(JSON.stringify(meta)); }
      return response;
    };
    const { oauth } = await setup({ ...base, fetch: fetchImpl });
    await assert.rejects(oauth.discover(), (error: any) => error.code === "notion_discovery_failed");
  }
});

test("the client is registered once as a public client and reused", async () => {
  const { oauth, store, fake } = await setup();
  await oauth.beginAuthorization(A, { origin: ORIGIN });
  await oauth.beginAuthorization(B, { origin: "https://other.test" });
  assert.equal(fake.registrations(), 1);
  const registration = fake.calls.find(call => call.url.endsWith("/register"))!;
  assert.deepEqual(JSON.parse(registration.body), {
    client_name: "StudyWAM", redirect_uris: [`${ORIGIN}/api/notion/callback`],
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none",
  });
  assert.equal((await store.getOAuthClient())?.redirectUri, `${ORIGIN}/api/notion/callback`);
});

test("a failed registration stores nothing and starts no authorization", async () => {
  const { oauth, store, d1 } = await setup(fakeNotion({ registrationStatus: 500 }));
  await assert.rejects(oauth.beginAuthorization(A, { origin: ORIGIN }), (error: any) => error.code === "notion_registration_failed");
  assert.equal(await store.getOAuthClient(), null);
  assert.equal((d1.sqlite.prepare("SELECT count(*) AS n FROM notion_oauth_states").get() as { n: number }).n, 0);
});

test("the authorization URL uses PKCE S256 and the stored verifier matches its challenge", async () => {
  const { oauth, store } = await setup();
  const url = new URL(await oauth.beginAuthorization(A, { origin: ORIGIN, returnTo: "/me?tab=x" }));
  assert.equal(`${url.origin}${url.pathname}`, `${AUTH_SERVER}/authorize`);
  const params = url.searchParams;
  assert.deepEqual([params.get("response_type"), params.get("client_id"), params.get("redirect_uri"), params.get("code_challenge_method")],
    ["code", "client-1", `${ORIGIN}/api/notion/callback`, "S256"]);
  const record = await store.consumeState(params.get("state")!);
  assert.equal(params.get("code_challenge"), await pkceChallenge(record!.codeVerifier));
  assert.equal(record!.returnTo, "/me?tab=x");
  assert.ok(record!.codeVerifier.length >= 43);
});

test("an external return_to is replaced by the default page when it reaches the OAuth layer", async () => {
  const { oauth, store } = await setup();
  const url = new URL(await oauth.beginAuthorization(A, { origin: ORIGIN, returnTo: "https://evil.test/x" }));
  assert.equal((await store.consumeState(url.searchParams.get("state")!))?.returnTo, "/me");
});

test("the callback exchanges the code with the verifier and stores the workspace and encrypted tokens", async () => {
  const ctx = await setup();
  await connect(ctx);
  const exchange = form(ctx.fake.tokenCalls()[0].body);
  assert.deepEqual([exchange.grant_type, exchange.code, exchange.client_id, exchange.redirect_uri], ["authorization_code", "code-1", "client-1", `${ORIGIN}/api/notion/callback`]);
  assert.ok(exchange.code_verifier);
  assert.equal("client_secret" in exchange, false);
  assert.deepEqual(await ctx.store.getSummary(A), { workspaceName: "Test Workspace", needsReconnect: false, exportPageId: null });
  const tokens = await ctx.store.getTokens(A);
  assert.deepEqual([tokens?.accessToken, tokens?.refreshToken, tokens?.accessExpiresAt], ["access-1", "refresh-1", ctx.now() + 28_800_000]);
});

test("a state cannot be replayed, has expired, or belongs to another account", async () => {
  const ctx = await setup(fakeNotion({ tokenResponses: [tokenBody(), tokenBody({ access_token: "access-x" })] }));
  const fresh = async (user = A) => new URL(await ctx.oauth.beginAuthorization(user, { origin: ORIGIN })).searchParams.get("state")!;

  const first = await fresh();
  assert.equal((await ctx.oauth.completeAuthorization({ state: first, code: "c" })).ok, true);
  const replay = await ctx.oauth.completeAuthorization({ state: first, code: "c" });
  assert.deepEqual([replay.ok, (replay as any).code, (replay as any).returnTo], [false, "notion_invalid_state", null]);

  const stale = await fresh();
  ctx.tick(NOTION_STATE_TTL_MS + 1);
  assert.equal((await ctx.oauth.completeAuthorization({ state: stale, code: "c" })).ok, false);

  const foreign = await fresh(A);
  assert.equal((await ctx.oauth.completeAuthorization({ state: foreign, code: "c", expectedUserId: B })).ok, false);
  assert.equal(await ctx.store.getSummary(B), null);
  assert.equal(ctx.fake.tokenCalls().length, 1, "only the valid callback reached Notion");
});

test("a failed code exchange keeps nothing but reports where to return", async () => {
  const ctx = await setup(fakeNotion({ tokenResponses: [new Response("{}", { status: 400 })] }));
  const state = new URL(await ctx.oauth.beginAuthorization(A, { origin: ORIGIN, returnTo: "/me?x=1" })).searchParams.get("state")!;
  const result = await ctx.oauth.completeAuthorization({ state, code: "bad" });
  assert.deepEqual(result, { ok: false, code: "notion_token_exchange_failed", returnTo: "/me?x=1" });
  assert.equal(await ctx.store.getSummary(A), null);
});

test("a fresh access token is returned without calling Notion", async () => {
  const ctx = await setup();
  await connect(ctx);
  ctx.tick(HOUR);
  assert.equal(await ctx.oauth.getAccessToken(A), "access-1");
  assert.equal(ctx.fake.tokenCalls().length, 1);
});

test("an expired token is refreshed and the rotated pair is stored together", async () => {
  const ctx = await setup(fakeNotion({ tokenResponses: [tokenBody(), tokenBody({ access_token: "access-2", refresh_token: "refresh-2", expires_in: 100_000 })] }));
  await connect(ctx);
  ctx.tick(8 * HOUR);
  assert.equal(await ctx.oauth.getAccessToken(A), "access-2");
  const refresh = form(ctx.fake.tokenCalls()[1].body);
  assert.deepEqual([refresh.grant_type, refresh.refresh_token, refresh.client_id], ["refresh_token", "refresh-1", "client-1"]);
  const tokens = await ctx.store.getTokens(A);
  assert.deepEqual([tokens?.accessToken, tokens?.refreshToken, tokens?.revision], ["access-2", "refresh-2", 3]);
  assert.equal(tokens?.refreshCapAt, (await ctx.store.getTokens(A))?.refreshCapAt); // the 180 day cap is not extended by refreshing
});

test("concurrent callers cause exactly one refresh request", async () => {
  const ctx = await setup(fakeNotion({ delayTokenMs: 30, tokenResponses: [tokenBody(), tokenBody({ access_token: "access-2", refresh_token: "refresh-2" })] }));
  await connect(ctx);
  ctx.tick(9 * HOUR);
  const results = await Promise.all([ctx.oauth.getAccessToken(A), ctx.oauth.getAccessToken(A), ctx.oauth.getAccessToken(A), ctx.oauth.getAccessToken(A)]);
  assert.deepEqual(results, ["access-2", "access-2", "access-2", "access-2"]);
  assert.equal(ctx.fake.tokenCalls().length, 2); // the code exchange plus a single refresh
  assert.equal((await ctx.store.getTokens(A))?.refreshToken, "refresh-2");
});

test("a refresh without a new refresh_token keeps the old one", async () => {
  const ctx = await setup(fakeNotion({ tokenResponses: [tokenBody(), new Response(JSON.stringify({ access_token: "access-2", expires_in: 3600 }))] }));
  await connect(ctx);
  ctx.tick(9 * HOUR);
  await ctx.oauth.getAccessToken(A);
  assert.equal((await ctx.store.getTokens(A))?.refreshToken, "refresh-1");
});

test("invalid_grant is terminal: tokens are deleted, the state is needsReconnect, and nothing is retried", async () => {
  const ctx = await setup(fakeNotion({ tokenResponses: [tokenBody(), invalidGrant()] }));
  await connect(ctx);
  ctx.tick(9 * HOUR);
  await assert.rejects(ctx.oauth.getAccessToken(A), (error: any) => error.code === "notion_needs_reconnect");
  assert.equal(ctx.fake.tokenCalls().length, 2);
  const stored = ctx.d1.sqlite.prepare("SELECT access_enc, refresh_enc, needs_reconnect, refresh_lease_until FROM notion_connections").get() as Record<string, unknown>;
  assert.deepEqual({ ...stored }, { access_enc: null, refresh_enc: null, needs_reconnect: 1, refresh_lease_until: null });
  assert.equal((await ctx.store.getSummary(A))?.needsReconnect, true);
  await assert.rejects(ctx.oauth.getAccessToken(A), (error: any) => error.code === "notion_needs_reconnect");
  assert.equal(ctx.fake.tokenCalls().length, 2, "no second refresh attempt");
});

test("a rejected refresh that did not consume the token releases the lease for a later retry", async () => {
  const ctx = await setup(fakeNotion({ tokenResponses: [tokenBody(), new Response("{}", { status: 429 }), tokenBody({ access_token: "access-2", refresh_token: "refresh-2" })] }));
  await connect(ctx);
  ctx.tick(9 * HOUR);
  await assert.rejects(ctx.oauth.getAccessToken(A), (error: any) => error.code === "notion_refresh_failed");
  assert.equal((await ctx.store.getTokens(A))?.refreshToken, "refresh-1");
  assert.equal(await ctx.oauth.getAccessToken(A), "access-2");
});

test("a token rejected with 401 is refreshed once, unless someone else already replaced it", async () => {
  const ctx = await setup(fakeNotion({ tokenResponses: [tokenBody(), tokenBody({ access_token: "access-2", refresh_token: "refresh-2" })] }));
  await connect(ctx);
  assert.equal(await ctx.oauth.getAccessToken(A, { rejected: "access-1" }), "access-2"); // still valid by the clock, but Notion refused it
  assert.equal(await ctx.oauth.getAccessToken(A, { rejected: "access-1" }), "access-2"); // already replaced: no second refresh
  assert.equal(ctx.fake.tokenCalls().length, 2);
});

test("a refresh token past the 180 day cap needs a reconnect without asking Notion", async () => {
  const ctx = await setup();
  await connect(ctx);
  ctx.tick(181 * 24 * HOUR);
  await assert.rejects(ctx.oauth.getAccessToken(A), (error: any) => error.code === "notion_needs_reconnect");
  assert.equal(ctx.fake.tokenCalls().length, 1);
});

test("a caller that cannot get the lease waits and then reads the refreshed token", async () => {
  const ctx = await setup();
  await connect(ctx);
  ctx.tick(9 * HOUR);
  const otherLease = await ctx.store.acquireRefreshLease(A);
  assert.ok(otherLease); // someone else is refreshing
  let polls = 0;
  const waiting = createNotionOAuth({
    store: ctx.store, fetch: ctx.fake.fetch, now: ctx.now, resourceMetadataUrl: RESOURCE_URL,
    sleep: async () => {
      polls += 1;
      if (polls === 3) assert.equal(await ctx.store.commitRefreshedTokens(A, otherLease, { accessToken: "access-by-other", refreshToken: "refresh-by-other", accessExpiresAt: ctx.now() + 8 * HOUR, refreshCapAt: ctx.now() + 99 * HOUR }), true);
    },
  });
  assert.equal(await waiting.getAccessToken(A), "access-by-other");
  assert.equal(polls, 3);
  assert.equal(ctx.fake.tokenCalls().length, 1);
});

test("a lease that never frees gives up after about three seconds without calling Notion", async () => {
  let polls = 0;
  const ctx = await setup(undefined, { sleep: async () => { polls += 1; } });
  await connect(ctx);
  ctx.tick(9 * HOUR);
  await ctx.store.acquireRefreshLease(A);
  await assert.rejects(ctx.oauth.getAccessToken(A), (error: any) => error.code === "notion_refresh_busy");
  assert.equal(polls, 30);
  assert.equal(ctx.fake.tokenCalls().length, 1);
});

test("an account without a connection is not connected", async () => {
  const ctx = await setup();
  await assert.rejects(ctx.oauth.getAccessToken(A), (error: any) => error.code === "notion_not_connected");
  await connect(ctx);
  await assert.rejects(ctx.oauth.getAccessToken(B), (error: any) => error.code === "notion_not_connected");
});

test("revocation is best effort", async () => {
  const ctx = await setup();
  await connect(ctx);
  await ctx.oauth.revoke(A);
  const call = ctx.fake.calls.find(item => item.url.endsWith("/revoke"))!;
  assert.deepEqual(form(call.body), { token: "refresh-1", token_type_hint: "refresh_token", client_id: "client-1" });

  const failing = createNotionOAuth({ store: ctx.store, fetch: async (input, init) => { if (String(input).endsWith("/revoke")) throw new Error("network down"); return ctx.fake.fetch(input, init); }, now: ctx.now, resourceMetadataUrl: RESOURCE_URL });
  await failing.revoke(A); // does not throw
  await ctx.oauth.revoke(B); // no connection: nothing to do
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

for (const outcome of ["invalid_grant", "success"] as const) {
  test(`late ${outcome} after disconnect/reconnect cannot modify the new connection`, async () => {
    const ctx = await setup(); await connect(ctx); ctx.tick(9 * HOUR);
    const started = deferred<void>(), response = deferred<Response>();
    const oauth = createNotionOAuth({ store: ctx.store, now: ctx.now, resourceMetadataUrl: RESOURCE_URL,
      fetch: async (input, init) => {
        if (String(input).endsWith("/token")) { started.resolve(); return response.promise; }
        return ctx.fake.fetch(input, init);
      } });
    const pending = oauth.getAccessToken(A).then(value => ({ value }), error => ({ error }));
    await started.promise;
    await ctx.store.deleteConnection(A);
    await ctx.store.saveConnection(A, { workspaceId: "new", workspaceName: "New space", notionUserId: "new-user",
      accessToken: "new-access", refreshToken: "new-refresh", accessExpiresAt: ctx.now() + 8 * HOUR, refreshCapAt: ctx.now() + 99 * HOUR });
    const newLease = (await ctx.store.acquireRefreshLease(A))!;
    response.resolve(outcome === "success" ? tokenBody({ access_token: "old-rotated", refresh_token: "old-refresh-rotated" }) : invalidGrant());
    await pending;
    const after = await ctx.store.getTokens(A);
    assert.equal(after?.accessToken, "new-access"); assert.equal(after?.refreshToken, "new-refresh");
    assert.equal(after?.needsReconnect, false);
    assert.equal((await ctx.store.getSummary(A))?.workspaceName, "New space");
    assert.equal(await ctx.store.acquireRefreshLease(A), null, "old cleanup cannot clear the new connection's lease");
    await ctx.store.releaseRefreshLease(A, newLease);
  });
}

test("late invalid_grant after reauthorization without disconnect cannot clear fresh tokens", async () => {
  const ctx = await setup(); await connect(ctx); ctx.tick(9 * HOUR);
  const started = deferred<void>(), response = deferred<Response>();
  const oauth = createNotionOAuth({ store: ctx.store, now: ctx.now, resourceMetadataUrl: RESOURCE_URL,
    fetch: async (input, init) => {
      if (String(input).endsWith("/token")) { started.resolve(); return response.promise; }
      return ctx.fake.fetch(input, init);
    } });
  const pending = oauth.getAccessToken(A).catch(() => undefined); await started.promise;
  await ctx.store.saveConnection(A, { workspaceId: "ws", workspaceName: "Space", notionUserId: "u",
    accessToken: "reauthorized", refreshToken: "reauthorized-refresh", accessExpiresAt: ctx.now() + 8 * HOUR, refreshCapAt: ctx.now() + 99 * HOUR });
  response.resolve(invalidGrant()); await pending;
  assert.equal((await ctx.store.getTokens(A))?.accessToken, "reauthorized");
  assert.equal((await ctx.store.getTokens(A))?.needsReconnect, false);
});

test("expired in-flight refresh never hands its rotating token to a second request", async () => {
  const ctx = await setup(); await connect(ctx); ctx.tick(9 * HOUR);
  let calls = 0;
  const started = deferred<void>(), response = deferred<Response>();
  const oauth = createNotionOAuth({ store: ctx.store, now: ctx.now, resourceMetadataUrl: RESOURCE_URL,
    fetch: async (input, init) => {
      if (String(input).endsWith("/token")) { calls++; started.resolve(); return response.promise; }
      return ctx.fake.fetch(input, init);
    } });
  const pending = oauth.getAccessToken(A).catch(() => undefined); await started.promise;
  ctx.tick(20_001);
  await assert.rejects(oauth.getAccessToken(A), (e: any) => e.code === "notion_needs_reconnect");
  response.resolve(tokenBody({ access_token: "late", refresh_token: "late-refresh" })); await pending;
  assert.equal(calls, 1); assert.equal((await ctx.store.getTokens(A))?.needsReconnect, true);
});

test("slow cold discovery cannot dispatch a refresh after its lease expired", async () => {
  const ctx = await setup(); await connect(ctx); ctx.tick(9 * HOUR); clearNotionMetadataCache();
  const oauth = createNotionOAuth({ store: ctx.store, now: ctx.now, resourceMetadataUrl: RESOURCE_URL,
    fetch: async (input, init) => { if (String(input) === RESOURCE_URL) ctx.tick(20_001); return ctx.fake.fetch(input, init); } });
  await assert.rejects(oauth.getAccessToken(A), (e: any) => e.code === "notion_needs_reconnect");
  assert.equal(ctx.fake.tokenCalls().length, 1, "only original code exchange reached token endpoint");
});

for (const mode of ["network", "malformed", "server"] as const) {
  test(`an ambiguous ${mode} refresh result cannot be replayed`, async () => {
    const ctx = await setup(); await connect(ctx); ctx.tick(9 * HOUR); let calls = 0;
    const oauth = createNotionOAuth({ store: ctx.store, now: ctx.now, resourceMetadataUrl: RESOURCE_URL,
      fetch: async (input, init) => {
        if (!String(input).endsWith("/token")) return ctx.fake.fetch(input, init);
        calls++;
        if (mode === "network") throw new Error("response lost");
        return mode === "malformed" ? new Response("{not-json") : new Response("{}", { status: 503 });
      } });
    await assert.rejects(oauth.getAccessToken(A), (e: any) => e.code === "notion_needs_reconnect");
    await assert.rejects(oauth.getAccessToken(A), (e: any) => e.code === "notion_needs_reconnect");
    assert.equal(calls, 1);
  });
}

test("failed database commit after rotation leaves the lease fenced instead of replaying old tokens", async () => {
  const ctx = await setup(); await connect(ctx); ctx.tick(9 * HOUR); let calls = 0;
  const store = { ...ctx.store, commitRefreshedTokens: async () => { throw new Error("D1 write unavailable"); } };
  const oauth = createNotionOAuth({ store, now: ctx.now, resourceMetadataUrl: RESOURCE_URL, sleep: async () => {},
    fetch: async (input, init) => {
      if (!String(input).endsWith("/token")) return ctx.fake.fetch(input, init);
      calls++; return tokenBody({ access_token: "rotated", refresh_token: "rotated-refresh" });
    } });
  await assert.rejects(oauth.getAccessToken(A), /D1 write unavailable/);
  await assert.rejects(oauth.getAccessToken(A), (e: any) => e.code === "notion_refresh_busy");
  assert.equal(calls, 1);
  ctx.tick(20_001);
  await assert.rejects(oauth.getAccessToken(A), (e: any) => e.code === "notion_needs_reconnect");
  assert.equal(calls, 1);
});
