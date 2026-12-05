import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/**
 * 等待短语（src/ui/statusPhrases.ts 的文案部分）。
 * 规则见那边的注释：只描述请求链路里实际能观察到的工作；每个阶段给同义说法；每组第一条最中性；
 * 不写自嘲式的故障玩笑。两种语言每个阶段的条数必须一致（按编号随机取用）；shortWords 例外，见下。
 */
const zh = {
  phases: {
  // 引导做题 / 讲题检查 / 综合聊天：只保留「确定在发生的事」。
  // 其余等待（整理、推理、组织、收尾）不再按猜测挑说法，统一用下面的 shortWords 轮换；
  // 老师自己说的话由服务端推理摘要经 status 事件送来（开关默认关）。
  solve: {
    drawing: ["画图…"],
    waiting_for_previous: ["正在衔接上一条回答，完成后自动发送…"],
    discovering: ["正在识别题目目录…"],
    reading: ["正在读你发的图…"],
  },
  explain: {
    drawing: ["画图…"],
    waiting_for_previous: ["正在衔接上一条回答，完成后自动发送…"],
    reading: ["正在读你发的图…"],
  },
  // 查找错题：读整页作业照片，挑出错的那几道。
  batchCheck: {
    preparing: [
      "正在整理这次检查…",
      "让我数一数一共有几道…",
      "正在按题号排队…",
    ],
    queued: ["题目已收到，正在排队处理…"],
    reading: [
      "正在读整页作业…",
      "让我辨认字迹…",
      "正在把糊掉的地方多看两眼…",
      "正在通篇扫一遍…",
      "让我确认不是我眼花…",
    ],
    checking: [
      "正在逐题核对对错…",
      "让我逐题过一遍…",
      "正在一题一题地比对…",
      "正在看这道到底错在哪一步…",
      "让我把对的先放一边…",
      "仔细辨别中…",
      "正在分清楚对错…",
      "让我反复端详这一处…",
    ],
    composing: [
      "正在整理检查清单…",
      "让我圈出可疑的地方…",
      "正在挑出真正值得记下来的…",
      "正在分辨哪些是同一个毛病…",
    ],
    finalizing: [
      "正在检查清单是否完整…",
      "正在核对每道题的落点…",
    ],
  },
  chat: {
    drawing: ["画图…"],
    waiting_for_previous: ["正在衔接上一条回答，完成后自动发送…"],
    reading: ["正在读你发的图…"],
  },
  boot: {
    preparing: [
      "正在打开学习空间…",
      "正在翻开你的书本…",
      "正在把桌上的题摊开…",
      "正在找回你的书签…",
    ],
    loading: [
      "正在准备学习内容…",
      "正在把上次的进度接回来…",
      "正在盘点今天该复习什么…",
    ],
  },
},
  initial: "思考中",
  // 等待时的「短词」（参照 Claude 的 Pondering / Honing）：只说在动脑，不暗示具体动作，所以不会对不上。
  // 中英分开写、不互相翻译，条数也不要求一致，因此 test/i18n-copy.test.ts 对这一个数组不比较条数
  // （只检查每条非空、英文不含中文）；其他文案的条数检查不变。每种语言至少 10 条。
  shortWords: ["打磨中", "琢磨中", "推敲中", "斟酌中", "掂量中", "盘算中", "酝酿中", "找思路中", "理一理…", "想一想…", "捋一捋…"],
  awaitingDay: "正在等你 · 不着急",
  awaitingNight: "夜深了 · 慢慢来",
  discoveringLead: "正在识别题目目录…",
} as const;

const en: CopyShape<typeof zh> = {
  phases: {
    solve: {
      drawing: ["Drawing…"],
      waiting_for_previous: ["Finishing the previous reply first; this will send automatically…"],
      discovering: ["Finding the questions on the page…"],
      reading: ["Reading the picture you sent…"],
    },
    explain: {
      drawing: ["Drawing…"],
      waiting_for_previous: ["Finishing the previous reply first; this will send automatically…"],
      reading: ["Reading the picture you sent…"],
    },
    batchCheck: {
      preparing: ["Setting up this check…", "Counting how many questions there are…", "Lining them up by number…"],
      queued: ["Got the questions. Waiting in line…"],
      reading: ["Reading the whole page…", "Making out the handwriting…", "Taking a second look at the blurry parts…", "Scanning the whole page…", "Making sure my eyes aren’t playing tricks…"],
      checking: ["Checking each question…", "Going through them one by one…", "Comparing them one at a time…", "Finding the exact step that went wrong…", "Setting the right ones aside…", "Looking carefully…", "Sorting right from wrong…", "Looking at this spot again…"],
      composing: ["Putting the checklist together…", "Circling the suspicious spots…", "Picking what’s really worth saving…", "Spotting which ones share the same slip…"],
      finalizing: ["Checking the list is complete…", "Checking where each question lands…"],
    },
    chat: {
      drawing: ["Drawing…"],
      waiting_for_previous: ["Finishing the previous reply first; this will send automatically…"],
      reading: ["Reading the picture you sent…"],
    },
    boot: {
      preparing: ["Opening your study space…", "Opening your books…", "Spreading out today’s questions…", "Finding your bookmarks…"],
      loading: ["Getting your study material ready…", "Picking up where you left off…", "Checking what’s due today…"],
    },
  },
  initial: "Thinking",
  shortWords: ["Pondering", "Mulling", "Considering", "Untangling", "Weighing", "Piecing together", "Sketching", "Crystallizing", "Honing", "Distilling", "Puzzling", "Tinkering"],
  awaitingDay: "Waiting for you · no rush",
  awaitingNight: "It’s late · take your time",
  discoveringLead: "Finding the questions on the page…",
};

export const statusCopy = pickCopy("status", { zh, en });
