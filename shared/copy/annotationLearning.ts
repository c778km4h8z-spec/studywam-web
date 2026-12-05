import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";
const zh = {
  invalid: "逐处学习记录请求格式不正确",
  conflict: "这处记录已更新，请刷新后再试",
  missing: "这处批改已解除或来源不可用",
} as const;
const en: CopyShape<typeof zh> = {
  invalid: "The annotation learning request is invalid",
  conflict: "This record has changed. Refresh and try again",
  missing: "This annotation has been resolved or its source is unavailable",
};
export const annotationLearningServerCopy = serverCopy(defineCopy("server:annotationLearning", { zh, en }));
