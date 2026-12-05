import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  title: "从自己的思路开始",
  accountTitle: "帮助与引导",
  help: "帮助中心",
  reopen: "重新看引导",
  progress: (step: number, total: number) => `第 ${step} / ${total} 步`,
  skip: "跳过引导",
  previous: "上一步",
  next: "下一步",
  finish: "完成引导",
  dismissNotice: "关闭保存提示",
  dismissIcon: "×",
  readFailed: "这台设备上的引导记录暂时读不出来。可以继续或跳过，不影响你的学习记录。",
  corrupt: "这台设备上的引导记录格式有误。可以重新看或跳过，不影响你的学习记录。",
  saveFailed: "引导已关闭，但这台设备没能保存你的选择。刷新后可能会再次出现；学习记录不受影响。",
  localNote: "是否看过引导按账号保存在这台设备，换设备后可能会再次出现。",
  steps: [
    {
      title: "做题方法",
      body: "发来题目和你的尝试。做题默认围绕你的思路，一步步提问和给提示，重点是帮助你自己推出来，而不是一次摊开完整答案。",
      note: "不必先写出正确答案，把不确定的地方也说出来。",
    },
    {
      title: "老师是谁",
      body: "主页最上面就是老师；做题、讲题和队友群里遇到的是同一位 AI 老师，共用老师人设与学习记忆。老师会参考你已选的学习阶段，陪你从自己的思路继续想。",
      note: "老师也可能出错，请核对讲解。",
    },
    {
      title: "队友是什么",
      body: "队友是陪你练习的 AI 同学，不是老师。Free（免费）可添加一位队友，和 TA 一对一聊天；Pro 可以添加多位队友，和他们群聊。",
      note: "完成引导后，到「主页」添加第一位队友。",
    },
    {
      title: "开做",
      body: "在「主页」的老师对话里输入题目、上传清楚的图片，或写出你卡住的一步。可以先只发你已经想到的部分。",
      note: "完成后回到当前页面，正在做的题目保留；以后可在「我的」重开引导。老师会慢慢记住你的学习情况，可在「我的」→「AI 记住的内容」查看。",
    },
  ],
} as const;

const en: CopyShape<typeof zh> = {
  title: "Start with your own thinking",
  accountTitle: "Help and guide",
  help: "Help center",
  reopen: "See the guide again",
  progress: (step, total) => `Step ${step} of ${total}`,
  skip: "Skip guide",
  previous: "Back",
  next: "Next",
  finish: "Finish guide",
  dismissNotice: "Dismiss saving notice",
  dismissIcon: "×",
  readFailed: "The guide record on this device could not be read. Continue or skip; your study records are unaffected.",
  corrupt: "The guide record on this device has an invalid format. Read it again or skip; your study records are unaffected.",
  saveFailed: "The guide is closed, but this device could not save your choice. It may appear again after a refresh; your study records are unaffected.",
  localNote: "Guide preferences are saved per account on this device. The guide may appear again on another device.",
  steps: [
    {
      title: "How to solve",
      body: "Send the question and your attempt. By default, the teacher asks questions and gives hints step by step around your thinking, aiming to help you work it out rather than laying out the full answer at once.",
      note: "You do not need a correct answer to start. Say what you are unsure about too.",
    },
    {
      title: "Who is the teacher?",
      body: "Home is where you find the teacher, at the top of the list. Solving, explaining and teammate groups use the same AI teacher, with a shared persona and learning memories. The teacher refers to the learning stage you selected and helps you work from your own thinking.",
      note: "The teacher can still make mistakes, so check explanations.",
    },
    {
      title: "What are teammates?",
      body: "Teammates are AI classmates who practice with you, not teachers. On Free, add one teammate for a one-to-one chat. Pro lets you add more teammates and chat with them as a group.",
      note: "After the guide, go to Home to add your first classmate.",
    },
    {
      title: "Get started",
      body: "On Home, in the teacher conversation, type a question, upload a clear image, or describe the step that has you stuck. You can start with only what you have worked out so far.",
      note: "Finishing returns you to the current page and keeps your question. You can reopen this guide in My account. The teacher gradually remembers how you learn; see My account → What AI remembers.",
    },
  ],
};

export const onboardingCopy = pickCopy("onboarding", { zh, en });
