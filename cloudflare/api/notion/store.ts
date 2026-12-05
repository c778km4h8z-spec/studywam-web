import type { CloudflareEnv, D1DatabaseLike } from "../types.ts";
import { NOTION_ERROR_CODES, NOTION_STATE_TTL_MS } from "../../../shared/notion.ts";
import { decryptSecret, encryptSecret, randomToken } from "./crypto.ts";
import { NotionError } from "./errors.ts";
import { NOTION_OPERATION_TABLES } from "./operationStore.ts";

/**
 * Notion 连接在 D1 里的存储（d1/0017_notion_connections.sql，docs/NOTION_MCP_PLAN.md N1）。
 * D1 没有行级权限，所以每条按用户的语句都以 ?1 绑定 user_id（test/notion-store.test.ts 逐条检查）。
 * 令牌和 PKCE verifier 只以 AES-GCM 密文落库；AAD 绑定用户与用途。
 * 刷新令牌每次轮换，所以同一用户的刷新用租约（refresh_lease_until）+ revision 比较交换串行化。
 */

export function notionEnabled(env: Pick<CloudflareEnv, "NOTION_MCP_ENABLED">): boolean {
  return env.NOTION_MCP_ENABLED === "true";
}

/** 刷新租约时长：过期后轮换结果不明，要求重连，禁止重放旧令牌。 */
export const NOTION_REFRESH_LEASE_MS = 20_000;
/** 每个用户同时未用完的授权 state 上限，防止刷接口塞满表。 */
const MAX_OPEN_STATES_PER_USER = 5;

export interface NotionConnectionRow {
  user_id: string;
  workspace_id: string | null;
  workspace_name: string | null;
  notion_user_id: string | null;
  access_enc: string | null;
  refresh_enc: string | null;
  access_expires_at: number | null;
  refresh_cap_at: number | null;
  refresh_lease_until: number | null;
  needs_reconnect: number;
  export_page_id: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
}

/** 给界面用的状态行：没有任何令牌字段。 */
export interface NotionConnectionSummary {
  workspaceName: string | null;
  needsReconnect: boolean;
  exportPageId: string | null;
}

/** Server-only snapshot identity. Random encryption IVs prevent delete/recreate ABA. */
export interface NotionConnectionIdentity {
  revision: number;
  refreshCiphertext: string | null;
}

export interface NotionRefreshLease extends NotionConnectionIdentity {
  until: number;
  refreshCiphertext: string;
}

export interface NotionTokens extends NotionConnectionIdentity {
  accessToken: string | null;
  refreshToken: string | null;
  accessExpiresAt: number | null;
  refreshCapAt: number | null;
  revision: number;
  needsReconnect: boolean;
}

export interface NotionTokenSet {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
  refreshCapAt: number;
}

export interface NotionOAuthClient {
  clientId: string;
  clientSecret: string | null;
  redirectUri: string;
}

export interface NotionOAuthStateRecord {
  userId: string;
  codeVerifier: string;
  returnTo: string;
}

