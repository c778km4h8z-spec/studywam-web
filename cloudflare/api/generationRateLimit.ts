import { jobsServerCopy } from "../../shared/copy/serverJobs.ts";

/** Per-isolate abuse guard, shared by every model admission route. */
export class GenerationRateLimiter {
  private readonly windows = new Map<string, number[]>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }
  take(kind: "account" | "ip", id: string): number {
    const now = this.now(), cutoff = now - 60_000;
    // Expire unused identities as well as the requested window.
    for (const [key, times] of this.windows) if (times[times.length - 1] <= cutoff) this.windows.delete(key);
    const key = `${kind}:${id}`;
    const times = (this.windows.get(key) || []).filter(time => time > cutoff);
    this.windows.set(key, times);
    if (times.length >= (kind === "account" ? 30 : 60)) return Math.max(1, Math.ceil((times[0] + 60_000 - now) / 1000));
    times.push(now);
    return 0;
  }
}
const sharedLimiter = new GenerationRateLimiter();
export function generationGate(request: Request, enabled = true, limiter = sharedLimiter) {
  // CF-Connecting-IP is supplied by the trusted Cloudflare ingress. Never use
  // caller-controlled X-Forwarded-For or an unverified JWT subject.
  let retryAfter = enabled && request.headers.get("CF-Connecting-IP")
    ? limiter.take("ip", request.headers.get("CF-Connecting-IP")!) : 0;
  const blocked = () => new Response(JSON.stringify({ reason: "generation_rate_limited", error: jobsServerCopy.generationRateLimited }), {
    status: 429, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Retry-After": String(retryAfter) },
  });
  return {
    blocked: retryAfter ? blocked() : undefined,
    wrap: <A extends unknown[], U extends { id: string }>(authenticate: (...args: A) => Promise<U>) => async (...args: A): Promise<U> => {
      const user = await authenticate(...args);
      if (enabled) retryAfter = limiter.take("account", user.id);
      if (retryAfter) throw Object.assign(new Error(jobsServerCopy.generationRateLimited), { status: 429, statusCode: 429, reason: "generation_rate_limited" });
      return user;
    },
    finish: (response: Response) => retryAfter ? blocked() : response,
  };
}
export async function isGeneratingAction(request: Request, actions: readonly string[]): Promise<boolean> {
  if (request.method !== "POST") return false;
  try { return actions.includes((await request.clone().json() as { action?: string }).action || ""); }
  catch { return false; }
}
/** Respect a tighter caller budget, but never allow unbounded generation. */
export function generationTimeoutMs(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(value, 60_000) : 60_000;
}
