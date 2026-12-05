import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { JSDOM } from "jsdom";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { readFileSync } from "node:fs";
import { createMaterialRecognitionApi, RecognitionRequestError, type MaterialRecognitionApi } from "../src/notebookStudy/materialRecognitionApi.ts";
import { availableRecognitionPages, createMaterialRecognitionSession, recognitionJobCanResume, retryableRecognitionPages, visibleRecognitionJobs,
  type RecognitionSessionState } from "../src/notebookStudy/materialRecognitionSession.ts";
import { MATERIAL_RECOGNITION_LIMITS, type RecognitionJob, type RecognitionPageStatus } from "../shared/notebookMaterialRecognition.ts";
import type { MaterialPagesDocument, NotebookMaterial } from "../shared/notebookMaterials.ts";
import { NOTEBOOK_MATERIAL_LIMITS } from "../shared/notebookMaterials.ts";
import { notebookRecognitionCopy as copy } from "../src/copy/notebookMaterialRecognition.ts";
import { contentHash } from "../shared/conversationCloud.ts";

const MATERIAL = "22222222-2222-4222-8222-222222222222";
const APPROVAL = "a".repeat(64);
const NOW = Date.parse("2026-10-13T12:00:00Z");
const expires = new Date(NOW + MATERIAL_RECOGNITION_LIMITS.approvalExpiresMs).toISOString();
function job(statuses: RecognitionPageStatus[] = ["pending_upload"], approved = false): RecognitionJob {
  const pages = statuses.map((status, index) => ({ id: `page-${index + 1}`, jobId: "job-1", page: index + 1, status,
    billingStatus: "not_required" as const, chargedCredits: 0, failureKind: null, retryable: status === "failed", hasSource: !["pending_upload", "canceled"].includes(status) }));
  return { id: "job-1", materialId: MATERIAL, approved, expiresAt: expires, selectedPages: pages.map(page => page.page), estimatedCredits: pages.length * 2,
    perPageCredits: 2, completedPages: pages.filter(page => page.status === "succeeded").length, failedPages: pages.filter(page => page.status === "failed").length,
    unknownPages: pages.filter(page => page.status === "unknown").length, totalPages: pages.length, chargedCredits: 0, pages };
}
const documentPages = (count = 3): MaterialPagesDocument => ({ version: 1, outline: [], pages: Array.from({ length: count }, (_, i) => ({ page: i + 1, text: "", source: "scan", status: "pending" })) });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

function sessionFixture(initial = job()) {
  let current = initial;
  let clock = NOW;
  let receiptExpires = expires;
  const calls: string[] = [];
  const states: RecognitionSessionState[] = [];
  const api: MaterialRecognitionApi = {
    async estimate(materialId, pages) {
      assert.equal(materialId, MATERIAL); calls.push(`estimate:${pages.join(",")}`);
      current = { ...job(pages.map(() => "pending_upload")), id: `job-${calls.filter(call => call.startsWith("estimate:")).length}`,
        selectedPages: pages, pages: pages.map(page => ({ ...job().pages[0], id: `page-${page}`, page })), expiresAt: receiptExpires };
      return { job: current, approvalToken: APPROVAL, expiresAt: receiptExpires };
    },
    async start(jobId, approvalToken) {
      assert.equal(approvalToken, APPROVAL); assert.equal(jobId, current.id); calls.push("start");
      current = { ...current, approved: true }; return { job: current };
    },
    async status() { calls.push("status"); return { jobs: [current] }; },
    async resume(jobId) { assert.equal(jobId, current.id); calls.push("resume"); return { job: current }; },
    async upload(jobId, page, image, hash) {
      assert.equal(current.approved, true); assert.equal(jobId, current.id); assert.equal(image.type, "image/jpeg");
      assert.equal(hash, await contentHash(new Uint8Array(await image.arrayBuffer()))); calls.push(`upload:${page}`);
      current = { ...current, pages: current.pages.map(item => item.page === page ? { ...item, status: "queued", hasSource: true } : item) };
      return { job: current };
    },
  };
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => api, now: () => clock,
    renderPage: async page => { assert.equal(current.approved, true); calls.push(`render:${page}`); return new Blob([`local-page-${page}`], { type: "image/jpeg" }); },
    onState: state => states.push(state),
  });
  return { session, api, calls, states, setClock: (value: number) => { clock = value; }, setExpiry: (value: string) => { receiptExpires = value; },
    setJob: (value: RecognitionJob) => { current = value; } };
}

