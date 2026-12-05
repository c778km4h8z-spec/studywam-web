import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { mount } from "./support-dom.ts";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import { fetchWithAuthRetry, type AuthSessionGetter } from "../src/auth/sessionRequest.ts";
import { createNotebookBoundAuth } from "../src/notebookStudy/notebookBoundAuth.ts";
import { notebookSettingsRequest } from "../src/notebookStudy/notebookStudyApi.ts";
import type useChatThread from "../src/chat/useChatThread.ts";
import { persistFixtureHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";
import { clearReplyRecoveries } from "../src/ai/replyRecoveryStorage.ts";

const ownerId = "actor-A";
const actorChanged = (error: unknown) => (error as { name?: string; reason?: string }).name === "AbortError"
  && (error as { reason?: string }).reason === "notebook_actor_changed";

test("A linked book auth failure cannot clear a new SDK session after an earlier same-actor refresh", async () => {
  const originalFetch = globalThis.fetch, headers: string[] = [], clearedActors: string[] = [];
  let sdkActor = ownerId;
  globalThis.fetch = async (_input, init) => {
    headers.push(new Headers(init?.headers).get("Authorization") || "");
    if (headers.length === 2) sdkActor = "actor-B";
    return Response.json({}, { status: 401 });
  };
  try {
    const controller = new AbortController();
    const auth = createNotebookBoundAuth({ ownerId, currentOwnerId: () => ownerId,
      getSession: async () => ({ access_token: "token-A-new", user: { id: ownerId } }),
      onAuthFailure: () => { clearedActors.push(sdkActor); } }, controller);
    await assert.rejects(fetchWithAuthRetry("/api/notebook-study", { accessToken: "token-A", ...auth, signal: controller.signal,
      method: "POST", body: JSON.stringify({ action: "get", notebookId: "book-A" }) }),
    (cause: any) => cause.reason === "auth_session_expired");
    assert.deepEqual(headers, ["Bearer token-A", "Bearer token-A-new"]);
    assert.deepEqual(clearedActors, []);
  } finally { globalThis.fetch = originalFetch; }
});

test("notebook auth verifies the refreshed full actor even before the current owner ref changes", async () => {
  for (const session of [{ access_token: "token-B", user: { id: "actor-B" } }, { access_token: "unknown-token" }, null]) {
    const controller = new AbortController();
    const requests: string[] = [];
    let cleared = 0;
    const auth = createNotebookBoundAuth({ ownerId, currentOwnerId: () => ownerId,
      getSession: async () => session, onAuthFailure: () => { cleared++; } }, controller);
    await assert.rejects(fetchWithAuthRetry("/api/notebook-study", { accessToken: "token-A", signal: controller.signal,
      getSession: auth.getSession, onAuthFailure: auth.onAuthFailure,
      fetchImpl: async (_input, init) => { requests.push(new Headers(init?.headers).get("Authorization") || ""); return new Response("{}", { status: 401 }); },
    }), actorChanged);
    assert.deepEqual(requests, ["Bearer token-A"]); assert.equal(cleared, 0); assert.equal(controller.signal.aborted, true);
  }
});

test("notebook auth checks the current actor before refresh and after an awaited same-actor refresh", async () => {
  for (const changeBeforeRefresh of [true, false]) {
    const controller = new AbortController();
    let currentOwner = ownerId;
    let refreshed = 0;
    let cleared = 0;
    const auth = createNotebookBoundAuth({ ownerId, currentOwnerId: () => currentOwner,
      getSession: async () => { refreshed++; currentOwner = "actor-B"; return { access_token: "token-A2", user: { id: ownerId } }; },
      onAuthFailure: () => { cleared++; } }, controller);
    auth.assertCurrent();
    await assert.rejects(fetchWithAuthRetry("/api/notebook-study", { accessToken: "token-A", signal: controller.signal,
      getSession: auth.getSession, onAuthFailure: auth.onAuthFailure,
      fetchImpl: async () => { if (changeBeforeRefresh) currentOwner = "actor-B"; return new Response("{}", { status: 401 }); },
    }), actorChanged);
    assert.equal(refreshed, changeBeforeRefresh ? 0 : 1); assert.equal(cleared, 0);
  }
});

test("same-actor notebook refresh retries once; business 403 never refreshes or clears", async () => {
  for (const firstStatus of [401, 403]) {
    const controller = new AbortController();
    const requests: string[] = [];
    let refreshed = 0;
    let cleared = 0;
    const auth = createNotebookBoundAuth({ ownerId, currentOwnerId: () => ownerId,
      getSession: async options => { refreshed++; assert.equal(options?.force, true); return { access_token: "token-A2", user: { id: ownerId } }; },
      onAuthFailure: () => { cleared++; } }, controller);
    const response = await fetchWithAuthRetry("/api/notebook-study", { accessToken: "token-A", signal: controller.signal,
      getSession: auth.getSession, onAuthFailure: auth.onAuthFailure,
      fetchImpl: async (_input, init) => { requests.push(new Headers(init?.headers).get("Authorization") || ""); return new Response("{}", { status: requests.length === 1 ? firstStatus : 200 }); },
    });
    assert.equal(response.status, firstStatus === 401 ? 200 : 403);
    assert.deepEqual(requests, firstStatus === 401 ? ["Bearer token-A", "Bearer token-A2"] : ["Bearer token-A"]);
    assert.equal(refreshed, firstStatus === 401 ? 1 : 0); assert.equal(cleared, 0);
  }
});

test("late second 401 cannot clear a different current actor", async () => {
  const controller = new AbortController();
  let currentOwner = ownerId;
  let requests = 0;
  let cleared = 0;
  const auth = createNotebookBoundAuth({ ownerId, currentOwnerId: () => currentOwner,
    getSession: async () => ({ access_token: "token-A2", user: { id: ownerId } }), onAuthFailure: () => { cleared++; } }, controller);
  await assert.rejects(fetchWithAuthRetry("/api/notebook-study", { accessToken: "token-A", signal: controller.signal,
    getSession: auth.getSession, onAuthFailure: auth.onAuthFailure,
    fetchImpl: async () => { if (++requests === 2) currentOwner = "actor-B"; return new Response("{}", { status: 401 }); },
  }));
  assert.equal(requests, 2); assert.equal(cleared, 0);
});

test("actual settings GET and PUT refuse foreign or unknown 401 refresh tokens", async () => {
  const previousFetch = globalThis.fetch;
  try {
    for (const action of ["get", "put"] as const) for (const session of [{ access_token: "token-B", user: { id: "actor-B" } }, { access_token: "unknown-token" }, null]) {
      const requests: string[] = [];
      let cleared = 0;
      globalThis.fetch = async (_input, init) => { requests.push(new Headers(init?.headers).get("Authorization") || ""); return new Response("{}", { status: 401 }); };
      const payload = action === "get" ? { action, notebookId: "book-A" } : { action, notebookId: "book-A", brief: "A private brief", updatedAt: "2026-10-13" };
      await assert.rejects(notebookSettingsRequest(payload, { ownerId, currentOwnerId: () => ownerId, accessToken: "token-A",
        getSession: async () => session, onAuthFailure: () => { cleared++; } }), actorChanged);
      assert.deepEqual(requests, ["Bearer token-A"]); assert.equal(cleared, 0);
    }
  } finally { globalThis.fetch = previousFetch; }
});

test("actual settings same-actor retry succeeds and 403 remains a business error", async () => {
  const previousFetch = globalThis.fetch;
  try {
    for (const status of [401, 403]) {
      let requests = 0;
      let refreshed = 0;
      globalThis.fetch = async () => ++requests === 1 ? Response.json({ reason: "notebook_study_locked" }, { status }) : Response.json({ settings: null, writable: true });
      const request = notebookSettingsRequest({ action: "get", notebookId: "book-A" }, { ownerId, currentOwnerId: () => ownerId, accessToken: "token-A",
        getSession: async () => { refreshed++; return { access_token: "token-A2", user: { id: ownerId } }; } });
      if (status === 401) assert.deepEqual(await request, { settings: null, writable: true });
      else await assert.rejects(request, (error: unknown) => (error as { status?: number; reason?: string }).status === 403 && (error as { reason?: string }).reason === "notebook_study_locked");
      assert.equal(requests, status === 401 ? 2 : 1); assert.equal(refreshed, status === 401 ? 1 : 0);
    }
  } finally { globalThis.fetch = previousFetch; }
});

async function actualChat(enabled: boolean, selected: boolean, getSession: AuthSessionGetter, withContext = true) {
  // Each authentication scenario owns a fresh local account fixture. Pending
  // work from a previous rejected credential case must not auto-resume here.
  await clearReplyRecoveries(ownerId);
  const loaded = await loadRuntimeHook<typeof useChatThread>("src/chat/useChatThread.ts", {});
  let cleared = 0;
  let thread!: ReturnType<typeof useChatThread>;
  function Probe() {
    thread = loaded.hook({ accessToken: "token-A", historyOwnerId: ownerId, refreshSession: getSession, clearSession: () => { cleared++; },
      authSessionMessage: "Auth", applyUsageResult() {}, persistChatHistory: async (session, messages, belongs) => {
        if (!session || !belongs()) return false;
        await persistFixtureHistory(ownerId, { ...session, id: String(session.id) }, messages);
        return belongs();
      }, makeSessionId: () => `book-chat-A-${crypto.randomUUID()}`,
      notebookStudyEnabled: enabled, notebookAuth: { ownerId, currentOwnerId: () => ownerId },
      getNotebookContext: () => withContext ? { notebookId: "book-A", studyMode: "learn", l1: "A private notebook context" } : undefined });
    return null;
  }
  const harness = await mount(() => React.createElement(Probe));
  return { get thread() { return thread; }, get cleared() { return cleared; },
    run: async () => { if (selected) await act(async () => { await thread.startNotebook({ notebookId: "book-A", studyMode: "learn" }); });
      await act(async () => { await thread.send("Help me understand"); }); },
    close: async () => { harness.unmount(); await loaded.close(); await clearReplyRecoveries(ownerId); } };
}

/** Authentication is checked at HTTP admission, before the detached mock Queue
 * invokes its provider. Observe/status requests retain the real durable path. */
function chatTransport(firstStatus: 401 | 403, text: string, capture: (init: RequestInit) => void) {
  const queue = wrapDurableStudyFetch(async () => Response.json({ text }), { stream: false });
  let admissions = 0;
  const fetchImpl: typeof fetch = async (input, init = {}) => {
    if (String(input).endsWith("/study-reply-submit")) {
      capture(init);
      if (++admissions === 1) return Response.json(firstStatus === 403
        ? { reason: "notebook_study_locked", error: "Notebook learning is locked." } : {}, { status: firstStatus });
    }
    return queue(input, init);
  };
  return { fetchImpl, queue };
}

test("actual book chat transport refuses B and unknown tokens while a same-A refresh completes", async () => {
  const previousFetch = globalThis.fetch;
  try {
    for (const session of [{ access_token: "token-B", user: { id: "actor-B" } }, { access_token: "unknown-token" }, null, { access_token: "token-A2", user: { id: ownerId } }]) {
      const requests: Array<{ bearer: string; notebookContext?: unknown }> = [];
      const transport = chatTransport(401, "Start from the given quantity.", init => {
        const body = JSON.parse(String(init.body));
        assert.equal(body.durable, true); assert.equal(body.recoveryProtocol, 1); assert.equal(typeof body.jobId, "string");
        requests.push({ bearer: new Headers(init.headers).get("Authorization") || "", notebookContext: body.notebookContext });
      });
      globalThis.fetch = transport.fetchImpl;
      const f = await actualChat(true, true, async () => session);
      try {
        await f.run();
        const sameActor = session !== null && "user" in session && session.user?.id === ownerId;
        assert.deepEqual(requests.map(request => request.bearer), sameActor ? ["Bearer token-A", "Bearer token-A2"] : ["Bearer token-A"]);
        assert.deepEqual(requests[0].notebookContext, { notebookId: "book-A", studyMode: "learn", l1: "A private notebook context" });
        assert.equal(f.cleared, 0);
        assert.equal([...transport.queue.jobs.values()].reduce((sum, job) => sum + job.providerCalls, 0), sameActor ? 1 : 0);
        if (sameActor) assert.ok(f.thread.conversation.some(message => message.role === "assistant" && message.displayText === "Start from the given quantity."));
      } finally { await f.close(); }
    }
  } finally { globalThis.fetch = previousFetch; }
});

test("actual book chat 403 never refreshes or clears the actor", async () => {
  const previousFetch = globalThis.fetch;
  let requests = 0;
  let refreshed = 0;
  const transport = chatTransport(403, "Must not execute", init => {
    requests++;
    assert.equal(JSON.parse(String(init?.body)).notebookContext.notebookId, "book-A");
  });
  globalThis.fetch = transport.fetchImpl;
  const f = await actualChat(true, true, async () => { refreshed++; return { access_token: "token-A2", user: { id: ownerId } }; });
  try { await f.run(); assert.equal(requests, 1); assert.equal(refreshed, 0); assert.equal(f.cleared, 0); assert.equal(transport.queue.jobs.size, 0); }
  finally { await f.close(); globalThis.fetch = previousFetch; }
});

test("associated book history without current context still binds actor refresh and omits notebook context", async () => {
  const previousFetch = globalThis.fetch;
  try {
    for (const refreshedActor of ["actor-B", ownerId]) {
      const requests: Array<{ bearer: string; body: Record<string, unknown> }> = [];
      const transport = chatTransport(401, "Continue the retained history.", init => {
        requests.push({ bearer: new Headers(init.headers).get("Authorization") || "", body: JSON.parse(String(init.body)) });
      });
      globalThis.fetch = transport.fetchImpl;
      const f = await actualChat(true, true, async () => ({ access_token: refreshedActor === ownerId ? "token-A2" : "token-B", user: { id: refreshedActor } }), false);
      try {
        await f.run();
        assert.deepEqual(requests.map(request => request.bearer), refreshedActor === ownerId ? ["Bearer token-A", "Bearer token-A2"] : ["Bearer token-A"]);
        assert.equal(requests.every(request => !Object.hasOwn(request.body, "notebookContext")), true);
        assert.equal(f.cleared, 0);
      } finally { await f.close(); }
    }
  } finally { globalThis.fetch = previousFetch; }
});

test("ordinary chat and disabled notebook UI keep their original unbound refresh behavior and omit notebook context", async () => {
  const previousFetch = globalThis.fetch;
  try {
    for (const enabled of [false, true]) {
      const requests: Array<{ bearer: string; body: Record<string, unknown> }> = [];
      const transport = chatTransport(401, "An ordinary answer.", init => {
        requests.push({ bearer: new Headers(init.headers).get("Authorization") || "", body: JSON.parse(String(init.body)) });
      });
      globalThis.fetch = transport.fetchImpl;
      const f = await actualChat(enabled, false, async () => ({ access_token: "token-B", user: { id: "actor-B" } }));
      try {
        await f.run();
        assert.deepEqual(requests.map(request => request.bearer), ["Bearer token-A", "Bearer token-B"]);
        assert.equal(requests.every(request => !Object.hasOwn(request.body, "notebookContext")), true);
        assert.equal(f.cleared, 0);
      } finally { await f.close(); }
    }
  } finally { globalThis.fetch = previousFetch; }
});
