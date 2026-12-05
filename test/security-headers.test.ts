import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import worker from "../cloudflare/worker.ts";
import { withStaticSecurityHeaders } from "../cloudflare/api/securityHeaders.ts";
import { PWA_RECOVERY_SCRIPT_HASH } from "../cloudflare/api/pwaRecoveryHash.generated.ts";
import { pwaRecoveryPlugin } from "../scripts/pwaRecoveryPlugin.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";

function staticEnv(response: Response) {
  const calls: Request[] = [];
  const env: CloudflareEnv = { ASSETS: { fetch(request: Request) {
    calls.push(request);
    return Promise.resolve(response);
  } } };
  return { env, calls };
}

function assertDocumentHeaders(response: Response) {
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(response.headers.get("content-security-policy-report-only"), null);
  const policy = response.headers.get("content-security-policy");
  assert.ok(policy);
  const directives = Object.fromEntries(policy.split(";").map(part => {
    const [name, ...sources] = part.trim().split(/\s+/);
    return [name, sources];
  }));
  assert.deepEqual(directives, {
    "default-src": ["'self'"],
    "script-src": ["'self'", `'sha256-${PWA_RECOVERY_SCRIPT_HASH}'`, "https://challenges.cloudflare.com", "https://static.cloudflareinsights.com"],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", "https:"],
    "font-src": ["'self'", "data:"],
    "connect-src": ["'self'", "wss://studywam.com", "https://*.supabase.co", "wss://*.supabase.co", "https://challenges.cloudflare.com", "https://cloudflareinsights.com"],
    "frame-src": ["https://challenges.cloudflare.com"],
    "worker-src": ["'self'", "blob:"],
    "media-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  });
  assert.ok(!policy.includes("'unsafe-eval'"));
  assert.ok(!directives["script-src"].includes("'unsafe-inline'"));
}

test("CSP hash matches the actual inline recovery script and committed generated hash", async () => {
  const plugin = pwaRecoveryPlugin();
  const hook = plugin.transformIndexHtml as { handler: (html: string) => Promise<string> };
  const html = await hook.handler("<html><head></head></html>");
  const script = html.match(/<script data-pwa-recovery>([\s\S]+?)<\/script>/)?.[1];
  assert.ok(script);
  const actualHash = createHash("sha256").update(script, "utf8").digest("base64");
  assert.equal(actualHash, PWA_RECOVERY_SCRIPT_HASH);
  const response = withStaticSecurityHeaders(new Response(html, { headers: { "Content-Type": "text/html" } }));
  const policy = response.headers.get("content-security-policy")!;
  assert.ok(policy.split("; ").find(part => part.startsWith("script-src "))?.split(" ").includes(`'sha256-${actualHash}'`));
});

test("static wrapper copies headers without consuming or replacing the body stream", async () => {
  const source = new Response("<html>app</html>", {
    status: 203,
    statusText: "Asset metadata",
    headers: {
      "Content-Type": "text/html; charset=UTF-8",
      "Cache-Control": "public, max-age=600",
      "ETag": '"app-v1"',
      "Vary": "Accept-Encoding",
    },
  });
  const wrapped = withStaticSecurityHeaders(source);
  assert.notEqual(wrapped, source);
  assert.equal(wrapped.body, source.body);
  assert.equal(source.bodyUsed, false);
  assert.equal(source.headers.get("x-content-type-options"), null);
  assert.equal(source.headers.get("content-security-policy"), null);
  assert.equal(wrapped.status, 203);
  assert.equal(wrapped.statusText, "Asset metadata");
  for (const name of ["content-type", "cache-control", "etag", "vary"]) {
    assert.equal(wrapped.headers.get(name), source.headers.get(name));
  }
  assertDocumentHeaders(wrapped);
  assert.equal(await wrapped.text(), "<html>app</html>");
});

for (const contentType of ["text/html; charset=utf-8", "TEXT/HTML ; charset=UTF-8", "application/xhtml+xml"]) {
  test(`Worker protects static HTML by exact media type: ${contentType}`, async () => {
    const { env, calls } = staticEnv(new Response("<html>app</html>", { headers: { "Content-Type": contentType } }));
    const request = new Request("https://studywam.com/reports");
    const response = await worker.fetch(request, env);
    assert.deepEqual(calls, [request]);
    assertDocumentHeaders(response);
    assert.equal(response.headers.get("content-type"), contentType);
    assert.equal(await response.text(), "<html>app</html>");
  });
}

for (const contentType of ["application/javascript", "text/css", "image/png", "application/json", "text/html-extra", "application/not-html"]) {
  test(`Worker adds only nosniff to non-HTML static assets: ${contentType}`, async () => {
    const bytes = new Uint8Array([0, 1, 128, 255]);
    const { env } = staticEnv(new Response(bytes, { headers: {
      "Content-Type": contentType, "Cache-Control": "public, max-age=31536000, immutable", "ETag": '"asset"',
    } }));
    const response = await worker.fetch(new Request("https://studywam.com/assets/file"), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), contentType);
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(response.headers.get("etag"), '"asset"');
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    for (const name of ["content-security-policy", "x-frame-options", "referrer-policy"]) {
      assert.equal(response.headers.get(name), null);
    }
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
  });
}

test("a static response without Content-Type is not treated as HTML", () => {
  const response = withStaticSecurityHeaders(new Response(null));
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-security-policy"), null);
});

for (const [method, status, statusText] of [["HEAD", 200, "OK"], ["GET", 304, "Not Modified"]] as const) {
  test(`Worker preserves the bodyless ${method} / ${status} static response`, async () => {
    const { env, calls } = staticEnv(new Response(null, { status, statusText, headers: {
      "Content-Type": "text/html", "ETag": '"app"', "Cache-Control": "public, max-age=60",
    } }));
    const request = new Request("https://studywam.com/", { method });
    const response = await worker.fetch(request, env);
    assert.deepEqual(calls, [request]);
    assert.equal(response.status, status);
    assert.equal(response.statusText, statusText);
    assert.equal(response.body, null);
    assert.equal(await response.text(), "");
    assert.equal(response.headers.get("etag"), '"app"');
    assert.equal(response.headers.get("cache-control"), "public, max-age=60");
    assertDocumentHeaders(response);
  });
}

test("Worker leaves API JSON and vmq text responses outside the static wrapper", async () => {
  const { env, calls } = staticEnv(new Response("must not be served"));
  const api = await worker.fetch(new Request("https://studywam.com/api/__does_not_exist__"), env);
  assert.equal(api.status, 404);
  assert.match(api.headers.get("content-type") || "", /^application\/json/);
  assert.equal(api.headers.get("cache-control"), "no-store");
  assert.deepEqual(await api.json(), { ok: false, error: "api_not_found" });
  for (const path of ["/appHeart", "/appPush", "/index/index/appHeart", "/index/index/appPush"]) {
    const response = await worker.fetch(new Request(`https://studywam.com${path}`), { ...env, LISTEN_PAYMENT_KEY: "test-only" });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(await response.text(), "error: bad t");
    for (const name of ["content-security-policy", "x-content-type-options", "x-frame-options", "referrer-policy"]) {
      assert.equal(response.headers.get(name), null);
    }
  }
  assert.equal(api.headers.get("content-security-policy"), null);
  assert.equal(api.headers.get("x-content-type-options"), null);
  assert.deepEqual(calls, []);
});

test("Worker preserves the OAuth consent page's existing DENY and no-referrer policy", async () => {
  const { env, calls } = staticEnv(new Response("<html>consent</html>", { headers: { "Content-Type": "text/html" } }));
  const params = new URLSearchParams({
    client_id: "test-client", redirect_uri: "https://chatgpt.com/callback", response_type: "code",
    code_challenge: "A".repeat(43), code_challenge_method: "S256", state: "test-state",
  });
  const response = await worker.fetch(new Request(`https://studywam.com/oauth/authorize?${params}`), {
    ...env, STUDY_MCP_ENABLED: "1", STUDY_MCP_ORIGIN: "https://studywam.com",
    STUDY_MCP_CLIENT_ID: "test-client", STUDY_MCP_REDIRECT_URIS: '["https://chatgpt.com/callback"]',
  });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://studywam.com/");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'none'");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), null);
  assert.equal(await response.text(), "<html>consent</html>");
});