test("Recognition API uses the approval receipt and explicit consent without invoking any model endpoint", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const api = createMaterialRecognitionApi({ ownerId: "owner-A", currentOwnerId: () => "owner-A", accessToken: "local-token", fetchImpl: async (input, init = {}) => {
    calls.push({ url: String(input), init });
    const action = init.method === "POST" ? JSON.parse(String(init.body)).action : "upload";
    return Response.json(action === "estimate" ? { ok: true, job: job(), approvalToken: APPROVAL, expiresAt: expires }
      : action === "status" ? { ok: true, jobs: [job()] } : { ok: true, job: job(undefined, true) });
  } });
  const receipt = await api.estimate(MATERIAL, [1]);
  await api.start(receipt.job.id, receipt.approvalToken);
  await api.status(MATERIAL);
  await api.resume(receipt.job.id);
  const image = new Blob(["local jpeg"], { type: "image/jpeg" });
  await api.upload(receipt.job.id, 1, image, APPROVAL);
  assert.ok(calls.every(call => call.url.startsWith("/api/notebook-material-recognition")));
  assert.deepEqual(JSON.parse(String(calls[1].init.body)), { action: "start", jobId: "job-1", approvalToken: APPROVAL, consent: true });
  assert.equal(new Headers(calls[4].init.headers).get("x-content-sha256"), APPROVAL);
  assert.equal(new Headers(calls[4].init.headers).get("content-type"), "image/jpeg");
  assert.equal(new Headers(calls[0].init.headers).get("authorization"), "Bearer local-token");
});

test("A missing server expiry rejects an unconfirmed approval receipt", async () => {
  const api = createMaterialRecognitionApi({ ownerId: "owner-A", currentOwnerId: () => "owner-A", fetchImpl: async () => Response.json({ ok: true, job: job(), approvalToken: APPROVAL }) });
  await assert.rejects(api.estimate(MATERIAL, [1]), { reason: "recognition_approval_unconfirmed" });
});

test("Invalid or oversized scan images are rejected locally before any upload request", async () => {
  let requests = 0;
  const api = createMaterialRecognitionApi({ ownerId: "owner-A", currentOwnerId: () => "owner-A", fetchImpl: async () => { requests++; return Response.json({ ok: true, job: job() }); } });
  for (const image of [new Blob([], { type: "image/jpeg" }), new Blob(["wrong type"], { type: "image/png" }),
    new Blob([new Uint8Array(NOTEBOOK_MATERIAL_LIMITS.maxScanImageBytes + 1)], { type: "image/jpeg" })]) {
    await assert.rejects(api.upload("job-1", 1, image, APPROVAL), { reason: "invalid_recognition_image" });
  }
  assert.equal(requests, 0);
});

test("Recognition business 403 errors preserve the session and never refresh credentials", async () => {
  let refreshed = 0, cleared = 0;
  const api = createMaterialRecognitionApi({ ownerId: "owner-A", currentOwnerId: () => "owner-A", getSession: async () => { refreshed++; return null; }, onAuthFailure: () => { cleared++; },
    fetchImpl: async () => Response.json({ error: "retained material is read only", reason: "notebook_study_locked" }, { status: 403 }) });
  await assert.rejects(api.estimate(MATERIAL, [1]), { status: 403, reason: "notebook_study_locked" });
  assert.equal(refreshed, 0); assert.equal(cleared, 0);
});

