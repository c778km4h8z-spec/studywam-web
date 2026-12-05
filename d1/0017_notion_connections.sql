-- F22 N1: Notion 连接（docs/NOTION_MCP_PLAN.md）。在 0016 之后执行；只新增表，兼容仍在运行的旧版 Worker，可重复执行。
-- 规则：
--   1. 代码默认关闭（NOTION_MCP_ENABLED 不是 "true" 时不会读写这些表），所以先迁移、后开开关。
--   2. 每条按用户的查询都必须带 user_id（D1 没有行级权限）；notion_oauth_client 是全站共用的一行，不含用户数据。
--   3. 令牌（access / refresh）与 PKCE code_verifier 只存 AES-GCM 密文，密钥是 Worker secret NOTION_TOKEN_KEY；任何接口都不返回令牌。
--   4. refresh token 每次刷新都会轮换：refresh_lease_until（租约）+ revision（比较交换）让同一用户的刷新串行。
--   5. 账号被封禁或注销时，study_domain_account_fences 围栏阻止再写入这两张用户表；清理由 account-lifecycle 负责。
CREATE TABLE IF NOT EXISTS notion_oauth_client (
 id TEXT PRIMARY KEY CHECK(id='default'),
 client_id TEXT NOT NULL,
 client_secret_enc TEXT,
 redirect_uri TEXT NOT NULL,
 registered_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notion_connections (
 user_id TEXT PRIMARY KEY,
 workspace_id TEXT,
 workspace_name TEXT,
 notion_user_id TEXT,
 access_enc TEXT,
 refresh_enc TEXT,
 access_expires_at INTEGER,
 refresh_cap_at INTEGER,
 refresh_lease_until INTEGER,
 needs_reconnect INTEGER NOT NULL DEFAULT 0 CHECK(needs_reconnect IN (0,1)),
 export_page_id TEXT,
 revision INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notion_oauth_states (
 state TEXT PRIMARY KEY,
 user_id TEXT NOT NULL,
 code_verifier_enc TEXT NOT NULL,
 return_to TEXT NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notion_oauth_states_user ON notion_oauth_states(user_id, expires_at);
CREATE TRIGGER IF NOT EXISTS notion_connections_fence_insert BEFORE INSERT ON notion_connections
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notion_connections_fence_update BEFORE UPDATE ON notion_connections
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notion_oauth_states_fence_insert BEFORE INSERT ON notion_oauth_states
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notion_oauth_states_fence_update BEFORE UPDATE ON notion_oauth_states
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
