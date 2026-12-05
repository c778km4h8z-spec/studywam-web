import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";
const zh = {
  invalid: "资料格式不正确，请检查类型、大小和页数",
  missing: "这份资料不存在或已删除",
  unavailable: "资料存储尚未配置，请稍后再试",
  unconfirmed: "资料尚未完整保存，请重试",
  conflict: "这份资料正在保存或清理，请稍后再试",
  quota: "书本资料达到数量或容量上限",
  tooLarge: "资料超过大小上限",
  hashMismatch: "资料内容校验失败，请重新上传",
  deletionFailed: "资料尚未全部删除，请重试",
  incomplete: "资料原文件尚未保存",
  locked: "新增或修改资料需要 Pro、永久权益或开发者身份",
} as const;
const en: CopyShape<typeof zh> = {
  invalid: "Check the material's type, size and page count",
  missing: "This material is missing or was deleted",
  unavailable: "Material storage isn't configured yet. Try again later",
  unconfirmed: "The material isn't fully saved. Please retry",
  conflict: "This material is being saved or cleaned up. Try again later",
  quota: "The notebook material count or storage limit has been reached",
  tooLarge: "The material exceeds the size limit",
  hashMismatch: "The material couldn't be verified. Upload it again",
  deletionFailed: "The material hasn't been fully deleted. Please retry",
  incomplete: "The original material hasn't been saved yet",
  locked: "Adding or editing materials needs Pro, lifetime access or Developer",
};
export const notebookMaterialsServerText = defineCopy("server:notebookMaterials", { zh, en });
export const notebookMaterialsServerCopy = serverCopy(notebookMaterialsServerText);
