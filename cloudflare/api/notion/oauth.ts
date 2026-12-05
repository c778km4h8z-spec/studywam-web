import { NOTION_CALL_TIMEOUT_MS, NOTION_ERROR_CODES, NOTION_REFRESH_CAP_MS, NOTION_RESOURCE_METADATA_URL, safeReturnTo } from "../../../shared/notion.ts";
import { pkceChallenge, randomToken } from "./crypto.ts";
import { NotionError } from "./errors.ts";
import type { NotionStore, NotionTokenSet, NotionTokens, NotionRefreshLease } from "./store.ts";

/**
 * Notion 官方 MCP 的 OAuth（docs/NOTION_MCP_PLAN.md N1，https://developers.notion.com/guides/mcp/build-mcp-client）：
 * 发现元数据 → 动态注册一次（存 D1 复用）→ 授权码 + PKCE S256 + 一次性 state → 换码 → 刷新（令牌每次轮换，串行）。
 * 所有网络调用走可注入的 fetch；令牌只经 store 加密落库，不写日志、不返回前端。
 */

export interface NotionAuthServerMetadata {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string | null;
  revocationEndpoint: string | null;
}

export interface NotionOAuthDeps {
  store: NotionStore;
  fetch?: typeof fetch;
  now?: () => number;
  /** 等别人刷新时的间隔；测试里换成立即返回的版本。 */
  sleep?: (ms: number) => Promise<void>;
  resourceMetadataUrl?: string;
}

/** 提前这么久就视为过期，避免拿着马上失效的 token 发请求。 */
const EXPIRY_SKEW_MS = 60_000;
/** 拿不到刷新租约时最多等 3 秒（30 次 × 100 毫秒）再重读。 */
const WAIT_POLL_MS = 100;
const WAIT_POLLS = 30;
const DEFAULT_EXPIRES_IN_SECONDS = 3600;
const CLIENT_NAME = "StudyWAM";

const metadataCache = new Map<string, { at: number; value: NotionAuthServerMetadata }>();
const METADATA_TTL_MS = 60 * 60_000;
export function clearNotionMetadataCache(): void { metadataCache.clear(); }

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

function httpsUrl(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  try { return new URL(raw).protocol === "https:" ? raw : null; } catch { return null; }
}