/** 本模块准备的全部语句；测试逐条检查它们都按 user_id 过滤。 */
export const NOTION_SQL = {
  client: "SELECT client_id, client_secret_enc, redirect_uri FROM notion_oauth_client WHERE id = 'default'",
  insertClient: "INSERT OR IGNORE INTO notion_oauth_client (id, client_id, client_secret_enc, redirect_uri, registered_at) VALUES ('default', ?1, ?2, ?3, ?4)",
  pruneStates: "DELETE FROM notion_oauth_states WHERE user_id = ?1 AND (expires_at <= ?2 OR state NOT IN (SELECT state FROM notion_oauth_states WHERE user_id = ?1 ORDER BY expires_at DESC LIMIT ?3))",
  insertState: "INSERT INTO notion_oauth_states (state, user_id, code_verifier_enc, return_to, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)",
  // 一次性：删除即消费。state 是主键，跨用户时 user_id 对不上则不删除也不返回。
  consumeState: "DELETE FROM notion_oauth_states WHERE state = ?1 RETURNING user_id, code_verifier_enc, return_to, expires_at",
  connection: "SELECT * FROM notion_connections WHERE user_id = ?1",
  upsertConnection: `INSERT INTO notion_connections (user_id, workspace_id, workspace_name, notion_user_id, access_enc, refresh_enc, access_expires_at, refresh_cap_at, refresh_lease_until, needs_reconnect, revision, created_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, 0, 1, ?9, ?9)
    ON CONFLICT(user_id) DO UPDATE SET workspace_id = excluded.workspace_id, workspace_name = excluded.workspace_name, notion_user_id = excluded.notion_user_id,
      access_enc = excluded.access_enc, refresh_enc = excluded.refresh_enc, access_expires_at = excluded.access_expires_at, refresh_cap_at = excluded.refresh_cap_at,
      refresh_lease_until = NULL, needs_reconnect = 0, export_page_id = NULL, revision = notion_connections.revision + 1, updated_at = excluded.updated_at`,
  expireLease: `UPDATE notion_connections SET access_enc = NULL, refresh_enc = NULL, access_expires_at = NULL,
    refresh_lease_until = NULL, needs_reconnect = 1, revision = revision + 1, updated_at = ?3
    WHERE user_id = ?1 AND refresh_lease_until IS NOT NULL AND refresh_lease_until <= ?2`,
  acquireLease: `UPDATE notion_connections SET refresh_lease_until = ?2, revision = revision + 1
    WHERE user_id = ?1 AND refresh_enc IS NOT NULL AND needs_reconnect = 0 AND refresh_lease_until IS NULL
    RETURNING refresh_enc, revision`,
  // 只释放自己的租约：租约值相同才清空，避免清掉别人刚拿到的租约。
  releaseLease: "UPDATE notion_connections SET refresh_lease_until = NULL WHERE user_id = ?1 AND refresh_lease_until = ?2 AND revision = ?3 AND refresh_enc = ?4",
  // ?1 user ?2 access ?3 refresh ?4 access expiry ?5 cap ?6 now ?7 expected revision
  commitRefresh: `UPDATE notion_connections SET access_enc = ?2, refresh_enc = ?3, access_expires_at = ?4, refresh_cap_at = ?5, refresh_lease_until = NULL,
    revision = revision + 1, updated_at = ?6 WHERE user_id = ?1 AND revision = ?7 AND refresh_enc = ?8 AND refresh_lease_until = ?9 AND refresh_lease_until > ?10`,
  markNeedsReconnect: `UPDATE notion_connections SET access_enc = NULL, refresh_enc = NULL, access_expires_at = NULL, refresh_lease_until = NULL,
    needs_reconnect = 1, revision = revision + 1, updated_at = ?2 WHERE user_id = ?1 AND revision = ?3 AND refresh_enc IS ?4 AND (?5 IS NULL OR refresh_lease_until = ?5)`,
  setExportPage: "UPDATE notion_connections SET export_page_id = ?2, updated_at = ?3 WHERE user_id = ?1",
  deleteConnection: "DELETE FROM notion_connections WHERE user_id = ?1",
  deleteStates: "DELETE FROM notion_oauth_states WHERE user_id = ?1",
  // Exact rolling window, d1/0019. The insertion itself checks quota atomically.
  pruneExportWindow: "DELETE FROM notion_export_window WHERE user_id = ?1 AND at <= ?2",
  takeExportSlot: `INSERT INTO notion_export_window(user_id,request_id,at) SELECT ?1,?2,?3
    WHERE (SELECT count(*) FROM notion_export_window WHERE user_id = ?1 AND at > ?4)<3`,
  deleteExportThrottle: "DELETE FROM notion_export_throttle WHERE user_id = ?1",
} as const;

/** Legacy constants retained for callers; quota uses an exact 600-second window. */
export const NOTION_EXPORT_INTERVAL_MS = 200_000;
export const NOTION_EXPORT_BURST_TOLERANCE_MS = 2 * NOTION_EXPORT_INTERVAL_MS;

export interface NotionStoreOptions {
  /** NOTION_TOKEN_KEY（32 字节 base64）。 */
  tokenKey: string | undefined;
  now?: () => number;
}

const aad = (userId: string, purpose: string) => `notion:${userId}:${purpose}`;

