import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";

/** 学习记忆接口返回给用户看的提示（AGENTS.md「界面文案集中管理」）。 */
const zh = {
  disabled: "学习记忆暂未开放",
  planRequired: "当前账号暂未开放学习记忆",
  empty: "请写下想让 AI 记住的内容",
  tooLong: "每条最多 200 字",
  sensitive: "请不要填写手机号、邮箱、证件号或住址等个人信息",
  invalid: "记忆内容格式不正确",
  duplicate: "已经记住过相同的内容",
  forgotten: "这条内容之前被删除过",
  limitReached: (limit: number) => `已达到 ${limit} 条上限，请先删除一些旧的记忆`,
  notFound: "这条记忆已不存在",
  forbidden: "这条记忆是你写的，AI 不能修改",
  nothingToUndo: "没有可以撤销的操作",
  unknownAction: "不支持的操作",
  unavailable: "学习记忆暂时不可用，请稍后重试",
  importEmpty: "请先粘贴要导入的内容",
  importTooLong: "内容太长了，一次最多导入 20,000 字，请分几次粘贴",
  importFailed: "没能整理出可导入的内容，没有保存任何记忆，也没有扣费。请稍后重试",
} as const;

const en: CopyShape<typeof zh> = {
  disabled: "Memory isn't available yet",
  planRequired: "Learning memory isn't available on this account yet",
  empty: "Write what you'd like the AI to remember",
  tooLong: "Each memory can be up to 200 characters",
  sensitive: "Please don't include phone numbers, emails, ID numbers, addresses or other personal details",
  invalid: "The memory isn't in the right format",
  duplicate: "This is already remembered",
  forgotten: "This was deleted before",
  limitReached: (limit) => `You've reached the limit of ${limit}. Please delete some older memories first`,
  notFound: "This memory no longer exists",
  forbidden: "You wrote this memory, so the AI can't change it",
  nothingToUndo: "Nothing to undo",
  unknownAction: "Unsupported action",
  unavailable: "Memory is temporarily unavailable. Please try again later",
  importEmpty: "Paste what you want to import first",
  importTooLong: "That's too long. You can import up to 20,000 characters at a time, so please paste it in parts",
  importFailed: "Couldn't turn that into memories. Nothing was saved and you weren't charged. Please try again later",
};

export const memoryServerText = defineCopy("server:memory", { zh, en });
export const memoryServerCopy = serverCopy(memoryServerText);