test("Recognition 401 retries once with the refreshed token", async () => {
  const tokens: string[] = [];
  const api = createMaterialRecognitionApi({ ownerId: "owner-A", currentOwnerId: () => "owner-A", accessToken: "old", getSession: async () => ({ access_token: "new", user: { id: "owner-A" } }), fetchImpl: async (_input, init) => {
    tokens.push(new Headers(init?.headers).get("authorization") || "");
    return tokens.length === 1 ? new Response(null, { status: 401 }) : Response.json({ ok: true, jobs: [] });
  } });
  await api.status(MATERIAL);
  assert.deepEqual(tokens, ["Bearer old", "Bearer new"]);
});

test("Estimating does not render or upload a page; confirming starts first and uploads sequentially", async () => {
  const s = sessionFixture();
  try {
    await s.session.estimate([2, 1]);
    assert.deepEqual(s.calls, ["estimate:1,2"]);
    assert.equal(s.session.getState().estimate?.approvalToken, APPROVAL);
    await s.session.confirm();
    assert.deepEqual(s.calls, ["estimate:1,2", "start", "render:1", "upload:1", "render:2", "upload:2", "status"]);
    assert.equal(s.session.getState().estimate, null);
    assert.equal(s.session.getState().jobs[0].completedPages, 0);
    assert.deepEqual(s.session.getState().jobs[0].pages.map(page => page.status), ["queued", "queued"]);
  } finally { s.session.dispose(); }
});

test("Expired approval creates a fresh estimate and requires another explicit confirmation", async () => {
  const s = sessionFixture();
  try {
    await s.session.estimate([1]); s.setClock(Date.parse(expires));
    s.setExpiry(new Date(Date.parse(expires) + MATERIAL_RECOGNITION_LIMITS.approvalExpiresMs).toISOString());
    await s.session.confirm();
    assert.deepEqual(s.calls, ["estimate:1", "estimate:1"]);
    assert.equal(s.session.getState().error, copy.expired);
    assert.ok(s.session.getState().estimate);
    await s.session.confirm();
    assert.equal(s.calls.filter(call => call === "start").length, 1);
  } finally { s.session.dispose(); }
});

test("Server-expired approval is re-estimated without rendering, uploading or reusing consent", async () => {
  const s = sessionFixture();
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => ({ ...s.api,
    start: async () => { s.calls.push("expired-start"); throw new RecognitionRequestError(copy.expired, 409, "recognition_estimate_expired"); } }),
    renderPage: async () => { assert.fail("A server-expired approval must not render"); }, onState() {}, now: () => NOW });
  try {
    await session.estimate([1]); await session.confirm();
    assert.deepEqual(s.calls, ["estimate:1", "expired-start", "estimate:1"]);
    assert.ok(session.getState().estimate);
    assert.equal(session.getState().error, copy.expired);
  } finally { session.dispose(); s.session.dispose(); }
});

test("Resume re-renders pending uploads while unknown and queued pages are never resent", async () => {
  const s = sessionFixture(job(["pending_upload", "unknown", "queued", "pending_upload"], true));
  try {
    await s.session.refresh(); await s.session.resume("job-1");
    assert.deepEqual(s.calls.filter(call => call.startsWith("render:") || call.startsWith("upload:")), ["render:1", "upload:1", "render:4", "upload:4"]);
    assert.equal(s.session.getState().jobs[0].unknownPages, 1);
  } finally { s.session.dispose(); }
});

test("A prior upload response that advances another page to unknown prevents rendering or resending it", async () => {
  const s = sessionFixture(job(["pending_upload", "pending_upload"], true));
  const rendered: number[] = [], uploaded: number[] = [];
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => ({ ...s.api,
    upload: async (_jobId, page) => { uploaded.push(page); const advanced = job(["queued", "unknown"], true); s.setJob(advanced); return { job: advanced }; },
  }), renderPage: async page => { rendered.push(page); return new Blob(["local jpeg"], { type: "image/jpeg" }); }, onState() {} });
  try {
    await session.refresh(); await session.resume("job-1");
    assert.deepEqual(rendered, [1]); assert.deepEqual(uploaded, [1]);
    assert.equal(session.getState().jobs[0].pages[1].status, "unknown");
  } finally { session.dispose(); s.session.dispose(); }
});

