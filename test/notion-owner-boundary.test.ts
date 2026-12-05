import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { mount, window } from "./support-dom.ts";
import { MemoryRouter } from "react-router-dom";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import {
  applyNotionImport, disconnectNotion, exportToNotion, fetchNotionStatus, previewNotionImport,
  searchNotionPages, startNotionConnect, recoverNotionExport, type NotionRequestOptions,
} from "../src/notion/notionApi.ts";
import type NotionImportPanel from "../src/notion/NotionImportPanel.tsx";
import type useNotionConnection from "../src/notion/useNotionConnection.ts";

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
const ownerId = "actor-A";
const requests = [
  (o: NotionRequestOptions) => fetchNotionStatus(o),
  (o: NotionRequestOptions) => startNotionConnect("/me", o),
  (o: NotionRequestOptions) => disconnectNotion(o),
  (o: NotionRequestOptions) => exportToNotion("UTC", o),
  (o: NotionRequestOptions) => searchNotionPages("notes", o),
  (o: NotionRequestOptions) => previewNotionImport(["page-A"], o),
  (o: NotionRequestOptions) => applyNotionImport("preview-A", [], o),
  (o: NotionRequestOptions) => recoverNotionExport({ pageId: "page-A" }, o),
];

for (const [index, request] of requests.entries()) {
  test(`Notion request ${index} cannot retry with a foreign or unknown refreshed actor`, async () => {
    for (const session of [{ access_token: "token-B", user: { id: "actor-B" } }, { access_token: "token-unknown" }, null]) {
      const headers: string[] = [];
      await assert.rejects(request({ ownerId, isCurrent: () => true, accessToken: "token-A", getSession: async () => session,
        fetchImpl: async (_url, init) => { headers.push(new Headers(init?.headers).get("Authorization") || ""); return Response.json({}, { status: 401 }); } }));
      assert.deepEqual(headers, ["Bearer token-A"]);
    }
  });
}

test("a switched account is checked before refreshing and after an awaited refresh", async () => {
  for (const beforeRefresh of [true, false]) {
    let current = ownerId, refreshed = 0, sent = 0;
    await assert.rejects(disconnectNotion({ ownerId, isCurrent: () => current === ownerId, accessToken: "token-A",
      getSession: async () => { refreshed++; current = "actor-B"; return { access_token: "token-A2", user: { id: ownerId } }; },
      fetchImpl: async () => { sent++; if (beforeRefresh) current = "actor-B"; return Response.json({}, { status: 401 }); } }));
    assert.equal(sent, 1); assert.equal(refreshed, beforeRefresh ? 0 : 1);
  }
});

test("same-account 401 retries once while a business 403 never refreshes", async () => {
  for (const status of [401, 403]) {
    let refreshed = 0; const headers: string[] = [];
    const promise = disconnectNotion({ ownerId, isCurrent: () => true, accessToken: "token-A",
      getSession: async options => { refreshed++; assert.equal(options?.force, true); return { access_token: "token-A2", user: { id: ownerId } }; },
      fetchImpl: async (_url, init) => { headers.push(new Headers(init?.headers).get("Authorization") || ""); return Response.json({ ok: true, error: "locked", reason: "locked" }, { status: headers.length === 1 ? status : 200 }); } });
    if (status === 401) await promise;
    else await assert.rejects(promise, (e: any) => e.status === 403 && e.reason === "locked");
    assert.equal(refreshed, status === 401 ? 1 : 0);
    assert.deepEqual(headers, status === 401 ? ["Bearer token-A", "Bearer token-A2"] : ["Bearer token-A"]);
  }
});

test("stale body parsing and already aborted requests cannot expose another account's response", async () => {
  let current = true;
  await assert.rejects(fetchNotionStatus({ ownerId, isCurrent: () => current, accessToken: "token-A", fetchImpl: async () => ({
    status: 200, ok: true, json: async () => { current = false; return { ok: true, enabled: true, connected: true, workspaceName: "A private workspace" }; },
  } as Response) }), (e: any) => e.name === "AbortError");
  const controller = new AbortController(); controller.abort(); let sent = 0;
  await assert.rejects(disconnectNotion({ ownerId, isCurrent: () => true, accessToken: "token-A", signal: controller.signal,
    fetchImpl: async () => { sent++; return Response.json({ ok: true }); } }), (e: any) => e.name === "AbortError");
  assert.equal(sent, 0);
});

