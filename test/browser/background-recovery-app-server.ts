/** Complete AppShell with a synthetic Queue that outlives browser connections. */
import { createServer } from "vite";
import { realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { encodeStudyStreamEvent } from "../../shared/studyStreamEvents.ts";

export const BACKGROUND_RECOVERY_ORIGIN = "http://127.0.0.1:5237";
type Scenario = { text: string; holdAfter?: number };
type Job = { jobId: string; mode: string; text: string; progress: string; status: string; held: boolean; cancelled: boolean; timer?: ReturnType<typeof setTimeout>; body: Record<string, unknown> };
export async function createBackgroundRecoveryAppServer() {
  const jobs = new Map<string, Job>(); const scenarios: Scenario[] = [];
  const observers = new Set<ServerResponse>();
  const events = { providerCalls: 0, observerOpens: 0, observerCancels: 0, submits: 0, cancels: 0 };
  const json = (response: ServerResponse, body: unknown, status = 200) => { response.statusCode = status; response.setHeader("content-type", "application/json"); response.end(JSON.stringify(body)); };
  const read = async (request: IncomingMessage) => {
    let body = ""; for await (const chunk of request) body += chunk.toString(); return body ? JSON.parse(body) as Record<string, any> : {};
  };
  const receipt = (job: Job) => ({ jobId: job.jobId, status: job.cancelled ? "failed" : job.status, transport: "observer", cancelled: job.cancelled,
    executionStatus: job.status, progressText: job.progress, progressRevision: job.progress.length,
    providerStartedAt: "2026-10-13T00:00:00Z", billingStatus: job.status === "succeeded" ? "settled" : "pending",
    ...(job.status === "succeeded" || job.cancelled ? { response: { statusCode: job.cancelled ? 409 : 200,
      body: JSON.stringify(job.cancelled ? { reason: "study_job_cancelled", error: "Synthetic stopped reply" } : { text: job.text, usage: null }) } } : {}) });
  const advance = (job: Job, hold?: number) => {
    if (job.progress.length === hold) { job.held = true; return; }
    if (job.progress.length >= job.text.length) { job.status = "succeeded"; return; }
    job.progress += job.text[job.progress.length];
    job.timer = setTimeout(() => advance(job, hold), 12);
  };
  const server = await createServer({
    envFile: false, cacheDir: "/tmp/studywam-background-recovery-vite-cache",
    define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://synthetic-acceptance.supabase.invalid"),
      "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_synthetic_acceptance_not_a_credential") },
    server: { host: "127.0.0.1", port: 5237, strictPort: true, hmr: false, fs: { allow: [process.cwd(), realpathSync("node_modules")] } },
    plugins: [{ name: "background-recovery-acceptance", enforce: "pre",
      transformIndexHtml: { order: "pre", handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^\"]*)?"/, 'src="/test/browser/background-recovery-app-bootstrap.ts"') },
      transform(_code, id) { return id.split("?")[0].endsWith("/src/auth/supabase.ts")
        ? 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";' : null; },
      configureServer(vite) { vite.middlewares.use(async (request, response, next) => {
        if (!request.url?.startsWith("/__background/")) { next(); return; }
        const url = new URL(request.url, BACKGROUND_RECOVERY_ORIGIN);
        const path = url.pathname.slice("/__background".length);
        try {
          if (path === "/scenario") { scenarios.push(await read(request) as Scenario); json(response, { ok: true }); return; }
          if (path === "/reset") { for (const job of jobs.values()) clearTimeout(job.timer); jobs.clear(); scenarios.length = 0; Object.keys(events).forEach(key => { events[key as keyof typeof events] = 0; }); json(response, { ok: true }); return; }
          if (path === "/state") { json(response, { ...events, jobs: [...jobs.values()].map(({ timer: _timer, ...job }) => job) }); return; }
          if (path === "/disconnect") { for (const observer of observers) observer.destroy(); json(response, { ok: true }); return; }
          if (path === "/release") { const body = await read(request); for (const job of jobs.values()) if (job.held && (!body.jobId || body.jobId === job.jobId)) { job.held = false; advance(job); } json(response, { ok: true }); return; }
          if (path === "/api/study-reply-submit") {
            const body = await read(request); events.submits++;
            if (!body.durable || !body.jobId) { json(response, { reason: "not_durable" }, 400); return; }
            let job = jobs.get(body.jobId);
            if (!job) {
              const scenario = scenarios.shift(); if (!scenario) throw new Error("No synthetic reply queued");
              job = { jobId: body.jobId, mode: body.mode, text: scenario.text, progress: "", status: "running", held: false, cancelled: false, body };
              jobs.set(job.jobId, job); events.providerCalls++;
              advance(job, scenario.holdAfter);
            }
            json(response, receipt(job), 202); return;
          }
          const jobId = url.searchParams.get("jobId") || "";
          if (path === "/api/study-reply-status") {
            const job = jobs.get(jobId); if (!job) { json(response, { reason: "study_job_not_found" }, 404); return; }
            json(response, receipt(job)); return;
          }
          if (path === "/api/study-reply-cancel") {
            const body = await read(request); events.cancels++;
            let job = jobs.get(body.jobId);
            if (!job) { job = { jobId: body.jobId, mode: body.mode, text: "", progress: "", status: "failed", held: false, cancelled: true, body: {} }; jobs.set(job.jobId, job); }
            job.cancelled = true; json(response, receipt(job)); return;
          }
          if (path === "/api/study-reply-stream") {
            const job = jobs.get(jobId); if (!job) { json(response, { reason: "study_job_not_found" }, 404); return; }
            events.observerOpens++; response.setHeader("content-type", "text/event-stream"); response.setHeader("cache-control", "no-store");
            observers.add(response);
            response.write(encodeStudyStreamEvent("start", { requestId: jobId }));
            let offset = 0; let ended = false;
            const interval = setInterval(() => {
              if (ended) return;
              if (job.cancelled) { ended = true; clearInterval(interval); response.end(encodeStudyStreamEvent("error", { code: "study_job_cancelled" })); return; }
              if (job.progress.length > offset) { response.write(encodeStudyStreamEvent("delta", { text: job.progress.slice(offset) })); offset = job.progress.length; }
              if (job.status === "succeeded") { ended = true; clearInterval(interval); response.end(encodeStudyStreamEvent("done", { finishReason: "stop", result: { text: job.text, usage: null } })); }
            }, 25);
            response.on("close", () => { observers.delete(response); clearInterval(interval); if (!ended) events.observerCancels++; });
            return;
          }
          json(response, { reason: "unknown_fixture_path", path }, 404);
        } catch (error) { json(response, { reason: "fixture_error", error: String(error) }, 500); }
      }); },
    }],
  });
  return { server, close: async () => { for (const job of jobs.values()) clearTimeout(job.timer); await server.close(); } };
}