test("Unknown results and unsafe failures cannot be selected or retried", () => {
  const current = job(["unknown", "failed", "failed", "canceled", "succeeded"], true);
  current.pages[2].retryable = false;
  const pages = documentPages(6); pages.pages[5] = { page: 6, text: "free text", source: "text", status: "ready" };
  assert.deepEqual(availableRecognitionPages(pages, [current]), [2, 4]);
  assert.deepEqual(retryableRecognitionPages(current), [2]);
  assert.equal(recognitionJobCanResume(job(["unknown", "failed"], true)), false);
});

test("Default history retains every active or unknown job and bounds completed rows", () => {
  const terminal = Array.from({ length: 20 }, (_, index) => ({ ...job(["succeeded"], true), id: `terminal-${index}` }));
  const active = { ...job(["running"], true), id: "active" }, unknown = { ...job(["unknown"], true), id: "unknown" };
  const all = [...terminal, active, unknown];
  const visible = visibleRecognitionJobs(all);
  assert.equal(visible.length, MATERIAL_RECOGNITION_LIMITS.maxVisibleHistoryJobs + 2);
  assert.ok(visible.some(item => item.id === "active")); assert.ok(visible.some(item => item.id === "unknown"));
  assert.equal(visible.some(item => item.id === "terminal-19"), false);
  assert.deepEqual(visibleRecognitionJobs(all, true), all);
});

test("Failed-page retry requests a new estimate and never starts without another confirmation", async () => {
  const s = sessionFixture(job(["failed"], true));
  try {
    await s.session.refresh();
    await s.session.estimate(retryableRecognitionPages(s.session.getState().jobs[0]));
    assert.deepEqual(s.calls, ["status", "estimate:1"]);
    assert.equal(s.session.getState().estimate?.job.approved, false);
  } finally { s.session.dispose(); }
});

test("Changing selection can discard an approval receipt without making any write", async () => {
  const s = sessionFixture();
  try { await s.session.estimate([1]); s.session.clearEstimate(); await s.session.confirm(); assert.deepEqual(s.calls, ["estimate:1"]); }
  finally { s.session.dispose(); }
});

test("A selection changed during estimation discards the late receipt bound to old pages", async () => {
  const receipt = deferred<{ job: RecognitionJob; approvalToken: string; expiresAt: string }>();
  const s = sessionFixture();
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => ({ ...s.api, estimate: () => receipt.promise }),
    renderPage: async () => { assert.fail("An invalidated estimate must not render"); }, onState() {}, now: () => NOW });
  try {
    const pending = session.estimate([1]); session.clearEstimate();
    receipt.resolve({ job: job(), approvalToken: APPROVAL, expiresAt: expires }); await pending; await session.confirm();
    assert.equal(session.getState().estimate, null); assert.deepEqual(s.calls, []);
  } finally { session.dispose(); s.session.dispose(); }
});

test("Invalid and over-limit page selections make no estimate request", async () => {
  const s = sessionFixture();
  try {
    for (const pages of [[], [1, 1], [0], Array.from({ length: MATERIAL_RECOGNITION_LIMITS.maxPagesPerJob + 1 }, (_, index) => index + 1)]) await s.session.estimate(pages);
    assert.deepEqual(s.calls, []);
    assert.equal(s.session.getState().error, copy.invalidSelection);
  } finally { s.session.dispose(); }
});

test("Disposing an actor/material session aborts its request and ignores a late approval", async () => {
  const response = deferred<ReturnType<MaterialRecognitionApi["estimate"]> extends Promise<infer T> ? T : never>();
  const s = sessionFixture();
  let signal: AbortSignal | null = null;
  let writes = 0;
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: requestSignal => { signal = requestSignal; return { ...s.api, estimate: () => response.promise }; },
    renderPage: async () => { assert.fail("Disposed session must not render"); }, onState: () => { writes++; }, now: () => NOW });
  const pending = session.estimate([1]); session.dispose(); const atDisposal = writes;
  response.resolve({ job: job(), approvalToken: APPROVAL, expiresAt: expires });
  await pending;
  assert.equal((signal as AbortSignal | null)?.aborted, true);
  assert.equal(writes, atDisposal);
  assert.equal(session.getState().estimate, null);
  s.session.dispose();
});

