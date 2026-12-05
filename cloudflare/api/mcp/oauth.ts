import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import { createWorkerSupabaseClient, requireAuthenticatedUser, assertAccountActive } from "../supabase.ts";
import { checked, reject } from "../feature-http.ts";
import { boundedBytes } from "../handlers/conversations.ts";
import { contentHash } from "../../../shared/conversationCloud.ts";
import { chatgptOAuthCopy } from "../../../shared/copy/chatgpt.ts";
import { assertMcpAccess, type McpAccessCheck } from "./access.ts";
import { MCP_SCOPES, requestedMcpScopes } from "../../../shared/chatgptSubmission.ts";

import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";
export const SCOPES = MCP_SCOPES;
/** A pre-registered public OAuth client (ChatGPT, Claude). Redirects must match exactly. */
export type McpClient = { id: string; callbacks: string[] };
function httpsCallbacks(raw: string | undefined): string[] | null {
  let callbacks: unknown;
  try { callbacks = JSON.parse(raw || "[]"); } catch { return null; }
  if (!Array.isArray(callbacks) || !callbacks.length || callbacks.some(value => {
    if (typeof value !== "string") return true;
    try { const u = new URL(value); return u.protocol !== "https:" || Boolean(u.hash || u.username || u.password); }
    catch { return true; }
  })) return null;
  return callbacks as string[];
}
export function config(env: CloudflareEnv) {
  if (env.STUDY_MCP_ENABLED !== "1") reject(503, "mcp_disabled", accountServerCopy.integrationDisabled);
  const origin = env.STUDY_MCP_ORIGIN || "";
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin) reject(503, "mcp_configuration", accountServerCopy.integrationUnconfigured);
  const clientId = env.STUDY_MCP_CLIENT_ID || "";
  const callbacks = httpsCallbacks(env.STUDY_MCP_REDIRECT_URIS);
  const unconfigured = () => reject(503, "mcp_configuration", accountServerCopy.oauthClientMissing);
  if (!clientId || !callbacks) unconfigured();
  const clients: McpClient[] = [{ id: clientId, callbacks: callbacks! }];
  // Claude (F12 batch 1) is optional: a second pre-registered public client that the
  // user enters under the custom connector's advanced settings. Both values or neither.
  const claudeId = env.STUDY_MCP_CLAUDE_CLIENT_ID || "";
  if (claudeId || env.STUDY_MCP_CLAUDE_REDIRECT_URIS) {
    const claudeCallbacks = httpsCallbacks(env.STUDY_MCP_CLAUDE_REDIRECT_URIS);
    if (!claudeId || !claudeCallbacks || claudeId === clientId) unconfigured();
    clients.push({ id: claudeId, callbacks: claudeCallbacks! });
  }
  return { origin, resource: `${origin}/mcp`, clients };
}
export function findClient(clients: McpClient[], id: string | null): McpClient | undefined {
  return id ? clients.find(client => client.id === id) : undefined;
}
export function oauthJson(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Pragma": "no-cache", ...headers } });
}
export function oauthError(error: unknown, env: CloudflareEnv): Response {
  const e = error as { statusCode?: number; status?: number; reason?: string };
  const status = e.statusCode || e.status || 503;
  const headers: Record<string,string> = {};
  if (status === 401 || e.reason === "insufficient_scope") headers["WWW-Authenticate"] = `Bearer resource_metadata="${env.STUDY_MCP_ORIGIN}/.well-known/oauth-protected-resource", error="${status === 401 ? "invalid_token" : "insufficient_scope"}", error_description="StudyWAM authorization is required"`;
  return oauthJson({ error: e.reason || "mcp_unavailable" }, status, headers);
}
export async function pkce(verifier: string) {
  const hex = await contentHash(verifier);
  return btoa(String.fromCharCode(...hex.match(/../g)!.map(v => parseInt(v, 16)))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
}
export function opaqueToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2,"0")).join("");
}
function configuredValues(value: string | undefined) {
  return new Set(String(value || "").split(",").map(item => item.trim().toLowerCase()).filter(Boolean));
}
export function isPersistentMcpUser(user: Pick<User, "id" | "email">, env: CloudflareEnv) {
  const ids = configuredValues(env.STUDY_MCP_PERSISTENT_USER_IDS);
  const emails = configuredValues(env.STUDY_MCP_PERSISTENT_USER_EMAILS);
  return ids.has(String(user.id || "").trim().toLowerCase())
    || (Boolean(user.email) && emails.has(String(user.email).trim().toLowerCase()));
}
export async function rateLimit(client: SupabaseClient, userId: string, bucket: "authorize" | "tools") {
  const allowed = checked(await client.rpc("limit_study_mcp", { p_user_id: userId, p_bucket: bucket, p_limit: bucket === "authorize" ? 10 : 60 }));
  if (allowed !== true) reject(429, "rate_limited", accountServerCopy.rateLimited);
}
export function authorizationParams(params: URLSearchParams, env: CloudflareEnv) {
  const c = config(env);
  for (const key of new Set(params.keys())) if (params.getAll(key).length !== 1) reject(400,"invalid_request",accountServerCopy.duplicateAuthParams);
  const redirect = params.get("redirect_uri"), challenge = params.get("code_challenge") || "", state = params.get("state") || "";
  // Clients that omit scope get the scopes advertised in protected-resource metadata.
  const scopes = requestedMcpScopes(params);
  const client = findClient(c.clients, params.get("client_id"));
  if (!client || !redirect || !client.callbacks.includes(redirect)) reject(400,"invalid_client",accountServerCopy.unsupportedClient);
  // There is exactly one protected resource; an omitted RFC 8707 resource means this one.
  if (params.get("response_type") !== "code" || !resourceMatches(params, c.resource) || params.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || !state || state.length > 2048) reject(400,"invalid_request",accountServerCopy.authParamsInvalid);
  if (!scopes.length || scopes.some(scope => !SCOPES.includes(scope as typeof SCOPES[number]))) reject(400,"invalid_scope",accountServerCopy.scopeInvalid);
  return { ...c, client: client!, redirect, challenge, state, scope: [...new Set(scopes)].sort().join(" ") };
}
function resourceMatches(params: URLSearchParams, resource: string) {
  return !params.has("resource") || params.get("resource") === resource;
}
export async function authenticateMcp(request: Request, env: CloudflareEnv, client: SupabaseClient, access: McpAccessCheck = assertMcpAccess) {
  const c = config(env);
  const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("authorization") || "")?.[1];
  if (!token) reject(401,"invalid_token",accountServerCopy.linkAccount);
  const row = checked(await client.from("study_mcp_tokens").select("*").eq("token_hash", await contentHash(token)).maybeSingle());
  if (!row || row.issuer !== c.origin || row.audience !== c.resource || !findClient(c.clients, row.client_id) || !Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= Date.now() || typeof row.scope !== "string" || row.scope.split(" ").some((s: string) => !SCOPES.includes(s as typeof SCOPES[number]))) reject(401,"invalid_token",accountServerCopy.authExpired);
  // Ban and plan (Max only, F12) are re-checked on every call: a downgrade or ban stops tools.
  await Promise.all([assertAccountActive(client, row.user_id), access(client, row.user_id)]);
  return { user: { id: row.user_id } as User, scopes: row.scope.split(" ") as string[], clientId: row.client_id as string };
}
export async function handleOAuth(request: Request, env: CloudflareEnv, getClient = createWorkerSupabaseClient, access: McpAccessCheck = assertMcpAccess): Promise<Response> {
  try {
    const c = config(env), url = new URL(request.url);
    if (url.origin !== c.origin) reject(400,"invalid_resource",accountServerCopy.resourceMismatch);
    if (url.pathname.startsWith("/.well-known/")) {
      if (request.method !== "GET") return oauthJson({ error: "method_not_allowed" },405);
      if (url.pathname === "/.well-known/oauth-protected-resource") return oauthJson({ resource: c.resource, authorization_servers: [c.origin], scopes_supported: SCOPES });
      if (url.pathname === "/.well-known/oauth-authorization-server") return oauthJson({ issuer: c.origin, authorization_endpoint: `${c.origin}/oauth/authorize`, token_endpoint: `${c.origin}/oauth/token`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"], scopes_supported: SCOPES, authorization_response_iss_parameter_supported: true });
      return oauthJson({error:"not_found"},404);
    }
    if (url.pathname === "/oauth/authorize" && request.method === "GET") {
      authorizationParams(url.searchParams,env);
      const page = await env.ASSETS.fetch(new Request(`${c.origin}/`));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store"); headers.set("Referrer-Policy", "no-referrer");
      headers.set("X-Frame-Options", "DENY"); headers.set("Content-Security-Policy", "frame-ancestors 'none'");
      return new Response(page.body, {status: page.status, headers});
    }
    if (request.method !== "POST") return oauthJson({error:"method_not_allowed"},405);
    const client = getClient(env);
    const raw = new TextDecoder().decode(await boundedBytes(request, 16 * 1024));
    if (url.pathname === "/oauth/authorize" || url.pathname === "/oauth/revoke-all") {
      if (request.headers.get("origin") !== c.origin) reject(403,"invalid_origin",accountServerCopy.useAuthorizePage);
      const user = await requireAuthenticatedUser(request,client);
      await rateLimit(client,user.id,"authorize");
      if (url.pathname === "/oauth/revoke-all") {
        checked(await client.rpc("revoke_study_mcp", {p_user_id:user.id}));
        return oauthJson({ok:true});
      }
      const body = JSON.parse(raw), p = authorizationParams(new URLSearchParams(body.query),env);
      const destination = new URL(p.redirect); destination.searchParams.set("state",p.state); destination.searchParams.set("iss",c.origin);
      if (body.approve !== true) { destination.searchParams.set("error","access_denied"); return oauthJson({redirect:destination.href}); }
      await access(client, user.id);
      const code = opaqueToken();
      checked(await client.from("study_mcp_codes").insert({code_hash:await contentHash(code),user_id:user.id,client_id:p.client.id,redirect_uri:p.redirect,issuer:c.origin,audience:c.resource,scope:p.scope,challenge:p.challenge,persistent:isPersistentMcpUser(user,env),expires_at:new Date(Date.now()+300000).toISOString()}));
      destination.searchParams.set("code",code);
      return oauthJson({redirect:destination.href});
    }
    if (url.pathname === "/oauth/token") {
      if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) reject(400,"invalid_request",accountServerCopy.formRequired);
      const p = new URLSearchParams(raw);
      for (const key of new Set(p.keys())) if (p.getAll(key).length !== 1) reject(400,"invalid_request",accountServerCopy.duplicateParams);
      const grantType = p.get("grant_type");
      const tokenClient = findClient(c.clients, p.get("client_id"));
      if (!tokenClient || !resourceMatches(p, c.resource)) reject(400,"invalid_grant",accountServerCopy.authInfoInvalid);
      if (grantType === "authorization_code") {
        const verifier=p.get("code_verifier") || "", code=p.get("code") || "";
        if (!tokenClient!.callbacks.includes(p.get("redirect_uri") || "") || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !/^[a-f0-9]{64}$/.test(code)) reject(400,"invalid_grant",accountServerCopy.authInfoInvalid);
        const token=opaqueToken(), refreshToken=opaqueToken();
        const result=checked(await client.rpc("exchange_study_mcp_code_v2",{p_code_hash:await contentHash(code),p_client_id:tokenClient!.id,p_redirect_uri:p.get("redirect_uri"),p_issuer:c.origin,p_audience:c.resource,p_challenge:await pkce(verifier),p_token_hash:await contentHash(token),p_refresh_token_hash:await contentHash(refreshToken)}));
        if (result?.ok !== true) reject(400,"invalid_grant",accountServerCopy.codeInvalid);
        return oauthJson({access_token:token,token_type:"Bearer",expires_in:3600,refresh_token:refreshToken,scope:result.scope,...(result.persistent===true?{}:{refresh_token_expires_in:30*24*60*60})});
      }
      if (grantType === "refresh_token") {
        const refreshToken=p.get("refresh_token") || "", requestedScope=p.get("scope") || "";
        if (!/^[a-f0-9]{64}$/.test(refreshToken) || (requestedScope && requestedScope.split(" ").some(scope => !SCOPES.includes(scope as typeof SCOPES[number])))) reject(400,"invalid_grant",chatgptOAuthCopy.invalidRefreshRequest);
        const token=opaqueToken();
        const result=checked(await client.rpc("refresh_study_mcp_token",{p_refresh_token_hash:await contentHash(refreshToken),p_client_id:tokenClient!.id,p_issuer:c.origin,p_audience:c.resource,p_scope:requestedScope,p_token_hash:await contentHash(token)}));
        if (result?.ok !== true) reject(400,"invalid_grant",chatgptOAuthCopy.refreshExpired);
        return oauthJson({access_token:token,token_type:"Bearer",expires_in:3600,refresh_token:refreshToken,scope:result.scope,...(result.persistent===true?{}:{refresh_token_expires_in:30*24*60*60})});
      }
      reject(400,"unsupported_grant_type",chatgptOAuthCopy.unsupportedGrantType);
    }
    return oauthJson({error:"not_found"},404);
  } catch(error) { return oauthError(error,env); }
}