async function hookFixture(strict = false) {
  let actor = ownerId, token = "token-A", refreshed = 0;
  const pending = deferred<Response>(); let holdExport = false, exported = false;
  const calls: Array<{ path: string; signal: AbortSignal | null | undefined; actor: string }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const path = String(url); calls.push({ path, signal: init?.signal, actor: new Headers(init?.headers).get("Authorization") || "" });
    if (path.endsWith("/export") && holdExport) return pending.promise;
    if (path.endsWith("/export")) { exported = true; return Response.json({ ok: true, pageUrl: "https://www.notion.so/export-A" }); }
    return Response.json({ ok: true, enabled: true, connected: true, workspaceName: actor, ...(exported ? { exportPageUrl: "https://www.notion.so/export-A" } : {}) });
  };
  const loaded = await loadRuntimeHook<typeof useNotionConnection>("src/notion/useNotionConnection.ts", {
    "src/community/useFeatureAuth.ts": { useFeatureAuth: () => ({ user: { id: actor }, accessToken: token,
      refreshSession: async () => { refreshed++; return { access_token: `new-${actor}`, user: { id: actor } }; } }) },
  });
  let hook!: ReturnType<typeof useNotionConnection>;
  function Probe() { hook = loaded.hook(); return React.createElement("output", null, hook.state.phase); }
  const view = await mount(() => React.createElement(MemoryRouter, null,
    strict ? React.createElement(React.StrictMode, null, React.createElement(Probe)) : React.createElement(Probe)));
  return { calls, pending, view, get hook() { return hook; }, get refreshed() { return refreshed; },
    set holdExport(value: boolean) { holdExport = value; },
    switchActor: async () => { actor = "actor-B"; token = "token-B"; await view.rerender(); },
    rotateToken: async () => { token = "token-A2"; await view.rerender(); },
    close: async (unmount = true) => { if (unmount) view.unmount(); await loaded.close(); globalThis.fetch = originalFetch; } };
}

test("StrictMode reconstructs a usable account lifetime; token rotation retains that lifetime", async () => {
  const f = await hookFixture(true);
  try {
    assert.equal(f.hook.state.phase, "ready");
    const options = f.hook.requestOptions(); assert.equal(options.signal?.aborted, false);
    await f.rotateToken();
    assert.equal(f.hook.requestOptions().signal, options.signal);
    assert.equal(options.isCurrent(), true);
    await act(async () => { await f.hook.exportNow(); });
    assert.equal(f.hook.exportUrl, "https://www.notion.so/export-A");
    assert.ok(f.calls.filter(c => c.path.endsWith("/status")).some(c => c.signal?.aborted));
  } finally { await f.close(); }
});

test("unmount cancels a pending export without writing a late URL or starting a status reload", async () => {
  const f = await hookFixture(); let unmounted = false;
  try {
    f.holdExport = true;
    const before = f.hook, options = before.requestOptions();
    let work!: Promise<void>;
    await act(async () => { work = before.exportNow(); await Promise.resolve(); });
    const count = f.calls.length;
    f.view.unmount(); unmounted = true;
    assert.equal(options.signal?.aborted, true);
    await work;
    f.pending.resolve(Response.json({ ok: true, pageUrl: "https://www.notion.so/private-old" }));
    await act(async () => { await Promise.resolve(); });
    assert.equal(f.calls.length, count); assert.equal(f.hook.exportUrl, "");
  } finally { await f.close(!unmounted); }
});

test("an account change cancels old export and 401 work before any B-token retry", async () => {
  const f = await hookFixture();
  try {
    f.holdExport = true;
    const oldOptions = f.hook.requestOptions(); let work!: Promise<void>;
    await act(async () => { work = f.hook.exportNow(); await Promise.resolve(); });
    await f.switchActor();
    assert.equal(oldOptions.signal?.aborted, true); assert.equal(oldOptions.isCurrent(), false);
    f.pending.resolve(Response.json({}, { status: 401 })); await work;
    assert.equal(f.refreshed, 0);
    assert.equal(f.hook.exportUrl, "");
    assert.equal(f.hook.state.phase === "ready" ? f.hook.state.status.workspaceName : "", "actor-B");
    assert.deepEqual(f.calls.filter(c => c.path.endsWith("/export")).map(c => c.actor), ["Bearer token-A"]);
  } finally { await f.close(); }
});

