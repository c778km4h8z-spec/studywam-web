import type { D1DatabaseLike, D1PreparedStatementLike } from "../types.ts";
export const MEMORY_REVIEW_PURPOSE = "memory_review";
export const FREE_MODEL_DAILY_LIMIT = 950;
/** Both limits reserve in ONE transaction. A rejected user reservation rolls the global increment back. */
export async function reserveFreeModel(db: D1DatabaseLike, userId: string, day: string, log = console.warn, markStarted?: D1PreparedStatementLike): Promise<boolean> {
  try {
    await db.batch([
      db.prepare(`INSERT INTO free_model_usage(day,purpose,requests) VALUES(?1,'memory_review',1)
ON CONFLICT(day,purpose) DO UPDATE SET requests=requests+1 WHERE requests<950 AND rate_limited=0`).bind(day),
      db.prepare(`INSERT INTO study_batch_abort(reason) SELECT 'memory_review_budget' WHERE changes()=0`).bind(),
      db.prepare(`INSERT INTO memory_review_user_usage(user_id,day,requests) VALUES(?1,?2,1)
ON CONFLICT(user_id,day) DO UPDATE SET requests=requests+1 WHERE requests<10`).bind(userId, day),
      db.prepare(`INSERT INTO study_batch_abort(reason) SELECT 'memory_review_budget' WHERE changes()=0`).bind(),
      ...(markStarted ? [markStarted, db.prepare(`INSERT INTO study_batch_abort(reason) SELECT 'memory_review_budget' WHERE changes()=0`)] : []),
    ]);
  } catch (error) {
    if (/batch_abort/.test(String(error))) return false;
    throw error;
  }
  const warned = await db.prepare(`UPDATE free_model_usage SET warned=1 WHERE day=?1 AND purpose='memory_review' AND requests>=800 AND warned=0 RETURNING requests`).bind(day).first<{ requests: number }>();
  if (warned) log("free_model_daily_high", { requests: warned.requests, day });
  return true;
}
export async function recordFreeModelFailure(db: D1DatabaseLike, day: string, rateLimited: boolean) {
  await db.prepare(`UPDATE free_model_usage SET failures=failures+?2,rate_limited=rate_limited+?3 WHERE day=?1 AND purpose='memory_review'`)
    .bind(day, rateLimited ? 0 : 1, rateLimited ? 1 : 0).run();
}
export async function readFreeModelUsage(db: D1DatabaseLike, now = new Date()) {
  const day = now.toISOString().slice(0, 10), since = new Date(now.getTime() - 6 * 86400000).toISOString().slice(0, 10);
  const rows = (await db.prepare(`SELECT day,requests,failures,rate_limited FROM free_model_usage WHERE purpose='memory_review' AND day>=?1 AND day<=?2 ORDER BY day DESC`).bind(since, day).all<{ day: string; requests: number; failures: number; rate_limited: number }>()).results;
  const days = Array.from({ length: 7 }, (_, n) => {
    const date = new Date(now.getTime() - n * 86400000).toISOString().slice(0, 10);
    return rows.find(row => row.day === date) || { day: date, requests: 0, failures: 0, rate_limited: 0 };
  });
  return { days, average: days.reduce((n, row) => n + row.requests, 0) / 7 };
}
