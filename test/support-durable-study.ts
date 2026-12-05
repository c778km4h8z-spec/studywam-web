import { indexedDB } from "fake-indexeddb";
import { saveHistorySession, type StudyRecord } from "../src/localStudyStorage.ts";
import { buildExplainHistoryMessages } from "../src/explain/explainHistory.ts";
import type { ExplainSessionDeps } from "../src/explain/useExplainSession.ts";
import { SseParser, encodeSseEvent, type SseEvent } from "../shared/sse.ts";
import { visibleStudyAnswer } from "../shared/studyAnswerText.ts";

export function installFixtureIndexedDB() {
  Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
}
installFixtureIndexedDB();

/** Exercise the same local history existence boundary used by recovery. */
export async function persistFixtureHistory(ownerId: string, session: StudyRecord, messages: NonNullable<StudyRecord["messages"]> = session.messages || []) {
  await saveHistorySession({ ...session, ownerId, messages, updatedAt: new Date().toISOString() }, { prune: false });
  return true;
}
type ExplainPayload = Parameters<ExplainSessionDeps["persistExplainHistory"]>[0];
export async function persistFixtureExplainHistory(ownerId: string, payload: ExplainPayload) {
  if (payload.isCurrent && !payload.isCurrent()) return false;
  const messages = buildExplainHistoryMessages({
    question: payload.question, explanation: payload.explanation, feedback: payload.feedback,
    images: payload.images, baseMessageIds: payload.session.baseMessageIds,
    generationStatus: payload.generationStatus, revisions: payload.revisions,
    revisionId: payload.revisionId, followUps: payload.followUps,
  });
  return persistFixtureHistory(ownerId, { ...payload.session, subject: payload.subjectKey, historyType: "explain",
    problem: payload.question, explanation: payload.explanation, feedbackRaw: payload.rawFeedback,
    revisions: payload.revisions }, messages);
}

type FixtureResponse = { statusCode: number; body: string };
export type DurableFixtureJob = {
  jobId: string;
  body: Record<string, any>;
  status: "queued" | "running" | "succeeded" | "failed";
  rawPrefix: string;
  visiblePrefix?: string;
  response?: FixtureResponse;
  cancelled: boolean;
  providerCalls: number;
  observers: Set<ReadableStreamDefaultController<Uint8Array>>;
};
type FixtureOptions = { stream?: boolean | ((body: Record<string, any>) => boolean); preserveWhitespace?: boolean };
type FixtureCall = { path: string; method: string; body?: Record<string, any> };
const encode = (event: string, data: unknown) => new TextEncoder().encode(encodeSseEvent(event, data));
const dataText = (data: Record<string, any>) => typeof data.text === "string" ? data.text :
  (Array.isArray(data.content) ? data.content : []).filter((block: any) => block?.type === "text").map((block: any) => block.text).join("\n");

/** Local Queue double: admission and observers never own the mock provider's
 * lifetime. Each identity invokes the supplied legacy fetch exactly once. */