test("failed creation reloads recovery state immediately and recovery replaces a stale export link", async () => {
  let needsRecovery = false, pageUrl = "https://www.notion.so/old-page";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/export")) {
      needsRecovery = true;
      return Response.json({ ok: false, reason: "notion_export_recovery", error: "Choose the existing page" }, { status: 409 });
    }
    return Response.json({ ok: true, enabled: true, connected: true, exportPageUrl: pageUrl, exportNeedsRecovery: needsRecovery });
  };
  const loaded = await loadRuntimeHook<typeof useNotionConnection>("src/notion/useNotionConnection.ts", {
    "src/community/useFeatureAuth.ts": { useFeatureAuth: () => ({ user: { id: ownerId }, accessToken: "token-A", refreshSession: async () => null }) },
  });
  let hook!: ReturnType<typeof useNotionConnection>;
  function Probe() { hook = loaded.hook(); return React.createElement("output", null,
    hook.state.phase === "ready" && hook.state.status.exportNeedsRecovery ? "Recovery available" : hook.state.phase); }
  const view = await mount(() => React.createElement(MemoryRouter, null, React.createElement(Probe)));
  try {
    assert.equal(hook.exportUrl, "https://www.notion.so/old-page");
    await act(async () => { await hook.exportNow(); });
    assert.match(view.html(), /Recovery available/);
    needsRecovery = false; pageUrl = "https://www.notion.so/recovered-page";
    await act(async () => { await hook.reload(); });
    assert.equal(hook.exportUrl, pageUrl);
    pageUrl = "";
    await act(async () => { await hook.reload(); });
    assert.equal(hook.exportUrl, "");
  } finally { view.unmount(); await loaded.close(); globalThis.fetch = originalFetch; }
});


test("inline import survives same-account token rotation and cancels when the panel closes", async () => {
  const loaded = await loadRuntimeHook<typeof NotionImportPanel>("src/notion/NotionImportPanel.tsx", {});
  const parent = new AbortController(); let token = "token-A"; const pending = deferred<Response>();
  const calls: Array<{ path: string; signal: AbortSignal | null | undefined; bearer: string }> = [];
  const getOptions = (): NotionRequestOptions => ({ ownerId, isCurrent: () => !parent.signal.aborted, signal: parent.signal, accessToken: token,
    fetchImpl: async (url, init) => {
      const path = String(url); calls.push({ path, signal: init?.signal, bearer: new Headers(init?.headers).get("Authorization") || "" });
      if (path.endsWith("/search")) return Response.json({ ok: true, results: [{ id: "page", title: "My notes" }] });
      if (path.endsWith("/preview")) return Response.json({ ok: true, candidates: [{ id: "m", type: "memory", kind: "preference", subject: null, content: "Prefers diagrams" }], previewToken: "preview-A" });
      return pending.promise;
    } });
  const view = await mount(() => React.createElement(React.StrictMode, null, React.createElement(loaded.hook, { getOptions })));
  let unmounted = false;
  try {
    const input = view.find('input[type="search"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "notes");
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await view.click('button[type="submit"]');
    await view.click('input[type="checkbox"]');
    await view.click('button.msc-btn-primary');
    assert.match(view.html(), /Prefers diagrams/);
    token = "token-A2"; await view.rerender();
    assert.match(view.html(), /Prefers diagrams/);
    await view.click('button.msc-btn-primary');
    assert.equal(calls.at(-1)?.bearer, "Bearer token-A2");
    const signal = calls.at(-1)?.signal; assert.equal(signal?.aborted, false);
    view.unmount(); unmounted = true;
    assert.equal(signal?.aborted, true); assert.equal(parent.signal.aborted, false);
    pending.resolve(Response.json({ ok: true, imported: { memories: 1 }, skipped: {} }));
    await act(async () => { await Promise.resolve(); });
    assert.equal(calls.length, 3);
  } finally { if (!unmounted) view.unmount(); await loaded.close(); }
});