export function createNotionOAuth(deps: NotionOAuthDeps) {
  const { store } = deps;
  const doFetch: typeof fetch = deps.fetch ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const resourceUrl = deps.resourceMetadataUrl ?? NOTION_RESOURCE_METADATA_URL;

  async function send(url: string, init: RequestInit): Promise<Response> {
    return doFetch(url, { ...init, signal: AbortSignal.timeout(NOTION_CALL_TIMEOUT_MS) });
  }
  async function getJson(url: string): Promise<Record<string, unknown>> {
    const response = await send(url, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new NotionError(NOTION_ERROR_CODES.discoveryFailed, `discovery ${response.status}`);
    const body: unknown = await response.json();
    if (!isRecord(body)) throw new NotionError(NOTION_ERROR_CODES.discoveryFailed, "discovery body is not an object");
    return body;
  }
  const form = (values: Record<string, string>) => ({
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(values).toString(),
  });

  /** 受保护资源元数据 → authorization_servers[0] → 授权服务器元数据，缓存一小时。 */
  async function discover(): Promise<NotionAuthServerMetadata> {
    const cached = metadataCache.get(resourceUrl);
    if (cached && now() - cached.at < METADATA_TTL_MS) return cached.value;
    try {
      const resource = await getJson(resourceUrl);
      const servers = Array.isArray(resource.authorization_servers) ? resource.authorization_servers : [];
      const issuer = httpsUrl(servers[0]);
      if (!issuer) throw new NotionError(NOTION_ERROR_CODES.discoveryFailed, "no authorization server");
      const meta = await getJson(`${issuer.replace(/\/+$/, "")}/.well-known/oauth-authorization-server`);
      const methods = Array.isArray(meta.code_challenge_methods_supported) ? meta.code_challenge_methods_supported : null;
      const authorizationEndpoint = httpsUrl(meta.authorization_endpoint), tokenEndpoint = httpsUrl(meta.token_endpoint);
      if (!authorizationEndpoint || !tokenEndpoint || (methods && !methods.includes("S256"))) {
        throw new NotionError(NOTION_ERROR_CODES.discoveryFailed, "incomplete authorization server metadata");
      }
      const value = { authorizationEndpoint, tokenEndpoint, registrationEndpoint: httpsUrl(meta.registration_endpoint), revocationEndpoint: httpsUrl(meta.revocation_endpoint) };
      metadataCache.set(resourceUrl, { at: now(), value });
      return value;
    } catch (error) {
      if (error instanceof NotionError) throw error;
      throw new NotionError(NOTION_ERROR_CODES.discoveryFailed, "discovery request failed", { cause: error });
    }
  }

  /** 动态客户端注册（RFC 7591），只做一次；之后一直复用 D1 里那一行（重复注册会让旧授权失效）。 */
  async function ensureClient(origin: string) {
    const existing = await store.getOAuthClient();
    if (existing) return existing;
    const meta = await discover();
    if (!meta.registrationEndpoint) throw new NotionError(NOTION_ERROR_CODES.registrationFailed, "no registration endpoint");
    const redirectUri = `${origin}/api/notion/callback`;
    let body: unknown;
    try {
      const response = await send(meta.registrationEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          client_name: CLIENT_NAME,
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      });
      if (!response.ok) throw new NotionError(NOTION_ERROR_CODES.registrationFailed, `registration ${response.status}`);
      body = await response.json();
    } catch (error) {
      if (error instanceof NotionError) throw error;
      throw new NotionError(NOTION_ERROR_CODES.registrationFailed, "registration request failed", { cause: error });
    }
    const clientId = isRecord(body) ? text(body.client_id) : null;
    if (!clientId) throw new NotionError(NOTION_ERROR_CODES.registrationFailed, "registration returned no client_id");
    return store.saveOAuthClient({ clientId, clientSecret: isRecord(body) ? text(body.client_secret) : null, redirectUri });
  }

  /** 生成授权地址并登记一次性 state。origin 只在第一次注册时决定回调地址，之后用 D1 里登记的那个。 */
  async function beginAuthorization(userId: string, input: { origin: string; returnTo?: unknown }): Promise<string> {
    const client = await ensureClient(input.origin);
    const meta = await discover();
    const codeVerifier = randomToken(48);
    const state = await store.createState(userId, { codeVerifier, returnTo: safeReturnTo(input.returnTo) });
    const url = new URL(meta.authorizationEndpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", client.clientId);
    url.searchParams.set("redirect_uri", client.redirectUri);
    url.searchParams.set("code_challenge", await pkceChallenge(codeVerifier));
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", state);
    url.searchParams.set("prompt", "consent");
    return url.toString();
  }

  function parseTokens(body: unknown, previous: { refreshToken: string; refreshCapAt: number | null } | null): NotionTokenSet {
    const accessToken = isRecord(body) ? text(body.access_token) : null;
    const refreshToken = (isRecord(body) ? text(body.refresh_token) : null) ?? previous?.refreshToken ?? null;
    if (!accessToken || !refreshToken) throw new NotionError(NOTION_ERROR_CODES.tokenExchangeFailed, "token response is missing tokens");
    const expiresIn = isRecord(body) && typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : DEFAULT_EXPIRES_IN_SECONDS;
    return { accessToken, refreshToken, accessExpiresAt: now() + expiresIn * 1000, refreshCapAt: previous?.refreshCapAt ?? now() + NOTION_REFRESH_CAP_MS };
  }

  /**
   * 回调：消费 state、换码、存连接。失败时带回 returnTo，方便 handler 跳回原页面显示错误。
   * state 不存在、已用过、过期（含跨用户）统一返回 invalid_state，不泄露原因。
   */
  async function completeAuthorization(input: { state: string; code: string; expectedUserId?: string }): Promise<
    { ok: true; userId: string; returnTo: string } | { ok: false; code: string; returnTo: string | null }
  > {
    const record = await store.consumeState(input.state, input.expectedUserId);
    if (!record) return { ok: false, code: NOTION_ERROR_CODES.invalidState, returnTo: null };
    const fail = (code: string) => ({ ok: false as const, code, returnTo: record.returnTo });
    try {
      const client = await store.getOAuthClient();
      if (!client) return fail(NOTION_ERROR_CODES.notConfigured);
      const meta = await discover();
      const response = await send(meta.tokenEndpoint, form({
        grant_type: "authorization_code", code: input.code, redirect_uri: client.redirectUri, client_id: client.clientId,
        code_verifier: record.codeVerifier, ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
      }));
      if (!response.ok) return fail(NOTION_ERROR_CODES.tokenExchangeFailed);
      const body: unknown = await response.json();
      const tokens = parseTokens(body, null);
      const owner = isRecord(body) && isRecord(body.owner) && isRecord(body.owner.user) ? text(body.owner.user.id) : null;
      await store.saveConnection(record.userId, {
        workspaceId: isRecord(body) ? text(body.workspace_id) : null,
        workspaceName: isRecord(body) ? text(body.workspace_name) : null,
        notionUserId: owner,
        ...tokens,
      });
      return { ok: true, userId: record.userId, returnTo: record.returnTo };
    } catch (error) {
      return fail(error instanceof NotionError ? error.code : NOTION_ERROR_CODES.tokenExchangeFailed);
    }
  }

  const fresh = (tokens: NotionTokens, rejected?: string) =>
    Boolean(tokens.accessToken) && tokens.accessToken !== rejected && (tokens.accessExpiresAt ?? 0) - now() > EXPIRY_SKEW_MS;

  function assertUsable(tokens: NotionTokens | null): NotionTokens {
    if (!tokens) throw new NotionError(NOTION_ERROR_CODES.notConnected);
    if (tokens.needsReconnect || !tokens.refreshToken) throw new NotionError(NOTION_ERROR_CODES.needsReconnect);
    return tokens;
  }

  /** 持有租约时调用：发一次刷新请求，轮换后原子写入新 access + refresh。 */
  async function refreshOnce(userId: string, current: NotionTokens, lease: NotionRefreshLease, dispatched: () => void): Promise<string> {
    if (current.refreshCapAt && now() >= current.refreshCapAt) {
      await store.markNeedsReconnect(userId, lease);
      throw new NotionError(NOTION_ERROR_CODES.needsReconnect, "refresh token reached its 180 day cap");
    }
    const client = await store.getOAuthClient();
    if (!client) throw new NotionError(NOTION_ERROR_CODES.notConfigured, "no registered client");
    const meta = await discover();
    // Discovery can itself span several calls. Do not dispatch after this lease expired or a reconnect replaced it.
    const before = assertUsable(await store.getTokens(userId));
    if (before.revision !== lease.revision || before.refreshCiphertext !== lease.refreshCiphertext) {
      if (fresh(before)) return before.accessToken!;
      throw new NotionError(NOTION_ERROR_CODES.refreshFailed, "connection changed before refresh");
    }
    if (now() >= lease.until) {
      await store.markNeedsReconnect(userId, lease);
      throw new NotionError(NOTION_ERROR_CODES.needsReconnect, "refresh lease expired before dispatch");
    }
    let response: Response;
    try {
      dispatched();
      response = await send(meta.tokenEndpoint, form({
        grant_type: "refresh_token", refresh_token: current.refreshToken!, client_id: client.clientId,
        ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
      }));
    } catch (error) {
      // A timeout/lost response may have consumed the rotating token. Retrying it could revoke the grant.
      await store.markNeedsReconnect(userId, lease);
      throw new NotionError(NOTION_ERROR_CODES.needsReconnect, "refresh outcome unknown", { cause: error });
    }
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      if (isRecord(body) && body.error === "invalid_grant") {
        // 终态：旧 refresh token 已作废或授权被吊销。清空令牌、等学生重新连接，绝不重试。
        await store.markNeedsReconnect(userId, lease);
        throw new NotionError(NOTION_ERROR_CODES.needsReconnect, "invalid_grant");
      }
      if (response.status >= 500) {
        await store.markNeedsReconnect(userId, lease);
        throw new NotionError(NOTION_ERROR_CODES.needsReconnect, "refresh server outcome unknown");
      }
      // A definite client/rate-limit rejection did not rotate anything, so this token can be tried later.
      await store.releaseRefreshLease(userId, lease);
      throw new NotionError(NOTION_ERROR_CODES.refreshFailed, `refresh ${response.status}`);
    }
    let tokens: NotionTokenSet;
    try { tokens = parseTokens(await response.json(), { refreshToken: current.refreshToken!, refreshCapAt: current.refreshCapAt }); }
    catch (error) {
      await store.markNeedsReconnect(userId, lease);
      throw new NotionError(NOTION_ERROR_CODES.needsReconnect, "rotated token response unreadable", { cause: error });
    }
    if (!(await store.commitRefreshedTokens(userId, lease, tokens))) {
      if (now() >= lease.until) await store.markNeedsReconnect(userId, lease);
      // 刷新期间连接被重连或断开：新令牌不属于现在这一行，丢弃，改用库里现有的。
      const latest = assertUsable(await store.getTokens(userId));
      if (fresh(latest)) return latest.accessToken!;
      throw new NotionError(NOTION_ERROR_CODES.refreshFailed, "connection changed during refresh");
    }
    return tokens.accessToken;
  }

  /**
   * 取一个可用的 access token。过期（或调用方报告这个 token 被 401 拒绝：rejected）时刷新；
   * 同一用户的刷新由租约串行：拿到租约的先重读一次（别人可能刚刷完），拿不到的等最多 3 秒再读。
   */
  async function getAccessToken(userId: string, options: { rejected?: string } = {}): Promise<string> {
    let tokens = assertUsable(await store.getTokens(userId));
    if (fresh(tokens, options.rejected)) return tokens.accessToken!;
    for (let attempt = 0; attempt <= WAIT_POLLS; attempt += 1) {
      const lease = await store.acquireRefreshLease(userId);
      if (lease !== null) {
        let providerStarted = false;
        try {
          const current = assertUsable(await store.getTokens(userId));
          if (fresh(current, options.rejected)) return current.accessToken!;
          if (current.revision !== lease.revision || current.refreshCiphertext !== lease.refreshCiphertext) {
            throw new NotionError(NOTION_ERROR_CODES.refreshFailed, "connection changed after lease acquisition");
          }
          return await refreshOnce(userId, current, lease, () => { providerStarted = true; });
        } finally {
          // Once dispatched, a failed database commit must not unlock an old rotating token for replay.
          // Successful commits/reconnect markers clear their own lease; uncertain outcomes expire closed.
          if (!providerStarted) await store.releaseRefreshLease(userId, lease);
        }
      }
      if (attempt === WAIT_POLLS) break;
      await sleep(WAIT_POLL_MS);
      tokens = assertUsable(await store.getTokens(userId));
      if (fresh(tokens, options.rejected)) return tokens.accessToken!;
    }
    throw new NotionError(NOTION_ERROR_CODES.refreshBusy, "another refresh kept the lease");
  }

  /** 尽力撤销 refresh token；任何失败都吞掉，不阻塞断开和删号。 */
  async function revoke(userId: string, expected?: NotionTokens | null): Promise<void> {
    try {
      const tokens = expected === undefined ? await store.getTokens(userId) : expected;
      const client = await store.getOAuthClient();
      if (!tokens?.refreshToken || !client) return;
      const meta = await discover();
      if (!meta.revocationEndpoint) return;
      await send(meta.revocationEndpoint, form({
        token: tokens.refreshToken, token_type_hint: "refresh_token", client_id: client.clientId,
        ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
      }));
    } catch { /* best effort */ }
  }

  return { discover, ensureClient, beginAuthorization, completeAuthorization, getAccessToken, revoke };
}

export type NotionOAuth = ReturnType<typeof createNotionOAuth>;
