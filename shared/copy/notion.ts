import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";

/** Notion 连接接口返回给用户看的提示（AGENTS.md「界面文案：中英两份」）。 */
const zh = {
  notFound: "Notion 连接暂未开放",
  notConfigured: "Notion 连接暂时不可用，请稍后重试",
  methodNotAllowed: "不支持的请求方式",
  notConnected: "还没有连接 Notion",
  needsReconnect: "Notion 授权已失效，请重新连接",
  invalidState: "连接请求已过期或无效，请重新点击连接",
  invalidReturnTo: "返回地址不正确",
  connectFailed: "连接 Notion 失败，请稍后重试",
  refreshBusy: "Notion 正忙，请稍后重试",
  toolFailed: "Notion 暂时没有响应，请稍后重试",
  exportRateLimited: "导出太频繁了，请过几分钟再试（10 分钟内最多 3 次）",
  importInvalidQuery: "请输入要搜索的关键词（最多 200 字）",
  importInvalidPages: "请选择 1 到 5 个页面",
  importInvalidItems: "没有可导入的内容，请重新选择",
  importPreviewInvalid: "预览已过期或无效，请重新预览后再导入",
  importFailed: "整理 Notion 内容失败，请稍后重试",
  importEmpty: "所选页面里没有读到文字内容",
  exportRecovery: "上次导出是否建好页面还不确定。请先选择已有导出页，或确认没有创建页面后再试。",
} as const;

const en: CopyShape<typeof zh> = {
  notFound: "The Notion connection isn't available yet",
  notConfigured: "The Notion connection is temporarily unavailable. Please try again later",
  methodNotAllowed: "Unsupported request method",
  notConnected: "Notion isn't connected yet",
  needsReconnect: "Your Notion authorization has expired. Please reconnect",
  invalidState: "This connection request has expired or is invalid. Please click Connect again",
  invalidReturnTo: "The return address isn't valid",
  connectFailed: "Couldn't connect to Notion. Please try again later",
  refreshBusy: "Notion is busy. Please try again shortly",
  toolFailed: "Notion isn't responding right now. Please try again later",
  exportRateLimited: "You're exporting too often. Please try again in a few minutes (up to 3 times per 10 minutes)",
  importInvalidQuery: "Enter a keyword to search for (up to 200 characters)",
  importInvalidPages: "Choose 1 to 5 pages",
  importInvalidItems: "There is nothing to import. Please choose again",
  importPreviewInvalid: "This preview has expired or is invalid. Please preview again before importing",
  importFailed: "Couldn't sort out the Notion content. Please try again later",
  importEmpty: "No text could be read from the selected pages",
  exportRecovery: "The last export may have created a page. Choose that page, or confirm that no page was created, before exporting again.",
};

export const notionServerText = defineCopy("server:notion", { zh, en });
export const notionServerCopy = serverCopy(notionServerText);
