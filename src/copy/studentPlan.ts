import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";
const zh = {
  title: "学习档案", hint: "只填写你愿意提供的学习信息，以后可随时在「我的 → 设置 → 学习档案」修改。请勿填写姓名、联系方式或身份证件。",
  subjectsLabel: "你正在学哪些科目？",
  subjects: { chinese: "语文", math: "数学", english: "英语", physics: "物理", chemistry: "化学", biology: "生物", history: "历史", geography: "地理", politics: "政治", science: "科学", other: "其他" },
  weeklyOption: (minutes: string) => `${minutes} 分钟 / 周`,
  gradeYear: "年级（学段内第几年）", choose: "暂不填写", region: "地区", weeklyMinutes: "每周学习分钟数", goal: "学习目标", worrySubject: "最担心的科目", worryNote: "担心的原因", portrait: "老师对你的了解", portraitDisabled: "关闭学习画像", clearPortrait: "清空并关闭画像", textbook: (subject: string) => `${subject}教材版本`,
  save: "保存档案", saving: "保存中…", saved: "档案已保存", loading: "正在读取学习档案…", retry: "刷新后重试", refresh: "刷新档案", requestFailed: "学习档案暂时不可用，请重试。", badResponse: "学习档案返回格式异常，请重试。", invalid: "请检查填写内容、长度和日期；不要填写个人敏感信息。", signIn: "登录后可编辑学习档案。",
  unavailable: "学习计划暂时没读到",
  limits: (exams: string, tasks: string, perAdd: string, retention: string, examWindow: string, taskWindow: string) => `上限：${exams} 场待考考试、${tasks} 项待办，每次最多 ${perAdd} 项。完成任务保留 ${retention} 天；展示最近 ${examWindow} 天的已完成考试及 ${taskWindow} 天的已关闭任务。`,
} as const;
const en: CopyShape<typeof zh> = {
  title: "Learning profile", hint: "Share only the learning details you want to provide. You can edit them anytime under Me → Settings → Learning profile. Do not enter names, contact details or identity documents.",
  subjectsLabel: "Which subjects are you studying?",
  subjects: { chinese: "Chinese", math: "Math", english: "English", physics: "Physics", chemistry: "Chemistry", biology: "Biology", history: "History", geography: "Geography", politics: "Politics", science: "Science", other: "Other" },
  weeklyOption: minutes => `${minutes} minutes per week`,
  gradeYear: "Year within your school stage", choose: "Leave blank", region: "Region", weeklyMinutes: "Weekly study time in minutes", goal: "Learning goal", worrySubject: "Subject you worry about most", worryNote: "What worries you", portrait: "What your teacher knows about you", portraitDisabled: "Disable learning portrait", clearPortrait: "Clear and disable portrait", textbook: subject => `${subject} textbook edition`,
  save: "Save profile", saving: "Saving…", saved: "Profile saved", loading: "Loading learning profile…", retry: "Refresh and retry", refresh: "Refresh profile", requestFailed: "Learning profile is unavailable. Please try again.", badResponse: "Unexpected learning profile response. Please try again.", invalid: "Check your entries, lengths and dates; do not enter sensitive personal information.", signIn: "Sign in to edit your learning profile.",
  unavailable: "Your study plan didn't load",
  limits: (exams, tasks, perAdd, retention, examWindow, taskWindow) => `Limits: ${exams} upcoming exams and ${tasks} open tasks, adding up to ${perAdd} at once. Closed tasks are kept for ${retention} days; completed exams from the last ${examWindow} days and closed tasks from the last ${taskWindow} days are shown.`,
};
export const studentPlanCopy = pickCopy("studentPlan", { zh, en });
