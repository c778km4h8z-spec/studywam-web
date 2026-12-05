import type { MaterialPagesDocument } from "../../shared/notebookMaterials.ts";
import { MATERIAL_RECOGNITION_LIMITS, type RecognitionEstimate, type RecognitionJob } from "../../shared/notebookMaterialRecognition.ts";
import { contentHash } from "../../shared/conversationCloud.ts";
import { awaitWithAbort } from "../auth/sessionRequest.ts";
import { notebookRecognitionCopy as copy } from "../copy/notebookMaterialRecognition.ts";
import { RecognitionRequestError, type MaterialRecognitionApi } from "./materialRecognitionApi.ts";

export type RecognitionSessionState = { jobs: RecognitionJob[]; estimate: RecognitionEstimate | null; busy: boolean; loading: boolean; error: string };
export function availableRecognitionPages(document: MaterialPagesDocument, jobs: readonly RecognitionJob[]): number[] {
  const blocked = new Set(jobs.flatMap(job => job.pages.filter(page => page.status === "unknown" || page.status === "succeeded"
    || page.status === "failed" && !page.retryable || job.approved && ["pending_upload", "queued", "running", "provider_completed"].includes(page.status)).map(page => page.page)));
  return document.pages.filter(page => page.source === "scan" && page.status === "pending" && !blocked.has(page.page)).map(page => page.page);
}
export function retryableRecognitionPages(job: RecognitionJob): number[] { return job.pages.filter(page => page.status === "failed" && page.retryable).map(page => page.page); }
export function recognitionJobCanResume(job: RecognitionJob): boolean {
  return job.approved && job.pages.some(page => ["pending_upload", "queued", "running", "provider_completed"].includes(page.status));
}
export function visibleRecognitionJobs(jobs: readonly RecognitionJob[], allHistory = false): RecognitionJob[] {
  if (allHistory) return [...jobs];
  const active = (job: RecognitionJob) => recognitionJobCanResume(job) || job.pages.some(page => page.status === "unknown");
  const recent = new Set(jobs.filter(job => !active(job)).slice(0, MATERIAL_RECOGNITION_LIMITS.maxVisibleHistoryJobs).map(job => job.id));
  return jobs.filter(job => active(job) || recent.has(job.id));
}
function pollable(jobs: readonly RecognitionJob[]): boolean {
  return jobs.some(job => job.approved && job.pages.some(page => ["queued", "running", "provider_completed"].includes(page.status)));
}

