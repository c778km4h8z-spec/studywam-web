import { memoryStore } from "../support-memory-store.ts";
import { createLearningMemoryHandler } from "../../cloudflare/api/handlers/learning-memory.ts";
import { createMemoryService } from "../../cloudflare/api/memory/service.ts";
/** Complete AppShell with a synthetic Queue that outlives browser connections. */
import { createServer } from "vite";
import { realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { encodeStudyStreamEvent } from "../../shared/studyStreamEvents.ts";
import { teammatesCloudFixture } from "../support-teammates-cloud.ts";
import { attachmentOwnerFromToken } from "../../src/ai/attachmentReferences.ts";

export const TEAMMATES_ORIGIN = "http://127.0.0.1:5240";
type Scenario = { text: string; holdAfter?: number; homeworkCheck?: unknown };
type Job = { jobId: string; mode: string; text: string; progress: string; status: string; held: boolean; cancelled: boolean; homeworkCheck?: unknown; timer?: ReturnType<typeof setTimeout>; body: Record<string, unknown> };
export async function createTeammatesAppServer() {
  const memory = memoryStore();
  const memoryApi = createLearningMemoryHandler({ getClient: () => ({}) as any,
    requireUser: async request => {
      const token = request.headers.get("authorization")?.replace(/^Bearer /, "") || "";
      return { id: attachmentOwnerFromToken(token) || (token === "local-fixture-not-a-credential" ? "notebooks-local-acceptance" : token.replace(/^local-fixture-/, "")) } as any;
    }, access: async () => ({ limit: 50, planKey: "plus", developer: false }), service: () => createMemoryService(memory.store) });
  const jobs = new Map<string, Job>(); const scenarios: Scenario[] = [];
  const batchStatuses = new Map<string, "running" | "needs_reconcile">();
  let cloud: Awaited<ReturnType<typeof teammatesCloudFixture>> | null = null;
  const observers = new Set<ServerResponse>();
  const events = { providerCalls: 0, observerOpens: 0, observerCancels: 0, submits: 0, cancels: 0 };
  const json = (response: ServerResponse, body: unknown, status = 200) => { response.statusCode = status; response.setHeader("content-type", "application/json"); response.end(JSON.stringify(body)); };
  const read = async (request: IncomingMessage) => {
    let body = ""; for await (const chunk of request) body += chunk.toString(); return body ? JSON.parse(body) as Record<string, any> : {};
  };
  const receipt = (job: Job) => ({ jobId: job.jobId, status: job.cancelled ? "failed" : job.status, transport: "observer", cancelled: job.cancelled,
    executionStatus: job.status, progressText: job.progress, progressRevision: job.progress.length,
    providerStartedAt: "2026-10-13T00:00:00Z", billingStatus: job.status === "succeeded" ? "settled" : "pending",
    ...(job.homeworkCheck && job.status === "succeeded" ? { homeworkCheck: job.homeworkCheck } : {}),
    ...(job.status === "succeeded" || job.cancelled ? { response: { statusCode: job.cancelled ? 409 : 200,
      body: JSON.stringify(job.cancelled ? { reason: "study_job_cancelled", error: "Synthetic stopped reply" } : { text: job.text, usage: null }) } } : {}) });
  const advance = (job: Job, hold?: number) => {
    if (job.progress.length === hold) { job.held = true; return; }
    if (job.progress.length >= job.text.length) { job.status = "succeeded"; return; }
    job.progress += job.text[job.progress.length];
    job.timer = setTimeout(() => advance(job, hold), 12);
  };
  const server = await createServer({
    envFile: false, cacheDir: "/tmp/studywam-teammates-vite-cache",
    define: { "import.meta.env.VITE_NOTEBOOK_STUDY_ENABLED": JSON.stringify(process.env.STUDYWAM_NOTEBOOK_STUDY === "1" ? "true" : "false"), "import.meta.env.VITE_SELECTED_REPLY_ENABLED": JSON.stringify("true"), "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://synthetic-acceptance.supabase.invalid"),
      "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_synthetic_acceptance_not_a_credential") },
    server: { host: "127.0.0.1", port: 5240, strictPort: true, hmr: false, fs: { allow: [process.cwd(), realpathSync("node_modules")] } },
    plugins: [{ name: "teammates-acceptance", enforce: "pre",
      transformIndexHtml: { order: "pre", handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^\"]*)?"/, 'src="/test/browser/teammates-app-bootstrap.ts"') },
      transform(_code, id) {
        const path = id.split("?")[0];
        if (path.endsWith("/src/auth/supabase.ts"))
          return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";';
        if (path.endsWith("/test/browser/a4-app-auth.ts")) {
          // Only this acceptance server gives the synthetic identity a readable sub claim.
          // The token has no valid signature and is never sent outside the local fixture.
          const token = 'const fixtureAccessToken = (id: string) => `synthetic.${btoa(JSON.stringify({ sub: id }))}.unsigned`;\n';
          return token + _code.replace('access_token: "local-fixture-not-a-credential"', 'access_token: fixtureAccessToken(user.id)')
            .replace('access_token: `local-fixture-${id}`', 'access_token: fixtureAccessToken(id)');
        }
        return null;
      },
      configureServer(vite) { vite.middlewares.use(async (request, response, next) => {
        if (!request.url?.startsWith("/__background/")) { next(); return; }
        const url = new URL(request.url, TEAMMATES_ORIGIN);
        const path = url.pathname.slice("/__background".length);
        try {
          // The real conversation handler over real SQL, for the teammates cloud driver; the plan is set per test.
          if (path === "/api/conversations") {
            cloud ||= await teammatesCloudFixture();
            const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk as Buffer);
            const result = await cloud.handle(new Request(`https://local-fixture.invalid/api/conversations${url.search}`, { method: request.method,
              headers: { "x-test-user": "alice", ...(request.headers["content-type"] ? { "content-type": String(request.headers["content-type"]) } : {}) },
              ...(request.method === "GET" ? {} : { body: Buffer.concat(chunks) }) }));
            response.statusCode = result.status; response.setHeader("content-type", result.headers.get("content-type") || "application/json");
            response.end(Buffer.from(await result.arrayBuffer())); return;
          }
          if (path === "/cloud-reset") { cloud = await teammatesCloudFixture(); json(response, { ok: true }); return; }
          if (path === "/cloud-plan") { cloud ||= await teammatesCloudFixture(); const body = await read(request); Object.assign(cloud.access, body); json(response, { ok: true }); return; }
          if (path === "/cloud-rows") { cloud ||= await teammatesCloudFixture(); json(response, (await cloud.db.query("select conversation_id, revision, image_mode from study_conversations order by conversation_id")).rows); return; }
          if (path === "/api/memory") {
            const result = await memoryApi(new Request("https://local-fixture.invalid/api/memory", { method: "POST",
              headers: { authorization: String(request.headers.authorization || "") }, body: JSON.stringify(await read(request)) }), { LEARNING_MEMORY_ENABLED: "1" } as any);
            response.statusCode = result.status; response.setHeader("content-type", "application/json"); response.end(await result.text()); return;
          }
          if (path === "/scenario") { scenarios.push(await read(request) as Scenario); json(response, { ok: true }); return; }
          if (path === "/reset") { for (const job of jobs.values()) clearTimeout(job.timer); jobs.clear(); batchStatuses.clear(); scenarios.length = 0; memory.rows.length = 0; Object.keys(events).forEach(key => { events[key as keyof typeof events] = 0; }); json(response, { ok: true }); return; }
          if (path === "/state") { json(response, { ...events, jobs: [...jobs.values()].map(({ timer: _timer, ...job }) => job) }); return; }
          if (path === "/batch-status") {
            const { jobId, status } = await read(request);
            if (typeof jobId !== "string" || !["running", "needs_reconcile"].includes(status)) { json(response, { reason: "invalid_batch_status" }, 400); return; }
            batchStatuses.set(jobId, status); json(response, { ok: true }); return;
          }
          if (path === "/api/batch-check-status") {
            const jobId = url.searchParams.get("jobId") || "";
            const status = batchStatuses.get(jobId);
            if (!status) { json(response, { reason: "batch_check_not_found" }, 404); return; }
            json(response, { jobId, status, result: null, error: null }); return;
          }
          if (path === "/disconnect") { for (const observer of observers) observer.destroy(); json(response, { ok: true }); return; }
          if (path === "/release") { const body = await read(request); const released: string[] = []; for (const job of jobs.values()) if (job.held && (!body.jobId || body.jobId === job.jobId)) { job.held = false; released.push(job.jobId); advance(job); } json(response, { ok: true, released }); return; }
          if (path === "/api/study-reply-submit") {
            const body = await read(request); events.submits++;
            if (!body.durable || !body.jobId) { json(response, { reason: "not_durable" }, 400); return; }
            let job = jobs.get(body.jobId);
            if (!job) {
              const scenario = scenarios.shift(); if (!scenario) throw new Error("No synthetic reply queued");
              const text = scenario.text;
              job = { jobId: body.jobId, mode: body.mode, text, progress: "", status: "running", held: false, cancelled: false, homeworkCheck: scenario.homeworkCheck, body };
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
              if (job.status === "succeeded") { ended = true; clearInterval(interval); response.end(encodeStudyStreamEvent("done", { finishReason: "stop", result: { text: job.text, usage: null, ...(job.homeworkCheck ? { homeworkCheck: job.homeworkCheck } : {}) } })); }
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
