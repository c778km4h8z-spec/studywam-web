import { searchCopy } from "../copy/search.ts";
import { statusCopy } from "../copy/status.ts";
import { memoryCopy } from "../copy/memory.ts";
import { teacherToolsCopy } from "../copy/teacherTools.ts";
import { teacherToolKindOfPhase } from "../teacherTools/teacherTurn.ts";

// 用户可见的等待阶段：文案只描述请求链路里实际能观察到的工作，
// 不宣称暴露模型的私有思维过程。
//
// 每个阶段给若干条**同义**说法，一次等待里随机取一条、固定用到底：
// 阶段仍然由真实进度决定（诚实），换阶段时才会换成对应阶段的说法。
// 每个数组的第一条是最中性的说法，也是所有默认回退用的那条。
//
// 不写自嘲式的故障玩笑（"宕机中""摆烂中"这类）：这是付费产品，用户里有家长，
// 看到疑似故障的文案会当成真的故障去投诉，而不是会心一笑。
export type StatusPool = "solve" | "explain" | "batchCheck" | "chat" | "boot";
export type StatusPhase = string;

type PhaseMap = Record<string, readonly string[]>;

function freezePool(pool: Readonly<Record<string, readonly string[]>>): PhaseMap {
  return Object.freeze(Object.fromEntries(Object.entries(pool).map(([phase, list]) => [phase, Object.freeze([...list])])));
}

// 文案在 src/copy/status.ts（中英两份）；这里只负责冻结和按阶段取用。
export const STATUS_PHASE_PHRASES: Record<StatusPool, PhaseMap> = Object.freeze({
  solve: freezePool(statusCopy.phases.solve),
  explain: freezePool(statusCopy.phases.explain),
  batchCheck: freezePool(statusCopy.phases.batchCheck),
  chat: freezePool(statusCopy.phases.chat),
  boot: freezePool(statusCopy.phases.boot),
});

export const INITIAL_STATUS_PHRASE = statusCopy.initial;

/*
 * 「轮到学生」时的等待短语（V2 定稿）。
 *
 * 注意它和上面的池子**不是一回事**：那些描述我们正在做什么，这一组只是
 * 安静地告诉学生"不着急，在等你" —— V2 画面里 open 节点下方写的就是这两句。
 * 这一组必须**立刻**显示：学生看不到任何反馈时会以为没发出去。
 */
export const AWAITING_STUDENT_PHRASES = Object.freeze({
  day: statusCopy.awaitingDay,
  night: statusCopy.awaitingNight,
});

/** 按当前是白天/夜间取「等你」短语。theme 传 "day" | "night"。 */
export function awaitingStudentPhrase(theme: string = "day"): string {
  return theme === "night" ? AWAITING_STUDENT_PHRASES.night : AWAITING_STUDENT_PHRASES.day;
}

/** 一次等待挑一个说法编号，整轮请求固定用它，不随渲染跳字。 */
export function pickStatusVariant(): number {
  return Math.floor(Math.random() * 1000);
}

/** 短词每隔多久换一个。 */
export const SHORT_WORD_INTERVAL_MS = 3500;
/** 等待超过这么久，在短词后面加计时。 */
export const ELAPSED_AFTER_SECONDS = 8;

/** 有短词轮换的池：老师的做题、聊天和讲题检查。批量检查、启动页保留原来的阶段说法。 */
const SHORT_WORD_POOLS = new Set<string>(["solve", "explain", "chat"]);

/**
 * 这个阶段没有「确定的事」可说，用短词表轮换。
 * 确定的事：画图、衔接上一条、识别题目目录、本条消息带图读图、查资料、翻记忆、老师在用工具。
 */
export function usesShortWords(pool: string, phase: string): boolean {
  if (!SHORT_WORD_POOLS.has(pool)) return false;
  if (phase === "searching" || phase === "recalling" || teacherToolKindOfPhase(phase) !== null) return false;
  const known = STATUS_PHASE_PHRASES[pool as StatusPool]?.[phase];
  return !known;
}

/** 下一个短词：不和当前这个重复。 */
export function nextShortWord(words: readonly string[], current: string, random: () => number = Math.random): string {
  const choices = words.filter(word => word !== current);
  const pool = choices.length ? choices : words;
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))] ?? current;
}

/** 本条（最后一条用户）消息是否带图。按这一条判断，不按整段对话。 */
export function latestUserMessageHasImages(messages: ReadonlyArray<{ role?: unknown; content?: unknown }>): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    return Array.isArray(message.content)
      && message.content.some((block: { type?: string } | null) => block?.type === "image");
  }
  return false;
}

/** 这些阶段是一件具体的事正在发生（查资料、翻记忆、老师在用工具）：马上显示，不等首句延迟。 */
export function isImmediateStatusPhase(phase: string): boolean {
  return phase === "searching" || phase === "recalling" || teacherToolKindOfPhase(phase) !== null;
}

export function statusPhrasesFor(pool: string, phase: string = "reasoning"): string[] {
  if (phase === "searching") return [searchCopy.searching];
  if (phase === "recalling") return [memoryCopy.recalling];
  const teacherKind = teacherToolKindOfPhase(phase);
  if (teacherKind) return [teacherToolsCopy.status[teacherKind]];
  if (usesShortWords(pool, phase)) return [...statusCopy.shortWords];
  const phasePhrases = STATUS_PHASE_PHRASES[pool as StatusPool] || STATUS_PHASE_PHRASES.solve;
  const list =
    phasePhrases[phase] || phasePhrases.reasoning || Object.values(phasePhrases)[0];
  return Array.isArray(list) && list.length > 0 ? list : [INITIAL_STATUS_PHRASE];
}

export function statusPhraseFor(pool: string, phase: string = "reasoning", variant: number = 0): string {
  const list = statusPhrasesFor(pool, phase);
  const index = Number.isInteger(variant) && variant >= 0 ? variant % list.length : 0;
  return list[index];
}

// 后台任务的可观测进度（provider 侧状态）。来自网络流，调用方按 unknown 传入，
// 这里只做字符串判别，不做运行时形状校验。
export function phaseForStudyProgress(
  progress: unknown,
  { hasImages = false }: { hasImages?: boolean } = {},
): string {
  switch (progress) {
    case "waiting_for_previous":
      return "waiting_for_previous";
    case "submitting":
    case "queued":
      return hasImages ? "reading" : "preparing";
    case "running":
      return "reasoning";
    case "needs_reconcile":
      return "finalizing";
    case "succeeded":
      return "composing";
    case "failed":
      return "finalizing";
    default:
      return hasImages ? "reading" : "reasoning";
  }
}

// 批量检查任务的服务端快照（只读告警关心的几个字段）。
export interface BatchCheckStatusSnapshot {
  status?: string | null;
  providerStartedAt?: string | null;
  providerCompletedAt?: string | null;
}

/**
 * 把批量检查的状态和服务端时间戳转换成页面阶段。
 * provider 时间戳是当前后端持久化的唯一细粒度信号。
 */
export function phaseForBatchCheckStatus(status: BatchCheckStatusSnapshot | null | undefined): string {
  if (!status || typeof status !== "object") return "preparing";

  if (status.status === "queued") return "queued";
  if (status.status === "running") {
    if (!status.providerStartedAt) return "reading";
    if (!status.providerCompletedAt) return "checking";
    return "finalizing";
  }
  if (
    status.status === "succeeded"
    || status.status === "failed"
    || status.status === "needs_reconcile"
  ) {
    return "finalizing";
  }

  return "preparing";
}

/** 启动画面在减少动效偏好下不延迟，避免视线被等待状态额外牵引。 */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
