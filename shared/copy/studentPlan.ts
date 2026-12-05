import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";

/** 学习档案、考试、学习任务接口返回给用户看的提示（AGENTS.md「界面文案」）。 */
const zh = {
  notFound: "未找到",
  recordNotFound: "这条记录已不存在",
  unknownAction: "不支持的操作",
  invalid: "内容格式不正确",
  empty: "请填写内容",
  tooLong: "内容太长了，请精简一些",
  sensitive: "请不要填写手机号、邮箱、证件号或住址等个人信息",
  invalidSubject: "科目不正确",
  outOfRange: "数值超出了允许的范围",
  invalidDate: "日期不正确，请按真实存在的日期填写",
  invalidTime: "时间不正确，请按 00:00 到 23:59 填写",
  invalidRepeat: "重复规则不正确",
  invalidCount: (max: number) => `一次最多添加 ${max} 条任务，至少 1 条`,
  examLimit: (limit: number) => `未结束的考试最多 ${limit} 场，请先删除或结束一些`,
  taskLimit: (limit: number) => `未完成的任务最多 ${limit} 条，请先完成或删除一些`,
  staleRevision: "这条内容刚刚在别处被修改了，请刷新后再试",
  examMissing: "这场考试已不存在",
  editedByUser: "这些内容是你自己填写的，AI 不会修改",
  forbidden: "不允许这样修改",
  portraitDisabled: "「老师眼中的你」已关闭，请先重新打开",
  unavailable: "学习档案暂时不可用，请稍后重试",
} as const;

const en: CopyShape<typeof zh> = {
  notFound: "Not found",
  recordNotFound: "This item no longer exists",
  unknownAction: "Unsupported action",
  invalid: "The content isn't in the right format",
  empty: "Please fill this in",
  tooLong: "That's too long. Please shorten it",
  sensitive: "Please don't include phone numbers, emails, ID numbers, addresses or other personal details",
  invalidSubject: "That subject isn't valid",
  outOfRange: "That number is outside the allowed range",
  invalidDate: "That date isn't valid. Please use a date that exists",
  invalidTime: "That time isn't valid. Use a time from 00:00 to 23:59",
  invalidRepeat: "That repeat rule isn't valid",
  invalidCount: (max) => `You can add 1 to ${max} tasks at a time`,
  examLimit: (limit) => `You can have up to ${limit} upcoming exams. Please delete or finish some first`,
  taskLimit: (limit) => `You can have up to ${limit} open tasks. Please finish or delete some first`,
  staleRevision: "This was just changed somewhere else. Please refresh and try again",
  examMissing: "This exam no longer exists",
  editedByUser: "You filled these in yourself, so the AI won't change them",
  forbidden: "That change isn't allowed",
  portraitDisabled: "\"How your teacher sees you\" is turned off. Please turn it back on first",
  unavailable: "Your study profile is temporarily unavailable. Please try again later",
};

export const studentPlanServerText = defineCopy("server:studentPlan", { zh, en });
export const studentPlanServerCopy = serverCopy(studentPlanServerText);
