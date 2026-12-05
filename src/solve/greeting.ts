import { greetingCopy } from "../copy/greeting.ts";

// 问候语按"场景"分池：做题页和聊天页是两个不同的去处，同一批句子放两边，
// 总有一边显得答非所问。
//
// 做题池里刻意不留"先看哪道题""今天从哪一道开始"这类句子：用户刚打开应用、
// 什么都还没给的时候，被追问"哪一道"，是在替他假设有一叠作业等着挑，
// 而不是在邀请他开始。
export const SOLVE_GREETING_PERIODS = [
  { id: "late-night", startHour: 0, endHour: 6, phrases: greetingCopy.solve["late-night"] },
  { id: "early-morning", startHour: 6, endHour: 9, phrases: greetingCopy.solve["early-morning"] },
  { id: "morning", startHour: 9, endHour: 12, phrases: greetingCopy.solve["morning"] },
  { id: "noon", startHour: 12, endHour: 14, phrases: greetingCopy.solve["noon"] },
  { id: "afternoon", startHour: 14, endHour: 18, phrases: greetingCopy.solve["afternoon"] },
  { id: "evening", startHour: 18, endHour: 22, phrases: greetingCopy.solve["evening"] },
  { id: "night", startHour: 22, endHour: 24, phrases: greetingCopy.solve["night"] },
] as const;

// 聊天池：不提"题"，不预设有作业，也不催促。这里的成功标准是"聊得下去"，
// 所以句子要留出话头，而不是等一个答案。
export const CHAT_GREETING_PERIODS = [
  { id: "late-night", startHour: 0, endHour: 6, phrases: greetingCopy.chat["late-night"] },
  { id: "early-morning", startHour: 6, endHour: 9, phrases: greetingCopy.chat["early-morning"] },
  { id: "morning", startHour: 9, endHour: 12, phrases: greetingCopy.chat["morning"] },
  { id: "noon", startHour: 12, endHour: 14, phrases: greetingCopy.chat["noon"] },
  { id: "afternoon", startHour: 14, endHour: 18, phrases: greetingCopy.chat["afternoon"] },
  { id: "evening", startHour: 18, endHour: 22, phrases: greetingCopy.chat["evening"] },
  { id: "night", startHour: 22, endHour: 24, phrases: greetingCopy.chat["night"] },
] as const;

export const GREETING_SCENES = {
  solve: SOLVE_GREETING_PERIODS,
  chat: CHAT_GREETING_PERIODS,
} as const;

export type GreetingScene = keyof typeof GREETING_SCENES;

// 兼容原有引用：不带场景时就是做题池。
export const GREETING_PERIODS = SOLVE_GREETING_PERIODS;

export type GreetingPeriodId = (typeof SOLVE_GREETING_PERIODS)[number]["id"];

export type GreetingChoice = {
  periodId: GreetingPeriodId;
  phraseIndex: number;
  text: string;
};

type SessionStorageLike = Pick<Storage, "getItem" | "setItem">;

type SessionGreetingOptions = {
  date?: Date;
  storage?: SessionStorageLike | null;
  scope?: string;
  scene?: GreetingScene;
  random?: () => number;
};

const GREETING_STORAGE_PREFIX = "studywam:solve-greeting:v1";

function periodsFor(scene: GreetingScene) {
  return GREETING_SCENES[scene] ?? SOLVE_GREETING_PERIODS;
}

export function greetingPeriodAt(date: Date, scene: GreetingScene = "solve") {
  const periods = periodsFor(scene);
  const hour = date.getHours();
  return periods.find((period) => hour >= period.startHour && hour < period.endHour)
    ?? periods[0];
}

function localDateRotation(date: Date): number {
  return (date.getFullYear() * 372) + (date.getMonth() * 31) + date.getDate();
}

function choiceFromStored(value: string | null, scene: GreetingScene): GreetingChoice | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as { periodId?: string; phraseIndex?: number };
    const period = periodsFor(scene).find((item) => item.id === parsed.periodId);
    if (!period || !Number.isInteger(parsed.phraseIndex)) return null;
    const phraseIndex = Number(parsed.phraseIndex);
    const text = period.phrases[phraseIndex];
    if (!text) return null;
    return { periodId: period.id, phraseIndex, text };
  } catch {
    return null;
  }
}

export function getSessionGreeting({
  date = new Date(),
  storage = typeof window === "undefined" ? null : window.sessionStorage,
  scope = "anonymous",
  scene = "solve",
  random = Math.random,
}: SessionGreetingOptions = {}): GreetingChoice {
  // 两个场景各存各的：做题页固定一句、聊天页固定另一句，互不覆盖。
  const storageKey = `${GREETING_STORAGE_PREFIX}:${scene}:${scope}`;
  try {
    const stored = choiceFromStored(storage?.getItem(storageKey) ?? null, scene);
    if (stored) return stored;
  } catch {
    // 浏览器禁用 sessionStorage 时仍可在当前 React 会话内保持同一句。
  }

  const period = greetingPeriodAt(date, scene);
  const boundedRandom = Math.min(0.999999, Math.max(0, Number(random()) || 0));
  const phraseIndex = (
    localDateRotation(date) + Math.floor(boundedRandom * period.phrases.length)
  ) % period.phrases.length;
  const choice: GreetingChoice = {
    periodId: period.id,
    phraseIndex,
    text: period.phrases[phraseIndex],
  };

  try {
    storage?.setItem(storageKey, JSON.stringify({ periodId: choice.periodId, phraseIndex }));
  } catch {
    // React 会保留本次选择；无需让存储限制影响做题入口。
  }
  return choice;
}
