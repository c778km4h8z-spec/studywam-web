import type { NotionErrorCode } from "../../../shared/notion.ts";

/** Notion 连接的内部错误：code 给日志和 handler 映射状态码，message 不含令牌。 */
export class NotionError extends Error {
  readonly code: NotionErrorCode;
  constructor(code: NotionErrorCode, message?: string, options?: { cause?: unknown }) {
    super(message ?? code, options);
    this.name = "NotionError";
    this.code = code;
  }
}
