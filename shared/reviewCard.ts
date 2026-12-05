/** Host-independent presentation rules. No storage, DOM or model writes. */
export type ReviewCardPhase = "recalling" | "revealed" | "scored";
export type ReviewCardChoice = "know" | "again";
export type ReviewCardEvent = { type: "reveal" } | { type: "saved"; choice: ReviewCardChoice };

/** A saved result is accepted only after the student has revealed the answer. */
export function transitionReviewCard(phase: ReviewCardPhase, event: ReviewCardEvent): ReviewCardPhase {
  if (phase === "recalling" && event.type === "reveal") return "revealed";
  if (phase === "revealed" && event.type === "saved") return "scored";
  return phase;
}

/** "Know" asserts recall, not effortless recall; use the existing conservative grade. */
export function reviewCardQuality(choice: ReviewCardChoice): 3 | 0 {
  return choice === "know" ? 3 : 0;
}

export function reviewCardFields(card: { front?: unknown; back?: unknown }, phase: ReviewCardPhase) {
  return {
    front: typeof card.front === "string" ? card.front : "",
    back: phase === "recalling" ? "" : typeof card.back === "string" ? card.back : "",
    canReveal: phase === "recalling",
    canScore: phase === "revealed",
  };
}

export type ReviewCardReason =
  | { kind: "stuck"; text: string }
  | { kind: "break" }
  | { kind: "source"; title: string }
  | { kind: "overdue"; days: number }
  | { kind: "scheduled"; interval: number }
  | { kind: "new" };

/** Inputs must be facts from the current account, never inferred from card text. */
export type ReviewCardReasonFacts = {
  stuckText?: string;
  interrupted?: boolean;
  sourceTitle?: string;
  dueAt?: string;
  today?: string;
  interval?: number;
  reviewCount?: number;
};

function calendarDay(value: string | undefined): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(date) && new Date(date).toISOString().slice(0, 10) === value ? date / 86_400_000 : null;
}

/** Prefer grounded difficulty over scheduling; do not claim mastery or last-review time. */
export function selectReviewCardReason(facts: ReviewCardReasonFacts): ReviewCardReason {
  if (facts.stuckText?.trim()) return { kind: "stuck", text: facts.stuckText.trim() };
  if (facts.interrupted === true) return { kind: "break" };
  if (facts.sourceTitle?.trim()) return { kind: "source", title: facts.sourceTitle.trim() };
  const due = calendarDay(facts.dueAt), today = calendarDay(facts.today);
  if (due !== null && today !== null && today > due) return { kind: "overdue", days: today - due };
  if (!facts.reviewCount || facts.reviewCount < 0) return { kind: "new" };
  return { kind: "scheduled", interval: Number.isFinite(facts.interval) ? Math.max(0, Math.floor(facts.interval!)) : 0 };
}

/** Horizontal deliberate touch/pen swipes only; vertical reading remains native. */
export function reviewCardSwipe(dx: number, dy: number, elapsedMs: number): ReviewCardChoice | null {
  if (![dx, dy, elapsedMs].every(Number.isFinite) || elapsedMs < 0 || elapsedMs > 1000) return null;
  if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.8) return null;
  return dx > 0 ? "know" : "again";
}
