import type { StatusPool } from "./statusPhrases.ts";

/** "chat": someone in a chat is thinking or writing (teammates); a calm wave with rests, not a loader. */
export type BounceMotion = "read" | "orbit" | "open" | "think" | "draw" | "swap" | "gather" | "chat";

export type BounceMotionContext = {
  /** The server has sent at least one live status line this turn (the teacher started on the student's content). */
  liveStatus?: boolean;
  drawing?: boolean;
  answerStarted?: boolean;
};

/** Shared by status copy and motion selection, including legacy caller context. */
export function bouncePhaseForContext(pool: string, phase: string, ctx: BounceMotionContext = {}): string {
  if (ctx.drawing) return "drawing";
  // No guessing from the shape of the conversation: only a status line from the server means the teacher is on the student's content.
  if (ctx.liveStatus && (phase === "reasoning" || phase === "preparing")) return "liveStatus";
  return phase;
}

/** Motion follows observable request progress; elapsed time never invents a phase. */
export function motionForPhase(pool: StatusPool, phase: string, ctx: BounceMotionContext = {}): BounceMotion {
  if (ctx.answerStarted) return "gather";
  phase = bouncePhaseForContext(pool, phase, ctx);
  if (phase === "drawing") return "draw";
  if (pool === "boot") return phase === "loading" ? "orbit" : "open";
  if (pool === "batchCheck") {
    return phase === "queued" ? "orbit" : phase === "checking" ? "swap"
      : phase === "reading" || phase === "preparing" ? "read" : "think";
  }
  if (phase === "preparing") return "open";
  if (phase === "reading" || phase === "discovering") return "read";
  if (phase === "liveStatus") return "swap";
  if (phase === "composing") return "chat";
  if (phase === "finalizing" || phase === "waiting_for_previous") return "orbit";
  return "think";
}
