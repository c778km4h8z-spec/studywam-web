import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  introLabel: "StudyWAM 介绍", slogan: "不给答案，\n只问下一步", features: [
    { title: "苏格拉底式问答", description: "拍下或输入题目，老师一步一步问你，陪你自己想出来" },
    { title: "队友", description: "和 AI 同学一起讨论；你讲给他们听，他们出错时由你来纠正" },
    { title: "记得你", description: "老师和队友记得你在哪里卡过，下次从那里接着帮你" },
    { title: "书架和我来讲", description: "错题和卡片按时回来复习；你讲一遍，AI 找出漏掉的那一步" },
  ],
  finished: (subject: string) => `${subject} · 本题已结束`, duration: (value: string) => `学习用时 ${value}`, reflectionTitle: "回看这一次的思路", nodesLabel: "本次回答记录，可左右滚动查看",
  gotIt: "想通了", stuck: "想岔了", pending: "待确认", step: (n: number, label: string) => `第 ${n} 轮 · ${label}`,
  summary: (turns: number, correct: number, stuck: number) => [turns ? `回答了 ${turns} 轮` : "这次还没有留下回答", correct ? `${correct} 处想通了` : "", stuck ? `${stuck} 处想岔了` : ""].filter(Boolean).join(" · "),
  stuckLead: "这次可能在这里想岔了：", continueHint: "还想再想一想？可以接着刚才的对话。", showQuestion: "查看这道题", saving: "正在保存…", continue: "继续这道题", explain: "我来讲", next: "换一题 →",
  batchTitle: "查找错题", batchLabel: "批量找错题结果", batchMeta: (subject: string, n: number) => `${subject ? `${subject} · ` : ""}作业照片 ${n} 张`, back: "返回做题", photos: "作业照片", retake: "重新拍一张", issue: (n: number, image: number | null, count: number) => `${count > 1 && image ? `第 ${image} 张 · ` : ""}第 ${n} 题`, done: "✓ 已讲",
  issueAria: (n: number, image: number | null, count: number, label: string, done: boolean) => `${count > 1 && image ? `第 ${image} 张图片，` : ""}第 ${n} 题，${label}${done ? "，已讲" : ""}`,
  parseFailed: "这次没有识别出题号，请重新拍照再试", allClear: "这一页看起来都做对了", incomplete: "部分内容看不清，请重新拍清楚后再试", found: (n: number) => `找到 ${n} 处可能有问题的地方`, choose: "点一道，接着讲", uncertain: (n: number) => `${n} 道题没能完全看清，判断仅供参考`, uncertainHint: "这些题可能其实是对的。你自己核对一下，或者重新拍清楚再检查一次。", unreadable: (n: number) => `${n} 道题没能看清`, checkAgain: "你自己核对一下，或者重新拍清楚再检查一次。", remainder: "其余题目看起来没问题", unfinished: "还有部分内容没有检查完整，请重新拍清楚后再试", recorded: "已记录", correctFeedback: "都没错，是我做对了",
} as const;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const en: CopyShape<typeof zh> = {
  introLabel: "About StudyWAM", slogan: "No answers,\njust the next step", features: [
    { title: "Socratic questions", description: "Snap or type a question. The teacher asks you one step at a time, so you work it out yourself" },
    { title: "Teammates", description: "Discuss with AI classmates. Explain it to them, and set them straight when they slip" },
    { title: "Remembers you", description: "The teacher and teammates remember where you got stuck and pick up from there" },
    { title: "Shelf and let me explain", description: "Mistakes and cards come back for review. Explain a solution, and the AI finds the step you missed" },
  ],
  finished: (subject) => `${subject} · Question finished`, duration: (value) => `Time spent ${value}`, reflectionTitle: "Look back at your thinking", nodesLabel: "Your answers this time. Scroll sideways to see all",
  gotIt: "Got it", stuck: "Off track", pending: "To confirm", step: (n, label) => `Round ${n} · ${label}`,
  summary: (turns, correct, stuck) => [turns ? `Answered ${plural(turns, "round", "rounds")}` : "No answers yet this time", correct ? `${correct} got right` : "", stuck ? `${stuck} went off track` : ""].filter(Boolean).join(" · "),
  stuckLead: "This may be where it went off track:", continueHint: "Want to think about it some more? You can pick up the conversation.", showQuestion: "Show the question", saving: "Saving…", continue: "Keep going", explain: "Let me explain", next: "Next question →",
  batchTitle: "Find mistakes", batchLabel: "Mistake check results", batchMeta: (subject, n) => `${subject ? `${subject} · ` : ""}${plural(n, "homework photo", "homework photos")}`, back: "Back to solving", photos: "Homework photos", retake: "Retake photo", issue: (n, image, count) => `${count > 1 && image ? `Photo ${image} · ` : ""}Question ${n}`, done: "✓ Explained",
  issueAria: (n, image, count, label, done) => `${count > 1 && image ? `Photo ${image}, ` : ""}question ${n}, ${label}${done ? ", explained" : ""}`,
  parseFailed: "Couldn't find question numbers this time. Please take the photo again", allClear: "Everything on this page looks right", incomplete: "Some parts are hard to read. Please take a clearer photo and try again", found: (n) => `Found ${plural(n, "possible problem", "possible problems")}`, choose: "Tap one and we'll go through it", uncertain: (n) => `Couldn't fully read ${plural(n, "question", "questions")}; treat the result as a guide only`, uncertainHint: "These may actually be right. Check them yourself, or take a clearer photo and check again.", unreadable: (n) => `Couldn't read ${plural(n, "question", "questions")}`, checkAgain: "Check them yourself, or take a clearer photo and check again.", remainder: "The other questions look fine", unfinished: "Some parts weren't fully checked. Please take a clearer photo and try again", recorded: "Recorded", correctFeedback: "It was right, I got it correct",
};

export const paperCompletionCopy = pickCopy("paperCompletion", { zh, en });