export function wrapDurableStudyFetch(legacyFetch: typeof fetch, options: FixtureOptions = {}) {
  const jobs = new Map<string, DurableFixtureJob>();
  const calls: FixtureCall[] = [];
  const publish = (job: DurableFixtureJob, event: string, data: unknown) => {
    for (const observer of job.observers) {
      try { observer.enqueue(encode(event, data)); }
      catch { job.observers.delete(observer); }
    }
  };
  const closeObservers = (job: DurableFixtureJob) => {
    for (const observer of job.observers) { try { observer.close(); } catch {} }
    job.observers.clear();
  };
  const finish = (job: DurableFixtureJob, data: Record<string, any>, statusCode = 200) => {
    job.response = { statusCode, body: JSON.stringify(data) };
    job.status = statusCode === 200 ? "succeeded" : "failed";
    if (statusCode === 200) {
      const visible = visibleStudyAnswer(dataText(data), false, { preserveWhitespace: options.preserveWhitespace });
      const delivered = job.visiblePrefix || "";
      if (visible.startsWith(delivered) && visible.length > delivered.length) publish(job, "delta", { text: visible.slice(delivered.length) });
      job.visiblePrefix = visible;
      publish(job, "done", { finishReason: "stop", result: data });
    }
    else publish(job, "error", { code: data.reason || "ai_provider_error", usageRefunded: data.usageRefunded === true });
    closeObservers(job);
  };
  const execute = async (job: DurableFixtureJob, init: RequestInit) => {
    job.status = "running"; job.providerCalls++;
    try {
      const { signal: _observerSignal, ...detached } = init;
      const wantsStream = typeof options.stream === "function" ? options.stream(job.body) : options.stream ?? true;
      const providerResponse = await legacyFetch("/api/ask-claude", { ...detached, method: "POST",
        body: JSON.stringify({ ...job.body, requestKey: job.jobId, stream: wantsStream }) });
      if (!providerResponse.ok || !/text\/event-stream/i.test(providerResponse.headers.get("content-type") || "")) {
        const data = await providerResponse.json() as Record<string, any>;
        if (providerResponse.ok) {
          job.rawPrefix = dataText(data);
        }
        finish(job, data, providerResponse.status); return;
      }
      if (!providerResponse.body) throw new Error("Missing fixture stream");
      const reader = providerResponse.body.getReader();
      const decoder = new TextDecoder(); const parser = new SseParser();
      let done = false; let usage: unknown = null;
      const consume = (event: SseEvent) => {
        const data = JSON.parse(event.data) as Record<string, any>;
        if (event.event === "delta") {
          job.rawPrefix += data.text;
          const visible = visibleStudyAnswer(job.rawPrefix, true, { preserveWhitespace: options.preserveWhitespace });
          const delivered = job.visiblePrefix || "";
          if (visible.startsWith(delivered) && visible.length > delivered.length) publish(job, "delta", { text: visible.slice(delivered.length) });
          job.visiblePrefix = visible;
        }
        else if (event.event === "usage") { usage = data.usage; publish(job, "usage", data); }
        else if (event.event === "done") {
          done = true;
          finish(job, data.result || { content: [{ type: "text", text: job.rawPrefix }], usage });
        } else if (event.event === "error") {
          done = true; finish(job, { reason: data.code || "stream_failed", error: "Mock provider failed", usageRefunded: data.usageRefunded === true }, 502);
        } else if (event.event !== "start") publish(job, event.event, data);
      };
      try {
        while (!done) {
          const chunk = await reader.read();
          if (chunk.done) break;
          parser.push(decoder.decode(chunk.value, { stream: true })).forEach(consume);
        }
        parser.push(decoder.decode()).forEach(consume); parser.end().forEach(consume);
        if (!done) finish(job, { reason: "stream_incomplete", error: "Mock provider stream ended without done" }, 502);
      } finally { reader.releaseLock(); }
    } catch (cause) {
      finish(job, { reason: "network_error", error: cause instanceof Error ? cause.message : "Mock provider failed" }, 502);
    }
  };
  const fetchImpl: typeof fetch = async (input, init = {}) => {
    const path = String(input); const method = init.method || "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, any> : undefined;
    calls.push({ path, method, ...(body ? { body } : {}) });
    if (path.endsWith("/study-reply-submit") && method === "POST") {
      if (!body || typeof body.jobId !== "string") throw new Error("Mock durable admission requires jobId");
      let job = jobs.get(body.jobId);
      if (!job) {
        job = { jobId: body.jobId, body: structuredClone(body), status: "queued", rawPrefix: "", cancelled: false, providerCalls: 0, observers: new Set() };
        jobs.set(job.jobId, job);
        void execute(job, init);
      }
      return Response.json({ jobId: job.jobId, status: job.status, transport: "observer" });
    }
    if (path.endsWith("/study-reply-cancel") && method === "POST") {
      if (!body || typeof body.jobId !== "string") throw new Error("Mock durable cancellation requires jobId");
      let job = jobs.get(body.jobId);
      if (!job) {
        job = { jobId: body.jobId, body: {}, status: "failed", rawPrefix: "", cancelled: true, providerCalls: 0, observers: new Set(),
          response: { statusCode: 409, body: JSON.stringify({ reason: "study_job_cancelled" }) } };
        jobs.set(job.jobId, job);
      }
      job.cancelled = true;
      return Response.json({ jobId: job.jobId, cancelled: true, ...(job.providerCalls ? { providerStartedAt: "fixture-started" } : {}) });
    }
    const jobId = new URL(path, "http://localhost").searchParams.get("jobId") || "";
    if (/\/study-reply-(status|stream)\?/.test(path)) {
      const job = jobs.get(jobId);
      if (!job) return Response.json({ reason: "study_job_not_found", error: "Mock task not found" }, { status: 404 });
      if (path.includes("study-reply-status")) return Response.json({ jobId, status: job.status, transport: "observer", cancelled: job.cancelled,
        ...(job.response ? { response: job.response } : {}) });
      let observer: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({ start(channel) {
        observer = channel;
        channel.enqueue(encode("start", { requestId: jobId }));
        if (job.visiblePrefix) channel.enqueue(encode("delta", { text: job.visiblePrefix }));
        if (job.response) {
          const data = JSON.parse(job.response.body);
          channel.enqueue(job.response.statusCode === 200 ? encode("done", { finishReason: "stop", result: data }) : encode("error", { code: data.reason }));
          channel.close();
        } else job.observers.add(channel);
      }, cancel() { job.observers.delete(observer); } });
      return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
    }
    return legacyFetch(input, init);
  };
  return Object.assign(fetchImpl, { jobs, calls });
}