test("Disposal during page preparation prevents its late image from reaching upload", async () => {
  const image = deferred<Blob>();
  const s = sessionFixture();
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => s.api, renderPage: () => image.promise, onState() {}, now: () => NOW });
  try {
    await session.estimate([1]); const confirming = session.confirm();
    await Promise.resolve(); await Promise.resolve(); session.dispose();
    image.resolve(new Blob(["late image"], { type: "image/jpeg" })); await confirming;
    assert.equal(s.calls.some(call => call.startsWith("upload:")), false);
  } finally { session.dispose(); s.session.dispose(); }
});

test("A stale status response cannot replace a newer estimate or its job state", async () => {
  const old = deferred<{ jobs: RecognitionJob[] }>();
  const s = sessionFixture();
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => ({ ...s.api, status: () => old.promise }),
    renderPage: async () => { assert.fail("An estimate must not render"); }, onState() {}, now: () => NOW });
  try {
    const refreshing = session.refresh(); await session.estimate([1]);
    old.resolve({ jobs: [job(["unknown"], true)] }); await refreshing;
    assert.ok(session.getState().estimate);
    assert.equal(session.getState().jobs[0].approved, false);
  } finally { session.dispose(); s.session.dispose(); }
});

test("A PUT that already completed recognition refreshes saved pages once before the following status", async () => {
  const s = sessionFixture();
  let saved = 0;
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => ({ ...s.api,
    upload: async () => { const completed = job(["succeeded"], true); s.setJob(completed); return { job: completed }; },
    status: async () => { assert.equal(saved, 1); return s.api.status(MATERIAL); },
  }), renderPage: async () => new Blob(["local jpeg"], { type: "image/jpeg" }), onState() {}, onSaved: () => { saved++; }, now: () => NOW });
  try {
    await session.estimate([1]); await session.confirm(); await session.refresh();
    assert.equal(saved, 1); assert.equal(session.getState().jobs[0].completedPages, 1);
  } finally { session.dispose(); s.session.dispose(); }
});

test("An immediately completed start receipt refreshes saved pages before status without uploading again", async () => {
  const s = sessionFixture();
  let saved = 0;
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => ({ ...s.api,
    start: async () => { const completed = job(["succeeded"], true); s.setJob(completed); return { job: completed }; },
    status: async () => { assert.equal(saved, 1); return s.api.status(MATERIAL); },
  }), renderPage: async () => { assert.fail("Completed start must not render or upload"); }, onState() {}, onSaved: () => { saved++; }, now: () => NOW });
  try {
    await session.estimate([1]); await session.confirm(); await session.refresh();
    assert.equal(saved, 1); assert.equal(s.calls.some(call => call.startsWith("upload:")), false);
  } finally { session.dispose(); s.session.dispose(); }
});

test("An immediately completed resume receipt refreshes saved pages once without resending its source", async () => {
  const s = sessionFixture(job(["running"], true));
  let saved = 0;
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => ({ ...s.api,
    resume: async () => { const completed = job(["succeeded"], true); s.setJob(completed); return { job: completed }; },
  }), renderPage: async () => { assert.fail("Completed resume must not render or upload"); }, onState() {}, onSaved: () => { saved++; }, now: () => NOW });
  try {
    await session.refresh(); await session.resume("job-1"); await session.refresh();
    assert.equal(saved, 1); assert.equal(session.getState().jobs[0].completedPages, 1);
  } finally { session.dispose(); s.session.dispose(); }
});

test("A failed saved-page reread remains unacknowledged and a later refresh retries it then clears the error", async () => {
  const s = sessionFixture(job(["succeeded"], true));
  let saved = 0;
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => s.api,
    renderPage: async () => { assert.fail("Status must not render"); }, onState() {}, onSaved: () => { if (++saved === 1) throw new Error("local reread failed"); } });
  try {
    await session.refresh(); assert.equal(saved, 1); assert.equal(session.getState().error, copy.unavailable);
    await session.refresh(); assert.equal(saved, 2); assert.equal(session.getState().error, "");
    await session.refresh(); assert.equal(saved, 2);
  } finally { session.dispose(); s.session.dispose(); }
});

