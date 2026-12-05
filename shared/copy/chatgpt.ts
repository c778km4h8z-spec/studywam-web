import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";

const zh = {
  invalidRefreshRequest: "刷新授权信息无效",
  refreshExpired: "刷新授权已失效，请重新关联",
  unsupportedGrantType: "不支持的授权类型",
  maxRequired: "StudyWAM 接入 ChatGPT / Claude 目前仅对 Pro 开放",
} as const;

const en: CopyShape<typeof zh> = {
  invalidRefreshRequest: "Invalid refresh authorization",
  refreshExpired: "The refresh authorization has expired. Please connect again",
  unsupportedGrantType: "Unsupported grant type",
  maxRequired: "Connecting StudyWAM to ChatGPT or Claude is currently available on Pro only",
};

export const chatgptOAuthText = defineCopy("server:chatgptOAuth", { zh, en });
export const chatgptOAuthCopy = serverCopy(chatgptOAuthText);
