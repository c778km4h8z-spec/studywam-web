import test from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import React, { act, useState } from "react";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mount } from "./support-dom.ts";
import { persistFixtureHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import type UseSolveType from "../src/solve/useSolveSession.ts";
import type { SolveSessionDeps } from "../src/solve/useSolveSession.ts";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, envFile: false,
  plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
  optimizeDeps: { noDiscovery: true, include: [] } });
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts") as { default: typeof UseSolveType };
test.after(() => vite.close());

type Api = ReturnType<typeof UseSolveType>;
type Snapshot = Parameters<SolveSessionDeps["persistHistorySnapshot"]>[0];
const noop = () => {};

function deferred<T = void>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

test("solve first send: the request goes out after a front-half-only save and later saves stay full", async () => {
  let api!: Api; let owner = `owner-${crypto.randomUUID()}`;
  const payloads: Array<{ deferMaintenance?: boolean }> = [];
  const gate = deferred<boolean>();
  const order: string[] = [];
  const original = globalThis.fetch;
  const queue = wrapDurableStudyFetch(async () => { order.push("request"); return Response.json({ text: "ok reply" }); }, { stream: false });
  globalThis.fetch = async (url, init = {}) => queue(url, init);
  const questionQueue: SolveSessionDeps["questionQueue"] = { pendingQuestions: null, doneIds: [], selectedQuestionIds: [],
    source: { text: "", images: [] }, setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop };
  function Probe() {
    const [problemText, setProblemText] = useState("A question");
    api = useSolve({ accessToken: "t", user: { id: owner }, refreshSession: async () => ({ access_token: "t" }), clearSession: noop,
      allFreeMode: true, isAdmin: false, applyUsageResult: noop, setSubscriptionNotice: noop, maxImagesThisTurn: 4,
      subject: "math", defaultSolveSubject: "math", defaultSubject: "math", tab: "solve", handleSubjectChange: noop, handleTabChange: noop,
      problemText, setProblemText, setChatInput: noop, setClassificationEditorEntryId: noop, setStopConfirmAction: noop,
      historyOwnerId: owner, historySessions: [], restoreHistoryMessages: async session => session.messages,
      persistedImageStateFromSession: () => ({ persistedMessageImageIds: {} }), canPersistHistory: () => true,
      persistHistorySnapshot: async payload => {
        payloads.push({ ...(payload.deferMaintenance ? { deferMaintenance: true } : {}) });
        if (payload.deferMaintenance) { order.push("front-half"); await gate.promise; order.push("front-half-done"); }
        await persistFixtureHistory(payload.ownerId || owner, payload.session, payload.messages);
        return true;
      },
      makeSessionId: () => "sess-1", questionQueue });
    return React.createElement("div", null, "x");
  }
  const view = await mount(() => React.createElement(Probe));
  try {
    const turn = act(async () => { await api.runTurn("", true); });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(order, ["front-half"], "request waits only for the front half");
    gate.resolve(true);
    await turn;
    assert.ok(order.indexOf("request") > order.indexOf("front-half-done"));
    assert.equal(payloads[0].deferMaintenance, true, "pre-send save is front half only");
    assert.ok(payloads.length >= 2 && payloads.slice(1).every(p => !p.deferMaintenance), "the reply-end save stays complete");
  } finally { view.unmount(); globalThis.fetch = original; }
});
