/**
 * 一条回答的思考计时（docs/THINKING_PROGRESS_PLAN.md）。
 *
 * 只由服务端的 thinking 事件开始、第一个回答字结束，不按时钟假装推进。
 * 记忆工具续写时模型会再想一段，时长累加到同一条回答上。
 */
export function createThinkingClock(now: () => number = Date.now) {
  let runStartedAt: number | null = null;
  let totalMs = 0;
  return {
    /** 收到 thinking 事件。返回这一段的开始时间；已经在计时就返回 null。 */
    start(): number | null {
      if (runStartedAt !== null) return null;
      runStartedAt = now();
      return runStartedAt;
    },
    /** 收到回答文字。返回累计秒数（至少 1 秒）；没有在计时就返回 null。 */
    end(): number | null {
      if (runStartedAt === null) return null;
      totalMs += Math.max(0, now() - runStartedAt);
      runStartedAt = null;
      return thinkingSeconds(totalMs);
    },
  };
}

/** 显示用的整秒：不足 1 秒也写 1 秒，免得出现「思考了 0 秒」。 */
export function thinkingSeconds(ms: number): number {
  return Math.max(1, Math.round(ms / 1000));
}