/** The approval receipt lives only in this actor/material session. Disposal prevents every late state write. */
export function createMaterialRecognitionSession({ materialId, getApi, renderPage, onState, onSaved, now = Date.now }: {
  materialId: string; getApi: (signal: AbortSignal) => MaterialRecognitionApi;
  renderPage: (page: number, signal: AbortSignal) => Promise<Blob>; onState: (state: RecognitionSessionState) => void;
  onSaved?: (signal: AbortSignal) => void | Promise<void>; now?: () => number;
}) {
  const stop = new AbortController();
  const api = getApi(stop.signal);
  let active = true, epoch = 0, approvalEpoch = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let refreshing: AbortController | null = null;
  const savedPages = new Set<string>();
  let state: RecognitionSessionState = { jobs: [], estimate: null, busy: false, loading: true, error: "" };
  const update = (next: Partial<RecognitionSessionState>) => { if (active) { state = { ...state, ...next }; onState(state); } };
  const valid = (job: RecognitionJob) => {
    if (!job || job.materialId !== materialId) throw new RecognitionRequestError(copy.unavailable, 503, "recognition_material_changed");
    return job;
  };
  const merge = (job: RecognitionJob) => update({ jobs: [valid(job), ...state.jobs.filter(item => item.id !== job.id)] });
  const message = (cause: unknown) => cause instanceof RecognitionRequestError ? cause.message : copy.unavailable;
  const wait = <T>(value: Promise<T>) => awaitWithAbort(value, stop.signal);
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = active && pollable(state.jobs) ? setTimeout(() => { timer = null; void refresh(); }, MATERIAL_RECOGNITION_LIMITS.pollMs) : null;
  };
  const acceptJobs = async (jobs: RecognitionJob[], current = epoch, signal = stop.signal) => {
    jobs.forEach(valid);
    update({ jobs, loading: false, error: "" });
    // PUT/start/resume may already contain a completed queue receipt. UI merges
    // must not acknowledge it before the viewer has successfully reread R2.
    const completed = jobs.flatMap(job => job.pages.filter(page => page.status === "succeeded").map(page => `${job.id}/${page.id}`));
    if (completed.some(id => !savedPages.has(id)) && active && onSaved) {
      await awaitWithAbort(Promise.resolve(onSaved(signal)), signal);
      if (!active || current !== epoch || signal.aborted) return;
      completed.forEach(id => savedPages.add(id));
    }
  };
  const acceptJob = (job: RecognitionJob) => acceptJobs([valid(job), ...state.jobs.filter(item => item.id !== job.id)]);
  async function refresh() {
    if (!active || state.busy) return;
    const current = ++epoch;
    refreshing?.abort();
    const request = new AbortController(); refreshing = request;
    const signal = AbortSignal.any([stop.signal, request.signal]);
    if (timer) { clearTimeout(timer); timer = null; }
    try {
      const result = await awaitWithAbort(api.status(materialId), signal);
      if (!active || current !== epoch) return;
      await acceptJobs(result.jobs, current, signal);
    } catch (cause) { if (active && current === epoch) update({ error: message(cause), loading: false }); }
    finally { if (refreshing === request) refreshing = null; if (active && current === epoch) schedule(); }
  }
  const estimatePages = async (pages: number[]) => {
    if (!pages.length || pages.length > MATERIAL_RECOGNITION_LIMITS.maxPagesPerJob || new Set(pages).size !== pages.length
      || pages.some(page => !Number.isSafeInteger(page) || page < 1)) throw new RecognitionRequestError(copy.invalidSelection, 400, "recognition_invalid_pages");
    const selectionEpoch = approvalEpoch;
    const receipt = await wait(api.estimate(materialId, [...pages].sort((a, b) => a - b)));
    if (selectionEpoch !== approvalEpoch) return;
    valid(receipt.job);
    if (!Number.isFinite(Date.parse(receipt.expiresAt)) || !receipt.approvalToken) throw new RecognitionRequestError(copy.unavailable, 503, "recognition_approval_unconfirmed");
    merge(receipt.job); update({ estimate: receipt });
  };
  const uploadMissing = async (initial: RecognitionJob) => {
    let job = valid(initial);
    for (const page of initial.pages.filter(page => page.status === "pending_upload")) {
      // Another tab may have advanced later pages while this upload awaited its
      // response. Never resend a page already known to be queued or unknown.
      if (job.pages.find(current => current.id === page.id)?.status !== "pending_upload") continue;
      const image = await wait(renderPage(page.page, stop.signal));
      const sha256 = await wait(contentHash(new Uint8Array(await wait(image.arrayBuffer()))));
      const result = await wait(api.upload(job.id, page.page, image, sha256));
      job = valid(result.job); await acceptJob(job);
    }
    await acceptJobs((await wait(api.status(materialId))).jobs);
  };
  const action = async (work: () => Promise<void>) => {
    if (!active || state.busy) return;
    const current = ++epoch;
    refreshing?.abort(); refreshing = null;
    if (timer) { clearTimeout(timer); timer = null; }
    update({ busy: true, error: "" });
    try { await work(); }
    catch (cause) { if (active && current === epoch) update({ error: message(cause) }); }
    finally { if (active && current === epoch) { update({ busy: false }); schedule(); } }
  };
  return {
    refresh,
    clearEstimate() { approvalEpoch++; update({ estimate: null }); },
    estimate: (pages: number[]) => action(async () => { update({ estimate: null }); await estimatePages(pages); }),
    confirm: () => action(async () => {
      const receipt = state.estimate;
      if (!receipt) return;
      if (Date.parse(receipt.expiresAt) <= now()) { await estimatePages(receipt.job.selectedPages); update({ error: copy.expired }); return; }
      let result;
      try { result = await wait(api.start(receipt.job.id, receipt.approvalToken)); }
      catch (cause) {
        if (!(cause instanceof RecognitionRequestError) || !["recognition_estimate_expired", "recognition_billing_policy_changed"].includes(cause.reason)) throw cause;
        update({ estimate: null }); await estimatePages(receipt.job.selectedPages); update({ error: cause.reason === "recognition_billing_policy_changed" ? copy.policyChanged : copy.expired }); return;
      }
      if (!result.job.approved) throw new RecognitionRequestError(copy.unavailable, 503, "recognition_approval_unconfirmed");
      update({ estimate: null }); await acceptJob(result.job);
      await uploadMissing(result.job);
    }),
    resume: (jobId: string) => action(async () => {
      const job = state.jobs.find(item => item.id === jobId);
      if (!job || !recognitionJobCanResume(job)) return;
      const result = await wait(api.resume(jobId));
      await acceptJob(result.job); await uploadMissing(result.job);
    }),
    dispose() { active = false; epoch++; stop.abort(); refreshing?.abort(); refreshing = null; if (timer) clearTimeout(timer); timer = null; },
    getState: () => state,
  };
}
export type MaterialRecognitionSession = ReturnType<typeof createMaterialRecognitionSession>;
