import { copyFor, defineCopy, localeFromHeaders, type CopyShape } from "../i18n.ts";

const zh = { tooLarge: "请求内容太多，请减少图片或文字后重试" } as const;
const en: CopyShape<typeof zh> = { tooLarge: "Request is too large. Remove some images or text and try again" };
export const serverRequestText = defineCopy("server:request", { zh, en });

export function requestTooLargeMessage(headers: Headers): string {
  return copyFor(serverRequestText, localeFromHeaders(headers)).tooLarge;
}