test("Overlapping refresh snapshots cannot replace newer successful jobs with late unknown state", async () => {
  const old = deferred<{ jobs: RecognitionJob[] }>(), latest = deferred<{ jobs: RecognitionJob[] }>();
  const s = sessionFixture();
  let requests = 0, saved = 0;
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => ({ ...s.api,
    status: () => ++requests === 1 ? old.promise : latest.promise,
  }), renderPage: async () => { assert.fail("Status must not render"); }, onState() {}, onSaved: () => { saved++; } });
  try {
    const first = session.refresh(), second = session.refresh();
    latest.resolve({ jobs: [job(["succeeded"], true)] }); await second;
    old.resolve({ jobs: [job(["unknown"], true)] }); await first;
    assert.equal(session.getState().jobs[0].pages[0].status, "succeeded"); assert.equal(saved, 1);
  } finally { session.dispose(); s.session.dispose(); }
});

test("A superseded saved-page reread receives an abort and cannot acknowledge the later refresh", async () => {
  const savedRead = deferred<void>(), entered = deferred<AbortSignal>();
  const s = sessionFixture(job(["succeeded"], true));
  let saved = 0;
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => s.api,
    renderPage: async () => { assert.fail("Status must not render"); }, onState() {}, onSaved: signal => {
      if (++saved === 1) { entered.resolve(signal); return savedRead.promise; }
    } });
  try {
    const first = session.refresh(); const oldSignal = await entered.promise;
    await session.refresh(); assert.equal(oldSignal.aborted, true); assert.equal(saved, 2);
    savedRead.resolve(); await first; await session.refresh(); assert.equal(saved, 2);
    assert.equal(session.getState().error, "");
  } finally { session.dispose(); s.session.dispose(); }
});

test("A status refresh does not invalidate an explicit confirmation while its page image is preparing", async () => {
  const image = deferred<Blob>(), entered = deferred<void>();
  const s = sessionFixture();
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => s.api,
    renderPage: () => { entered.resolve(); return image.promise; }, onState() {}, now: () => NOW });
  try {
    await session.estimate([1]); const confirming = session.confirm(); await entered.promise;
    await session.refresh(); assert.equal(s.calls.filter(call => call === "status").length, 0);
    image.resolve(new Blob(["local jpeg"], { type: "image/jpeg" })); await confirming;
    assert.deepEqual(s.calls.filter(call => call === "status" || call.startsWith("upload:")), ["upload:1", "status"]);
    assert.equal(session.getState().busy, false);
  } finally { session.dispose(); s.session.dispose(); }
});

test("Read-only scan UI hides write controls and defaults to at most ten pending pages", async () => {
  const vite = await createServer({ configFile: false, cacheDir: `/tmp/t6-vite-${randomUUID()}`, optimizeDeps: { noDiscovery: true }, root: new URL("..", import.meta.url).pathname, server: { middlewareMode: true, watch: null }, appType: "custom", logLevel: "silent",
    plugins: [{ name: "recognition-auth-fixture", enforce: "pre", load(id) { if (id.endsWith("/src/auth/AuthContext.tsx")) return "export const useAuth = () => ({user:{id:'local-owner'},accessToken:'local-token',refreshSession:async()=>null,clearSession(){}});"; } }],
  });
  try {
    const { default: Scan } = await vite.ssrLoadModule("/src/notebookStudy/NotebookMaterialRecognition.tsx");
    const material: NotebookMaterial = { id: MATERIAL, notebookId: "nb-science", sectionId: null, kind: "pdf", title: "Sample", byteSize: 100,
      pageCount: 12, sha256: APPROVAL, contentType: "application/pdf", status: "uploaded", outline: [], textTokens: 0, hasPages: true,
      pagesHash: APPROVAL, createdAt: expires, updatedAt: expires };
    const props = { material, pages: documentPages(12), pdf: null, image: null, onSaved() {} };
    const readOnly = renderToStaticMarkup(React.createElement(Scan, { ...props, writable: false }));
    assert.doesNotMatch(readOnly, /type="checkbox"|msc-recognition-approval/);
    assert.equal(readOnly.includes(copy.confirm), false);
    const writable = renderToStaticMarkup(React.createElement(Scan, { ...props, writable: true }));
    assert.equal((writable.match(/checked=""/g) || []).length, MATERIAL_RECOGNITION_LIMITS.maxPagesPerJob);
  } finally { await vite.close(); }
});

