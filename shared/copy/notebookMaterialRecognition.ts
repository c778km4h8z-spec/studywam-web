import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";
const zh = {
  invalid: "识别请求格式不正确",
  confirm: "请先查看预估消耗并明确确认，再开始识别",
  expired: "识别预估已失效，请重新查看后确认",
  policyChanged: "额度政策已变化，请重新查看识别预估并确认",
  changed: "资料内容已变化，请重新查看识别预估",
  busy: "这些页已有识别任务，请查看或恢复原任务",
  missing: "识别任务不存在或已删除",
  unknown: "识别结果尚未确认，暂时不能重复发送，以免再次扣费",
  notReady: "请先保存原文件和逐页资料，再开始识别",
  unreadable: "这一页未能完整识别，可以确认费用后单独重试",
  unavailable: "资料识别暂不可用，请稍后重试",
  sourceMissing: "这一页的原图尚未完整保存，请继续上传",
  locked: "识别资料需要 Pro、永久权益或开发者身份",
} as const;
const en: CopyShape<typeof zh> = {
  invalid: "The recognition request isn't valid",
  confirm: "Review the estimate and explicitly confirm before starting recognition",
  expired: "The recognition estimate expired. Review and confirm a new one",
  policyChanged: "The allowance policy changed. Review and confirm a new estimate",
  changed: "The material changed. Review a new recognition estimate",
  busy: "These pages already have a recognition job. View or resume that job",
  missing: "The recognition job is missing or was deleted",
  unknown: "This recognition result is unconfirmed. It can't be resent yet, to avoid another charge",
  notReady: "Save the original file and its pages before starting recognition",
  unreadable: "This page couldn't be fully recognized. You can review the cost and retry it separately",
  unavailable: "Material recognition is unavailable right now. Please retry later",
  sourceMissing: "This page's image isn't fully saved yet. Continue uploading",
  locked: "Recognizing materials needs Pro, lifetime access or Developer",
};
export const notebookRecognitionServerText = defineCopy("server:notebookMaterialRecognition", { zh, en });
export const notebookRecognitionServerCopy = serverCopy(notebookRecognitionServerText);
