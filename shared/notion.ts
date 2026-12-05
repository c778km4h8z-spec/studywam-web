/** F22 Notion 连接的共用类型与常量（docs/NOTION_MCP_PLAN.md）。前后端都可引用，纯逻辑。 */

export const NOTION_MCP_URL = "https://mcp.notion.com/mcp";
export const NOTION_RESOURCE_METADATA_URL = "https://mcp.notion.com/.well-known/oauth-protected-resource";

/** 接口返回给前端的连接状态；不含任何令牌。 */
export interface NotionStatus {
  /** 服务端功能开关与存储是否可用。 */
  enabled: boolean;
  connected: boolean;
  workspaceName?: string;
  /** 授权失效（invalid_grant 等），需要学生重新连接。 */
  needsReconnect?: boolean;
  exportPageUrl?: string;
  exportNeedsRecovery?: boolean;
}

export const NOTION_ERROR_CODES = {
  notConfigured: "notion_not_configured",
  notConnected: "notion_not_connected",
  needsReconnect: "notion_needs_reconnect",
  invalidState: "notion_invalid_state",
  discoveryFailed: "notion_discovery_failed",
  registrationFailed: "notion_registration_failed",
  tokenExchangeFailed: "notion_token_exchange_failed",
  refreshFailed: "notion_refresh_failed",
  refreshBusy: "notion_refresh_busy",
  toolFailed: "notion_tool_failed",
  timeout: "notion_timeout",
  exportRecovery: "notion_export_recovery",
} as const;
export type NotionErrorCode = (typeof NOTION_ERROR_CODES)[keyof typeof NOTION_ERROR_CODES];

/** 导入上限（N4 使用）：学生勾选页面最多 5 页，合计 20 000 字。 */
export const NOTION_IMPORT_LIMITS = { maxPages: 5, maxChars: 20_000 } as const;

/** OAuth state 一次性且 10 分钟有效；单次 MCP 调用 15 秒超时。 */
export const NOTION_STATE_TTL_MS = 10 * 60_000;
export const NOTION_CALL_TIMEOUT_MS = 15_000;
/** Notion 刷新令牌绝对上限 180 天。 */
export const NOTION_REFRESH_CAP_MS = 180 * 86_400_000;

export const NOTION_DEFAULT_RETURN_TO = "/me";

/**
 * return_to 只允许站内相对路径：以单个 "/" 开头，不以 "//" 开头，不含反斜杠和控制字符
 * （浏览器会把 "/\evil.com" 当成 "//evil.com"）。其余一律回到默认页。
 */
export function safeReturnTo(value: unknown, fallback: string = NOTION_DEFAULT_RETURN_TO): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 500) return fallback;
  if (!value.startsWith("/") || value.startsWith("//")) return fallback;
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return fallback;
  return value;
}

/** 把回调结果写进 return_to 的查询参数：/me 变成 /me?notion=connected。 */
export function notionResultUrl(returnTo: string, result: "connected" | "error"): string {
  const url = new URL(safeReturnTo(returnTo), "https://studywam.invalid");
  url.searchParams.set("notion", result);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** 导出页的网址（Notion 页面 ID 去掉连字符即可访问）。 */
export function notionPageUrl(pageId: string): string {
  return `https://www.notion.so/${pageId.replace(/-/g, "")}`;
}