test("Scan image preparation releases the canvas and cancels rendering on scope abort", () => {
  const source = readFileSync(new URL("../src/notebookStudy/materialRecognitionImages.ts", import.meta.url), "utf8");
  assert.match(source, /signal\.addEventListener\("abort", cancel/);
  assert.match(source, /finally\s*\{[\s\S]+pdfPage\.cleanup\(\)/);
  assert.match(source, /canvas\.width = 0; canvas\.height = 0/);
  assert.match(source, /maxScanImageBytes/);
});

test("StrictMode scan UI can estimate, and switching actors discards a pending old approval", async () => {
  const fixture = { owner: "owner-a", pending: deferred<Response>(), holdEstimate: false, prepared: 0 };
  const viewerStop = new AbortController();
  const globals = globalThis as Record<string, unknown>;
  const dom = new JSDOM("<!doctype html><html><body><main></main></body></html>", { url: "http://localhost/" });
  const replacements: Record<string, unknown> = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, MouseEvent: dom.window.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true, __recognitionUiFixture: fixture,
    fetch: async (_input: unknown, init: RequestInit = {}) => {
      const body = JSON.parse(String(init.body));
      if (body.action === "status") return Response.json({ ok: true, jobs: [] });
      assert.equal(body.action, "estimate");
      if (fixture.holdEstimate) return fixture.pending.promise;
      return Response.json({ ok: true, job: job(), approvalToken: APPROVAL, expiresAt: expires });
    },
  };
  const descriptors = new Map(Object.keys(replacements).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(replacements)) Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  dom.window.localStorage.setItem("studywam-locale", "zh");
  const vite = await createServer({ configFile: false, cacheDir: `/tmp/t6-vite-${randomUUID()}`, optimizeDeps: { noDiscovery: true }, root: new URL("..", import.meta.url).pathname, server: { middlewareMode: true, watch: null }, appType: "custom", logLevel: "silent",
    plugins: [{ name: "recognition-ui-fixture", enforce: "pre", load(id) {
      if (id.endsWith("/src/auth/AuthContext.tsx")) return "export const useAuth=()=>({user:{id:globalThis.__recognitionUiFixture.owner},accessToken:globalThis.__recognitionUiFixture.owner,refreshSession:async()=>null,clearSession(){}});";
      if (id.endsWith("/src/notebookStudy/materialRecognitionImages.ts")) return "export const prepareRecognitionImage=async()=>{globalThis.__recognitionUiFixture.prepared++;return new Blob(['local jpeg'],{type:'image/jpeg'})};";
    } }],
  });
  const { createRoot } = await import("react-dom/client");
  const { act } = await import("react");
  const root = createRoot(dom.window.document.querySelector("main")!);
  try {
    const { default: Scan } = await vite.ssrLoadModule("/src/notebookStudy/NotebookMaterialRecognition.tsx");
    const material: NotebookMaterial = { id: MATERIAL, notebookId: "nb-science", sectionId: null, kind: "image", title: "Sample", byteSize: 100,
      pageCount: 1, sha256: APPROVAL, contentType: "image/jpeg", status: "uploaded", outline: [], textTokens: 0, hasPages: true,
      pagesHash: APPROVAL, createdAt: expires, updatedAt: expires };
    const render = () => React.createElement(React.StrictMode, null, React.createElement(Scan, { material, pages: documentPages(1), pdf: null,
      image: null, writable: true, signal: viewerStop.signal, onSaved() {} }));
    await act(async () => { root.render(render()); });
    const estimate = () => [...dom.window.document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === copy.recognize)!;
    assert.equal(estimate().disabled, false);
    await act(async () => { estimate().click(); });
    assert.ok(dom.window.document.querySelector(".msc-recognition-approval"));
    assert.equal(fixture.prepared, 0);
    await act(async () => { [...dom.window.document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === copy.cancel)!.click(); });
    fixture.holdEstimate = true;
    await act(async () => { estimate().click(); });
    await act(async () => { fixture.owner = "owner-b"; root.render(render()); });
    await act(async () => { fixture.pending.resolve(Response.json({ ok: true, job: job(), approvalToken: APPROVAL, expiresAt: expires })); });
    assert.equal(dom.window.document.querySelector(".msc-recognition-approval"), null);
    assert.equal(estimate().disabled, false);
    assert.equal(fixture.prepared, 0);
    fixture.pending = deferred<Response>();
    await act(async () => { estimate().click(); });
    // Presence may keep the surface mounted during its exit transition. The
    // viewer's own signal must cancel the pending job before that unmount.
    await act(async () => { viewerStop.abort(); });
    await act(async () => { fixture.pending.resolve(Response.json({ ok: true, job: job(), approvalToken: APPROVAL, expiresAt: expires })); });
    assert.equal(dom.window.document.querySelector(".msc-recognition-approval"), null);
    assert.equal(fixture.prepared, 0);
  } finally {
    await act(async () => { root.unmount(); });
    await vite.close(); dom.window.close();
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globals[name];
    }
  }
});


