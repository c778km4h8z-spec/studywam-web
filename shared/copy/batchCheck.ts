import { copyFor, defineCopy, displayLocale, serverCopy, type CopyShape, type Locale } from "../i18n.ts";

/** 批量找错题结果里由代码写出的文字（错误类型标签、汇总行），以及「看起来做对了」的固定回复。 */
const zh = {
  errorTypes: {
    calculation: "可能是计算错误",
    concept: "可能是概念或方法有误",
    incomplete: "可能是步骤不完整",
    unit_format: "可能是单位或格式问题",
    other: "可能有问题",
  },
  unreadableDefault: "图片质量不足，无法可靠判断这道题，请重新拍清楚后再试",
  allClear: "这一页看起来都做对了",
  imagePrefix: (index: number) => `第 ${index} 张 · `,
  issueLine: (prefix: string, number: string, label: string) => `${prefix}第 ${number} 题 ${label}`,
  unreadableLine: (prefix: string, number: string, message: string) => `${prefix}第 ${number} 题 无法完成检查：${message}`,
  restLooksFine: "其余题目看起来没问题",
  incomplete: "还有部分内容没有检查完整，请重新拍清楚后再试",
  correctAnswerClarification: "这道题你看起来做对了，是还有哪里想知道/不确定的吗？",
  jevIssueTranscript: (number: number) => `第 ${number} 题（以原图为准）`,
} as const;

const en: CopyShape<typeof zh> = {
  errorTypes: {
    calculation: "Possibly a calculation error",
    concept: "Possibly a concept or method mistake",
    incomplete: "Possibly missing steps",
    unit_format: "Possibly a unit or format issue",
    other: "Possibly a problem",
  },
  unreadableDefault: "The image isn't clear enough to judge this question reliably. Please retake it and try again",
  allClear: "Everything on this page looks right",
  imagePrefix: (index) => `Image ${index} · `,
  issueLine: (prefix, number, label) => `${prefix}Question ${number}: ${label}`,
  unreadableLine: (prefix, number, message) => `${prefix}Question ${number} couldn't be checked: ${message}`,
  restLooksFine: "The rest look fine",
  incomplete: "Some of it wasn't fully checked. Please retake the photos and try again",
  correctAnswerClarification: "Looks like you got this one right. Is there anything you'd still like to know or aren't sure about?",
  jevIssueTranscript: (number: number) => `Question ${number} (use the original photo)`,
};

export const batchCheckText = defineCopy("server:batchCheck", { zh, en });
// 登记进服务端中英对照：存进任务结果、经接口返回的这些文字也会按请求语言替换。
serverCopy(batchCheckText);

export function batchCheckCopy(locale: Locale = displayLocale()) {
  return copyFor(batchCheckText, locale);
}
