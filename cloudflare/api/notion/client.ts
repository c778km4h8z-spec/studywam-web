import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { NOTION_CALL_TIMEOUT_MS, NOTION_ERROR_CODES, NOTION_MCP_URL } from "../../../shared/notion.ts";
import { NotionError } from "./errors.ts";
import type { NotionOAuth } from "./oauth.ts";

/**
 * Notion 官方 MCP 的客户端包装（docs/NOTION_MCP_PLAN.md N1）。
 * 只暴露白名单工具：notion-search、notion-fetch、notion-create-pages、notion-update-page；
 * 其它工具（删除、评论、数据库结构等）这里一律不存在，调用方也无法传入工具名。
 * 单次调用 15 秒超时；收到 401 时刷新一次令牌再试一次。
 */

export const NOTION_TOOLS = {
  search: "notion-search",
  fetchPage: "notion-fetch",
  createPage: "notion-create-pages",
  updatePage: "notion-update-page",
} as const;

export interface NotionToolResult { text: string; isError: boolean }

export type NotionToolCaller = (accessToken: string, tool: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<NotionToolResult>;

export interface NotionMcpDeps {
  oauth: NotionOAuth;
  fetch?: typeof fetch;
  /** 测试用：换掉真正的 MCP 传输。 */
  callTool?: NotionToolCaller;
  timeoutMs?: number;
}

export interface NotionCallOptions {
  /** 返回文本的长度上限（字符）；超出截断。默认 20 000。 */
  maxChars?: number;
  /** Operation ownership is rechecked after token refresh, immediately before external I/O. */
  beforeCall?: () => Promise<void>;
}

const DEFAULT_MAX_CHARS = 20_000;

/** 默认实现：每次调用建立一次 Streamable HTTP 会话（Worker 无状态），Bearer 放在请求头里。 */
export function createSdkToolCaller(doFetch?: typeof fetch): NotionToolCaller {
  return async (accessToken, tool, args, signal) => {
    const client = new Client({ name: "studywam", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(NOTION_MCP_URL), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
      ...(doFetch ? { fetch: doFetch } : {}),
    });
    try {
      await client.connect(transport, { signal });
      const result = await client.callTool({ name: tool, arguments: args }, undefined, { signal });
      const content = Array.isArray(result.content) ? result.content : [];
      const text = content.map(item => (item && typeof item === "object" && (item as { type?: unknown }).type === "text" ? String((item as { text?: unknown }).text ?? "") : "")).filter(Boolean).join("\n");
      return { text, isError: result.isError === true };
    } finally {
      await client.close().catch(() => undefined);
    }
  };
}

function isUnauthorized(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, name, message } = error as { code?: unknown; name?: unknown; message?: unknown };
  return code === 401 || name === "UnauthorizedError" || (typeof message === "string" && /\b401\b/.test(message));
}

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new NotionError(NOTION_ERROR_CODES.timeout, "notion call timed out"));
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export function openNotionMcp(deps: NotionMcpDeps, userId: string) {
  const caller = deps.callTool ?? createSdkToolCaller(deps.fetch);
  const timeoutMs = deps.timeoutMs ?? NOTION_CALL_TIMEOUT_MS;

  async function attempt(token: string, tool: string, args: Record<string, unknown>): Promise<NotionToolResult> {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await abortable(caller(token, tool, args, signal), signal);
    } catch (error) {
      if (error instanceof NotionError || isUnauthorized(error)) throw error;
      if (signal.aborted) throw new NotionError(NOTION_ERROR_CODES.timeout, "notion call timed out", { cause: error });
      throw new NotionError(NOTION_ERROR_CODES.toolFailed, "notion call failed", { cause: error });
    } finally {
      clearTimeout(timer);
    }
  }

  async function call(tool: string, args: Record<string, unknown>, options: NotionCallOptions = {}): Promise<string> {
    let token = await deps.oauth.getAccessToken(userId);
    let result: NotionToolResult;
    try {
      await options.beforeCall?.();
      result = await attempt(token, tool, args);
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
      // 401：这个 token 被拒绝了，刷新一次再试；还是 401 就按授权失效处理。
      token = await deps.oauth.getAccessToken(userId, { rejected: token });
      try {
        await options.beforeCall?.();
        result = await attempt(token, tool, args);
      } catch (retryError) {
        if (isUnauthorized(retryError)) throw new NotionError(NOTION_ERROR_CODES.needsReconnect, "notion rejected a refreshed token", { cause: retryError });
        throw retryError;
      }
    }
    if (result.isError) throw new NotionError(NOTION_ERROR_CODES.toolFailed, result.text.slice(0, 200));
    return result.text.slice(0, options.maxChars ?? DEFAULT_MAX_CHARS);
  }

  return {
    search: (input: string | ({ query: string } & Record<string, unknown>), options?: NotionCallOptions) =>
      call(NOTION_TOOLS.search, typeof input === "string" ? { query: input } : input, options),
    fetchPage: (input: string | ({ id: string } & Record<string, unknown>), options?: NotionCallOptions) =>
      call(NOTION_TOOLS.fetchPage, typeof input === "string" ? { id: input } : input, options),
    createPage: (args: Record<string, unknown>, options?: NotionCallOptions) => call(NOTION_TOOLS.createPage, args, options),
    updatePage: (args: Record<string, unknown>, options?: NotionCallOptions) => call(NOTION_TOOLS.updatePage, args, options),
  };
}

export type NotionMcp = ReturnType<typeof openNotionMcp>;
