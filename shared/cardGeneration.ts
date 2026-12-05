export const MAX_GENERATED_CARDS = 10;
export const MAX_CARD_SOURCES = 5;
export const MAX_CARD_IMAGES = 4;
/** Keep the temporary generated-card shelf bounded per account. */
export const CARD_GENERATED_CARD_LIMIT = 20;
/** One successful request costs the same whether it returns 1 or 10 cards. */
export const CARD_CREDIT_COST = 3;

// 学科白名单只放在这里，客户端和函数都从这里读。
// 「其他」已经是一门正式学科（做题、查找错题都有），所以卡片也必须收它——
// 之前客户端的下拉里就有「其他」，服务端却写死了四科，选了会 400。
export const CARD_SUBJECTS = ["数学", "物理", "化学", "生物", "其他"] as const;
export type GeneratedCard = { front: string; back: string; generatedId?: string };

/**
 * The generated-card shelf is independent from the saved local flashcards.
 * This key lets the server and client delete/regenerate one card without
 * treating the whole generation batch as the unit of management.
 */
export function generatedCardKey(
  jobId: string,
  index: number,
  card: Partial<GeneratedCard> & { generatedId?: string } = {},
): string {
  const explicit = typeof card.generatedId === "string" ? card.generatedId.trim() : "";
  return explicit || `${String(jobId || "").trim()}:${index}`;
}
export function parseGeneratedCards(
  text: string,
  limit: number,
): { cards: GeneratedCard[]; note: string } {
  const value = JSON.parse(text);
  if (
    !value ||
    !Array.isArray(value.cards) ||
    value.cards.length > limit ||
    typeof value.note !== "string" ||
    value.note.length > 1000
  )
    throw new Error("卡片结果格式不完整，请重试；本次不扣量");
  const seen = new Set<string>();
  const cards = value.cards.map((card: unknown) => {
    const c = card as GeneratedCard;
    if (
      !c ||
      typeof c.front !== "string" ||
      typeof c.back !== "string" ||
      !c.front.trim() ||
      !c.back.trim() ||
      c.front.length > 1000 ||
      c.back.length > 3000
    )
      throw new Error("卡片内容不完整，请重试；本次不扣量");
    const front = c.front.trim(),
      back = c.back.trim();
    if (seen.has(front)) throw new Error("卡片内容重复，请重试；本次不扣量");
    seen.add(front);
    return { front, back };
  });
  return { cards, note: value.note.trim() };
}
// 复习日按设备本地日历算（与 src/study/dates.ts 一致）；直接截 UTC 时间戳的前 10 位，东八区 0–8 点生成的卡会早一天到期。
function localCalendarDate(value: string): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return String(value).slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

export function materializeCards(job: {
  id: string;
  cards: GeneratedCard[];
  subject: string;
  chapter: string;
  created_at: string;
}) {
  const date = localCalendarDate(job.created_at);
  return job.cards.map((card, index) => {
    const content = { ...card };
    delete content.generatedId;
    return {
      ...content,
      id: `ai-card-${job.id}-${index}`,
      subject: job.subject,
      chapter: job.chapter || "其他",
      dateAdded: date,
      updatedAt: job.created_at,
      nextReview: date,
      easiness: 2.5,
      repetition: 0,
      interval: 0,
      status: "active",
      reviewCount: 0,
    };
  });
}