export function createNotionStore(db: D1DatabaseLike, options: NotionStoreOptions) {
  const now = options.now ?? (() => Date.now());
  const seal = (plain: string, context: string) => encryptSecret(options.tokenKey, plain, context);
  const open = (sealed: string, context: string) => decryptSecret(options.tokenKey, sealed, context);
  const stamp = () => new Date(now()).toISOString();

  return {
    async getOAuthClient(): Promise<NotionOAuthClient | null> {
      const row = await db.prepare(NOTION_SQL.client).first<{ client_id: string; client_secret_enc: string | null; redirect_uri: string }>();
      if (!row) return null;
      return {
        clientId: row.client_id,
        clientSecret: row.client_secret_enc ? await open(row.client_secret_enc, "notion:client:secret") : null,
        redirectUri: row.redirect_uri,
      };
    },

    /** 动态注册只做一次：并发注册时先写入的赢，返回数据库里实际保存的那一行。 */
    async saveOAuthClient(client: NotionOAuthClient): Promise<NotionOAuthClient> {
      const secret = client.clientSecret ? await seal(client.clientSecret, "notion:client:secret") : null;
      await db.prepare(NOTION_SQL.insertClient).bind(client.clientId, secret, client.redirectUri, stamp()).run();
      const stored = await this.getOAuthClient();
      if (!stored) throw new NotionError(NOTION_ERROR_CODES.registrationFailed, "client was not stored");
      return stored;
    },

    async createState(userId: string, input: { codeVerifier: string; returnTo: string }): Promise<string> {
      const state = randomToken(32);
      const expiresAt = now() + NOTION_STATE_TTL_MS;
      const verifier = await seal(input.codeVerifier, aad(userId, "verifier"));
      await db.prepare(NOTION_SQL.pruneStates).bind(userId, now(), MAX_OPEN_STATES_PER_USER - 1).run();
      await db.prepare(NOTION_SQL.insertState).bind(state, userId, verifier, input.returnTo, expiresAt).run();
      return state;
    },

    /**
     * 消费一次 state：不存在、已用过、已过期、属于别的用户都返回 null。
     * 回调是浏览器跳转、没有登录头，所以通常不传 expectedUserId，用户身份取自 state 本身；
     * 传了就必须一致（一致才继续，不一致时这条 state 已被烧掉）。
     */
    async consumeState(state: string, expectedUserId?: string): Promise<NotionOAuthStateRecord | null> {
      if (!state || state.length > 200) return null;
      const row = await db.prepare(NOTION_SQL.consumeState).bind(state).first<{ user_id: string; code_verifier_enc: string; return_to: string; expires_at: number }>();
      if (!row || row.expires_at <= now()) return null;
      if (expectedUserId !== undefined && row.user_id !== expectedUserId) return null;
      return { userId: row.user_id, codeVerifier: await open(row.code_verifier_enc, aad(row.user_id, "verifier")), returnTo: row.return_to };
    },

    async getSummary(userId: string): Promise<NotionConnectionSummary | null> {
      const row = await db.prepare(NOTION_SQL.connection).bind(userId).first<NotionConnectionRow>();
      if (!row) return null;
      return { workspaceName: row.workspace_name, needsReconnect: row.needs_reconnect === 1, exportPageId: row.export_page_id };
    },

    async getTokens(userId: string): Promise<NotionTokens | null> {
      const row = await db.prepare(NOTION_SQL.connection).bind(userId).first<NotionConnectionRow>();
      if (!row) return null;
      return {
        accessToken: row.access_enc ? await open(row.access_enc, aad(userId, "access")) : null,
        refreshToken: row.refresh_enc ? await open(row.refresh_enc, aad(userId, "refresh")) : null,
        accessExpiresAt: row.access_expires_at,
        refreshCapAt: row.refresh_cap_at,
        revision: row.revision,
        refreshCiphertext: row.refresh_enc,
        needsReconnect: row.needs_reconnect === 1,
      };
    },

    async saveConnection(userId: string, input: { workspaceId: string | null; workspaceName: string | null; notionUserId: string | null } & NotionTokenSet): Promise<void> {
      const [access, refresh] = await Promise.all([seal(input.accessToken, aad(userId, "access")), seal(input.refreshToken, aad(userId, "refresh"))]);
      await db.batch([
        db.prepare(NOTION_SQL.upsertConnection).bind(
          userId, input.workspaceId, input.workspaceName, input.notionUserId, access, refresh, input.accessExpiresAt, input.refreshCapAt, stamp(),
        ),
        db.prepare("INSERT INTO notion_connection_epochs(user_id,generation) VALUES(?1,?2) ON CONFLICT(user_id) DO UPDATE SET generation=?2")
          .bind(userId, crypto.randomUUID()),
      ]);
    },

    /** An expired holder may already have rotated the token: never hand its old token to another worker. */
    async acquireRefreshLease(userId: string): Promise<NotionRefreshLease | null> {
      await db.prepare(NOTION_SQL.expireLease).bind(userId, now(), stamp()).run();
      const until = now() + NOTION_REFRESH_LEASE_MS;
      const row = await db.prepare(NOTION_SQL.acquireLease).bind(userId, until).first<{ refresh_enc: string; revision: number }>();
      return row ? { until, revision: row.revision, refreshCiphertext: row.refresh_enc } : null;
    },

    async releaseRefreshLease(userId: string, lease: NotionRefreshLease): Promise<void> {
      await db.prepare(NOTION_SQL.releaseLease).bind(userId, lease.until, lease.revision, lease.refreshCiphertext).run();
    },

    /** Both the encrypted token identity and the exact lease must still belong to this attempt. */
    async commitRefreshedTokens(userId: string, lease: NotionRefreshLease, tokens: NotionTokenSet): Promise<boolean> {
      const [access, refresh] = await Promise.all([seal(tokens.accessToken, aad(userId, "access")), seal(tokens.refreshToken, aad(userId, "refresh"))]);
      const result = await db.prepare(NOTION_SQL.commitRefresh).bind(userId, access, refresh, tokens.accessExpiresAt, tokens.refreshCapAt, stamp(), lease.revision, lease.refreshCiphertext, lease.until, now()).run();
      return (result.meta?.changes ?? 0) > 0;
    },

    /** A late failure can clear only its original connection, never a new authorization. */
    async markNeedsReconnect(userId: string, expected?: NotionConnectionIdentity & { until?: number }): Promise<boolean> {
      const snapshot = expected ?? await this.getTokens(userId);
      if (!snapshot) return false;
      const result = await db.prepare(NOTION_SQL.markNeedsReconnect).bind(userId, stamp(), snapshot.revision, snapshot.refreshCiphertext, expected?.until ?? null).run();
      return (result.meta?.changes ?? 0) > 0;
    },

    /** 抢一个导出名额（原子）：true 表示可以导出，false 表示 10 分钟内已满 3 次。 */
    async takeExportSlot(userId: string): Promise<boolean> {
      const at = now();
      const results = await db.batch([
        db.prepare(NOTION_SQL.pruneExportWindow).bind(userId, at - 600_000),
        db.prepare(NOTION_SQL.takeExportSlot).bind(userId, crypto.randomUUID(), at, at - 600_000),
      ]);
      return (results[1]?.meta?.changes ?? 0) > 0;
    },

    async setExportPage(userId: string, pageId: string | null): Promise<void> {
      await db.prepare(NOTION_SQL.setExportPage).bind(userId, pageId, stamp()).run();
    },

    /** 断开连接：连接行和该用户未用完的 state 一起删除。 */
    async deleteConnection(userId: string, expectedGeneration?: string | null): Promise<boolean> {
      const condition = expectedGeneration === undefined ? "" : " AND ((?2 IS NULL AND NOT EXISTS(SELECT 1 FROM notion_connection_epochs WHERE user_id=?1)) OR EXISTS(SELECT 1 FROM notion_connection_epochs WHERE user_id=?1 AND generation=?2))";
      const statement = (sql: string) => expectedGeneration === undefined ? db.prepare(sql).bind(userId) : db.prepare(sql + condition).bind(userId, expectedGeneration);
      const result = await db.batch([
        statement("DELETE FROM notion_connections WHERE user_id=?1"),
        statement("DELETE FROM notion_oauth_states WHERE user_id=?1"),
        statement("DELETE FROM notion_connection_epochs WHERE user_id=?1"),
      ]);
      // The export window survives disconnects so reconnecting cannot bypass quota.
      return (result[0]?.meta?.changes ?? 0) > 0;
    },
  };
}

export type NotionStore = ReturnType<typeof createNotionStore>;

/** 缺表（0017 还没执行）不应该挡住封禁清理和注销；其它错误照常抛出，让流程可以重试。 */
export async function deleteNotionData(db: D1DatabaseLike, userId: string): Promise<void> {
  for (const [table, statement] of [
    ["notion_connections", NOTION_SQL.deleteConnection],
    ["notion_oauth_states", NOTION_SQL.deleteStates],
    ["notion_export_throttle", NOTION_SQL.deleteExportThrottle],
    ...NOTION_OPERATION_TABLES.map(table => [table, `DELETE FROM ${table} WHERE user_id=?1`] as const),
  ] as const) {
    try { await db.prepare(statement).bind(userId).run(); } catch (error) {
      if (new RegExp(`no such table: (?:main\\.)?${table}\\b`).test(String(error))) continue;
      throw error;
    }
  }
}
