import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SignJWT, generateKeyPair, exportJWK, type JWTPayload } from "jose";
import { localJwtVerifierFor } from "../cloudflare/api/auth/localJwt.ts";
import { requireVerifiedUser } from "../cloudflare/api/supabase.ts";
import { workerUser } from "../cloudflare/api/jobs/legacy-runtime.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import { withStudyTiming } from "../cloudflare/compat/_lib/study-timing.ts";

const id = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const keys = await generateKeyPair("ES256");
const jwk = { ...await exportJWK(keys.publicKey), kid: "current", alg: "ES256" };
let sequence = 0;
function fixture(t: TestContext, options: { banned?: boolean; verifiedId?: string; flag?: string; status?: number } = {}) {
  const base = `https://jwt-${++sequence}.supabase.test`;
  const counts = { fetch: 0, getUser: 0, checked: [] as string[] };
  t.mock.method(globalThis, "fetch", async () => {
    counts.fetch++;
    return Response.json({ keys: [jwk] }, { status: options.status || 200 });
  });
  const logs: string[] = [];
  t.mock.method(console, "log", (value: string) => { logs.push(value); });
  const user = { id: options.verifiedId || id, email: "student@example.test", user_metadata: { learning_stage: "university" }, app_metadata: { provider: "email" } };
  const client = {
    auth: { getUser: async () => { counts.getUser++; return { data: { user }, error: null }; } },
    from: () => {
      let checked = "";
      const query = { select: () => query, eq: (column: string, value: unknown) => {
        if (column === "user_id") checked = String(value); return query;
      }, maybeSingle: async () => { counts.checked.push(checked); return { data: options.banned ? { reason: "policy" } : null, error: null }; } };
      return query;
    },
  } as unknown as SupabaseClient;
  const env = { SUPABASE_URL: base, AUTH_LOCAL_JWT: options.flag ?? "1" } as CloudflareEnv;
  const sign = (claims: JWTPayload = {}, kid = "current") => new SignJWT({ sub: id, role: "authenticated", email: user.email,
    user_metadata: user.user_metadata, app_metadata: user.app_metadata, iss: `${base}/auth/v1`, aud: "authenticated",
    exp: Math.floor(Date.now() / 1000) + 3600, ...claims }).setProtectedHeader({ alg: "ES256", kid }).sign(keys.privateKey);
  const request = (token?: string) => new Request("https://studywam.test/api/ask-claude", { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const verify = (token?: string) => requireVerifiedUser(request(token), client, env);
  return { base, counts, logs, user, client, env, sign, request, verify };
}

test("valid asymmetric tokens skip getUser, preserve metadata, and reuse normalized JWKS cache", async t => {
  const f = fixture(t);
  const token = await f.sign();
  for (let i = 0; i < 20; i++) assert.deepEqual(await f.verify(token), f.user);
  assert.equal(f.counts.getUser, 0);
  assert.equal(f.counts.fetch, 1);
  assert.equal(f.counts.checked.length, 20);
  assert.equal(localJwtVerifierFor(f.base), localJwtVerifierFor(`${f.base}/`));
});

for (const [label, claims] of Object.entries({
  expired: { exp: Math.floor(Date.now() / 1000) - 60 }, issuer: { iss: "https://wrong.test/auth/v1" },
  audience: { aud: "anon" }, anonymous: { role: "anon" }, service: { role: "service_role" },
  subject: { sub: "not-a-uuid" }, missingExpiry: { exp: undefined }, future: { nbf: Math.floor(Date.now() / 1000) + 120 },
})) {
  test(`invalid ${label} returns 401 without getUser`, async t => {
    const f = fixture(t);
    await assert.rejects(f.verify(await f.sign(claims)), { status: 401, reason: "invalid_session" });
    assert.equal(f.counts.getUser, 0);
    assert.deepEqual(f.counts.checked, []);
  });
}

test("tampered signature returns 401 without getUser", async t => {
  const f = fixture(t);
  const parts = (await f.sign()).split(".");
  const signature = Buffer.from(parts[2]!, "base64url"); signature[0] ^= 1; parts[2] = signature.toString("base64url");
  await assert.rejects(f.verify(parts.join(".")), { status: 401, reason: "invalid_session" });
  assert.equal(f.counts.getUser, 0);
});

test("HS256 and unreadable headers fall back to Auth", async t => {
  const f = fixture(t);
  const token = await new SignJWT({ sub: id }).setProtectedHeader({ alg: "HS256" }).sign(new Uint8Array(32));
  assert.deepEqual(await f.verify(token), f.user);
  assert.deepEqual(await f.verify("malformed"), f.user);
  assert.equal(f.counts.getUser, 2); assert.equal(f.counts.fetch, 0);
  assert.deepEqual(f.logs.map(line => JSON.parse(line)), Array(2).fill({ event: "auth_local_fallback", why: "symmetric" }));
});

test("non-string alg in the header falls back to Auth without throwing", async t => {
  const f = fixture(t);
  const header = Buffer.from(JSON.stringify({ alg: 5, kid: "current" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub: id, role: "authenticated" })).toString("base64url");
  assert.deepEqual(await f.verify(`${header}.${payload}.c2ln`), f.user);
  assert.equal(f.counts.getUser, 1); assert.equal(f.counts.fetch, 0);
  assert.deepEqual(f.logs.map(line => JSON.parse(line)), [{ event: "auth_local_fallback", why: "symmetric" }]);
});

test("unknown kid reloads once after cooldown, then falls back without a 401", async t => {
  const f = fixture(t); await f.verify(await f.sign());
  const now = Date.now(); t.mock.method(Date, "now", () => now + 31_000);
  assert.deepEqual(await f.verify(await f.sign({}, "rotated")), f.user);
  assert.equal(f.counts.fetch, 2); assert.equal(f.counts.getUser, 1);
  assert.deepEqual(JSON.parse(f.logs[0]!), { event: "auth_local_fallback", why: "unknown_kid" });
});

for (const failure of ["server", "timeout", "network"] as const) {
  test(`JWKS ${failure} failure falls back to Auth`, async t => {
    const f = fixture(t, { status: 500 });
    if (failure !== "server") t.mock.method(globalThis, "fetch", async () => {
      throw failure === "timeout" ? new DOMException("timed out", "TimeoutError") : new TypeError("offline");
    });
    assert.deepEqual(await f.verify(await f.sign()), f.user);
    assert.equal(f.counts.getUser, 1);
    assert.deepEqual(JSON.parse(f.logs[0]!), { event: "auth_local_fallback", why: "jwks_unavailable" });
  });
}

for (const flag of ["0", "", "true"]) {
  test(`flag '${flag}' retains remote Auth`, async t => {
    const f = fixture(t, { flag }); assert.deepEqual(await f.verify(await f.sign()), f.user);
    assert.equal(f.counts.getUser, 1); assert.equal(f.counts.fetch, 0);
  });
}

test("missing token returns auth_required without fetching or checking bans", async t => {
  const f = fixture(t);
  await assert.rejects(f.verify(), { status: 401, reason: "auth_required" });
  assert.equal(f.counts.getUser, 0); assert.equal(f.counts.fetch, 0); assert.deepEqual(f.counts.checked, []);
});

test("locally verified banned users still receive 403", async t => {
  const f = fixture(t, { banned: true });
  await assert.rejects(f.verify(await f.sign()), { status: 403, reason: "account_banned" });
  assert.equal(f.counts.getUser, 0); assert.deepEqual(f.counts.checked, [id]);
});

test("remote fallback checks bans in parallel and rechecks a changed identity", async t => {
  const f = fixture(t, { flag: "0", verifiedId: otherId });
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(f.client.auth, "getUser", async () => { await waiting; return { data: { user: f.user }, error: null }; });
  const pending = f.verify(await f.sign());
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.counts.checked, [id]); release(); await pending;
  assert.deepEqual(f.counts.checked, [id, otherId]);
});

test("legacy strict callers remain remote while explicit async callers use local verification", async t => {
  const f = fixture(t); const request = f.request(await f.sign());
  await workerUser(request)(null, f.client);
  assert.equal(f.counts.getUser, 1); assert.equal(f.counts.fetch, 0);
  await workerUser(request, f.env)(null, f.client);
  assert.equal(f.counts.getUser, 1); assert.equal(f.counts.fetch, 1);
});

test("timing records local verification and account checks without token or identity logs", async t => {
  const f = fixture(t); const token = await f.sign();
  await withStudyTiming({}, "cloudflare", true, () => f.verify(token));
  const stages = f.logs.map(line => JSON.parse(line).stage);
  assert.ok(stages.includes("verify_token")); assert.ok(stages.includes("account_active"));
  assert.ok(!stages.includes("auth_get_user"));
  assert.ok(!f.logs.join("").includes(token)); assert.ok(!f.logs.join("").includes(id));
});

test("strict routes never opt into the local verifier", async () => {
  for (const file of ["handlers/account-status.ts", "handlers/billing-admin.ts", "handlers/community.ts", "mcp/oauth.ts"]) {
    const source = await readFile(new URL(`../cloudflare/api/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /requireVerifiedUser|localJwtVerifierFor|workerUser\(request,\s*env\)/, file);
  }
  const legacy = await readFile(new URL("../cloudflare/api/jobs/legacy-runtime.ts", import.meta.url), "utf8");
  const admin = legacy.slice(legacy.indexOf("export function workerAdmin"), legacy.indexOf("function messageForWorkerUrl"));
  assert.match(admin, /requireAuthenticatedUser/); assert.doesNotMatch(admin, /requireVerifiedUser/);
});