test("Recognition estimate, consent and upload never resend old actor writes using a refreshed foreign token", async () => {
  for (const action of ["estimate", "start", "upload"] as const) for (const renderLag of [false, true]) {
    let owner = "owner-A", clears = 0;
    const tokens: string[] = [];
    const api = createMaterialRecognitionApi({ ownerId: "owner-A", currentOwnerId: () => owner, accessToken: "token-A",
      getSession: async () => { if (!renderLag) owner = "owner-B"; return { access_token: "token-B", user: { id: "owner-B" } }; },
      onAuthFailure: () => { clears++; }, fetchImpl: async (_input, init) => { tokens.push(new Headers(init?.headers).get("authorization") || ""); return new Response(null, { status: 401 }); } });
    const work = action === "estimate" ? api.estimate(MATERIAL, [1]) : action === "start" ? api.start("job-1", APPROVAL)
      : api.upload("job-1", 1, new Blob(["local jpeg"], { type: "image/jpeg" }), APPROVAL);
    await assert.rejects(work, (cause: any) => cause.name === "AbortError");
    assert.deepEqual(tokens, ["Bearer token-A"], `${action} renderLag=${renderLag}`);
    assert.equal(clears, 0);
  }
});

test("Recognition rejects a stale owner synchronously before dispatch", async () => {
  let requests = 0;
  const api = createMaterialRecognitionApi({ ownerId: "owner-A", currentOwnerId: () => "owner-B", fetchImpl: async () => { requests++; return Response.json({ ok: true, jobs: [] }); } });
  await assert.rejects(api.status(MATERIAL), (cause: any) => cause.name === "AbortError");
  assert.equal(requests, 0);
});


test("A zero estimate becoming paid requires a fresh price confirmation before rendering or uploading", async () => {
  const s = sessionFixture();
  const session = createMaterialRecognitionSession({ materialId: MATERIAL, getApi: () => ({ ...s.api,
    start: async () => { s.calls.push("policy-changed-start"); throw new RecognitionRequestError(copy.policyChanged, 409, "recognition_billing_policy_changed"); } }),
    renderPage: async () => { assert.fail("Policy changes must not render before a new confirmation"); }, onState() {}, now: () => NOW });
  try {
    await session.estimate([1]); await session.confirm();
    assert.deepEqual(s.calls, ["estimate:1", "policy-changed-start", "estimate:1"]); assert.equal(session.getState().error, copy.policyChanged);
    assert.ok(session.getState().estimate); assert.equal(s.calls.some(call => call.startsWith("upload:")), false);
  } finally { session.dispose(); s.session.dispose(); }
});
