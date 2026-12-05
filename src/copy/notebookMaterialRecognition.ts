import { pickCopy } from "../i18n/copy.ts";
import type { CopyShape } from "../../shared/i18n.ts";
import { intlLocale } from "../i18n/locale.ts";
const number = (value: number) => new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 20 }).format(value);
const zh = {
  recognize: "识别扫描页", title: "先确认识别消耗", cancel: "取消", confirm: "确认识别", retry: "重试失败页", resume: "继续处理", view: "查看识别进度",
  estimate: (pages: number, credits: number) => `${number(pages)} 页扫描内容，预估最多使用 ${number(credits)} 额度。`,
  chargingSkipped: "当前权益与站点政策下，本次识别不会扣减额度；仍需明确确认后逐页处理。",
  policyChanged: "额度政策已变化，请重新预估后确认。",
  charging: "有文字层的页不收费。扫描页按实际用量计入额度；失败也可能已产生用量，重试前会再次显示预估。",
  unknown: "部分识别结果尚未确认，暂时不能重复发送；已保存的结果会继续恢复。",
  unknownSkipped: "本次预估为免扣额度，但结果尚待确认，仍不会重复发送。",
  unknownHold: "结果尚待确认的页会保留预扣额度，避免重新发送造成重复费用。",
  progress: (done: number, total: number) => `已识别 ${number(done)} / ${number(total)} 页`,
  uploading: (done: number, total: number) => `已保存 ${number(done)} / ${number(total)} 页原图`,
  charged: (credits: number) => `本次已使用 ${number(credits)} 额度`,
  failed: (count: number) => `${number(count)} 页未完成。`,
  loading: "正在读取识别进度…", unavailable: "识别暂不可用，请重试", page: (page: number) => `第 ${number(page)} 页`,
  selectPages: "选择扫描页", selectionLimit: (limit: number) => `每次最多选择 ${number(limit)} 页，默认只选择尚未识别的扫描页。`,
  selection: (count: number) => `已选择 ${number(count)} 页`, invalidSelection: "请在本次页数上限内选择扫描页。",
  expired: "确认已过期，已重新预估。请再次核对费用并确认。", awaitingApproval: "尚未确认识别，重新预估后才能开始。",
  noPending: "没有可新识别的扫描页；正在处理或结果待确认的页不会重复发送。", invalidImage: "无法准备这一页原图，请重试或检查资料。",
  refresh: "刷新进度", reviewAgain: "重新预估", readySource: "原图已保存", waitingSource: "原图尚未保存",
  showHistory: (count: number) => `查看其余 ${number(count)} 次记录`, hideHistory: "收起旧记录",
  status: { pending_upload: "等待原图", queued: "已排队", running: "正在识别", provider_completed: "正在保存结果", succeeded: "识别已保存", failed: "未能识别", unknown: "结果待确认", canceled: "已停止" },
} as const;
const en: CopyShape<typeof zh> = {
  recognize: "Recognize scanned pages", title: "Review the recognition cost", cancel: "Cancel", confirm: "Confirm recognition", retry: "Retry failed pages", resume: "Continue processing", view: "View recognition progress",
  estimate: (pages, credits) => `${number(pages)} scanned page${pages === 1 ? "" : "s"}; estimated use is at most ${number(credits)} credits.`,
  chargingSkipped: "This job does not use allowance under your current access and site policy. Explicit confirmation is still required.",
  policyChanged: "The allowance policy changed. Review and confirm a new estimate.",
  charging: "Text layers are free. Scanned pages count towards your allowance at actual usage. Failed recognition may still incur usage; you'll review a new estimate before retrying.",
  unknown: "Some recognition results are unconfirmed and can't be resent yet. Saved results will continue recovering.",
  unknownSkipped: "This estimate does not use allowance, but its unconfirmed request still cannot be resent.",
  unknownHold: "Unconfirmed pages keep their reserved allowance to avoid another charge from resending.",
  progress: (done, total) => `Recognized ${number(done)} / ${number(total)} pages`, uploading: (done, total) => `Saved ${number(done)} / ${number(total)} page images`,
  charged: credits => `This job has used ${number(credits)} credits`, failed: count => `${number(count)} page${count === 1 ? " is" : "s are"} unfinished.`,
  loading: "Loading recognition progress…", unavailable: "Recognition is unavailable right now. Please retry", page: page => `Page ${number(page)}`,
  selectPages: "Choose scanned pages", selectionLimit: limit => `Choose up to ${number(limit)} pages at a time. Only unrecognized scanned pages are selected by default.`,
  selection: count => `${number(count)} page${count === 1 ? "" : "s"} selected`, invalidSelection: "Choose scanned pages within this job's page limit.",
  expired: "Approval expired and the cost has been estimated again. Review it and confirm again.", awaitingApproval: "Recognition is not approved. Review a new estimate to begin.",
  noPending: "No scanned pages are available to recognize. Pages being processed or with unconfirmed results will not be resent.", invalidImage: "This page image could not be prepared. Please retry or check the material.",
  refresh: "Refresh progress", reviewAgain: "Estimate again", readySource: "Image saved", waitingSource: "Image not saved yet",
  showHistory: count => `Show ${number(count)} older job${count === 1 ? "" : "s"}`, hideHistory: "Hide older jobs",
  status: { pending_upload: "Waiting for image", queued: "Queued", running: "Recognizing", provider_completed: "Saving result", succeeded: "Recognition saved", failed: "Not recognized", unknown: "Result unconfirmed", canceled: "Stopped" },
};
export const notebookRecognitionCopy = pickCopy("notebookMaterialRecognition", { zh, en });
