import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/** 意见反馈、资料导出与功能请求（用户侧）的文案。 */
const zh = {
  categories: { bug: "使用问题", suggestion: "功能建议", appeal: "账号申诉", other: "其他反馈" } as Record<string, string>,
  sent: "反馈已送达管理员，可在下方查看处理状态。",
  title: "意见反馈",
  lead: "遇到问题或有建议，直接告诉我们。反馈会关联当前账号，仅你和管理员可见。",
  type: "反馈类型",
  details: "具体说明",
  placeholder: "例如：在哪个页面、做了什么、出现了什么问题。请勿填写密码或付款密钥。",
  submitting: "正在提交…",
  submit: "提交反馈",
  mine: (count: number) => `我的反馈（最近 ${count} 条）`,
  none: "还没有反馈记录。",
  resolved: "已处理",
  open: "待处理",
  localDataInvalid: "本地资料格式异常，请先联系管理员，避免遗漏导出",
  exportIncomplete: "导出结果不完整，请重试",
  networkRecovering: "网络连接中断，正在自动确认任务状态，请稍后查看生成记录",
  badResponse: "服务返回异常，请稍后重试",
  requestFailed: "请求失败，请稍后重试",
  signInFirst: "请先登录",
} as const;

const en: CopyShape<typeof zh> = {
  categories: { bug: "Problem", suggestion: "Suggestion", appeal: "Account appeal", other: "Other" },
  sent: "Your feedback reached the admins. You can follow its status below.",
  title: "Feedback",
  lead: "Ran into a problem or have an idea? Tell us. Feedback is linked to your account and only you and the admins can see it.",
  type: "Type",
  details: "Details",
  placeholder: "e.g. which page, what you did, what went wrong. Please don't include passwords or payment secrets.",
  submitting: "Sending…",
  submit: "Send feedback",
  mine: (count) => `My feedback (latest ${count})`,
  none: "No feedback yet.",
  resolved: "Resolved",
  open: "Open",
  localDataInvalid: "Your local data looks damaged. Please contact an admin first so nothing is missed in the export",
  exportIncomplete: "The export is incomplete. Please try again",
  networkRecovering: "The connection dropped. Checking the task status automatically; check the generated results shortly",
  badResponse: "The service returned an unexpected response. Please try again later",
  requestFailed: "Request failed. Please try again later",
  signInFirst: "Please sign in first",
};

export const communityCopy = pickCopy("community", { zh, en });
