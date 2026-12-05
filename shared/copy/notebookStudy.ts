import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";

const zh = {
  disabled: "书本学习空间尚未开放",
  locked: "书本学习空间需要 Pro、永久权益或开发者身份",
  notebookMissing: "这本书尚未同步或已删除，请先同步书架",
  invalid: "书本学习请求格式不正确",
  briefTooLong: "书本说明最多 500 字",
  sensitive: "请移除书本说明中的联系方式或其他敏感个人信息",
  unknownAction: "不支持该书本学习操作",
  placementInvalid: "书本对话关联尚未确认，完整对话仍保留",
} as const;

const en: CopyShape<typeof zh> = {
  disabled: "Notebook learning spaces aren't available yet",
  locked: "Notebook learning spaces need Pro, lifetime access or Developer",
  notebookMissing: "This notebook hasn't synced or was deleted. Sync your shelf first",
  invalid: "The notebook learning request isn't valid",
  briefTooLong: "Notebook instructions can contain up to 500 characters",
  sensitive: "Remove contact details or other sensitive personal information from the notebook instructions",
  unknownAction: "This notebook learning action isn't supported",
  placementInvalid: "The notebook conversation link isn't confirmed; the full conversation is kept",
};

export const notebookStudyServerText = defineCopy("server:notebookStudy", { zh, en });
export const notebookStudyServerCopy = serverCopy(notebookStudyServerText);
