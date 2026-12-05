import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "vite";
import { awaitWithAbort, fetchWithAuthRetry } from "../src/auth/sessionRequest.ts";

test("combined abort: a pre-aborted request invokes neither fetch nor session refresh", async () => {
  const controller = new AbortController(), reason = new DOMException("Observer detached", "AbortError");
  controller.abort(reason);
  let requests = 0, refreshes = 0;
  await assert.rejects(fetchWithAuthRetry("/api/study-reply-status?jobId=owned", {
    signal: controller.signal,
    fetchImpl: async () => { requests++; throw new Error("Detached request must not reach transport"); },
    getSession: async () => { refreshes++; return { access_token: "synthetic" }; },
  }), error => error === reason);
  assert.equal(requests, 0); assert.equal(refreshes, 0);
});

test("combined abort: a pre-created promise remains observed after immediate cancellation", async () => {
  const controller = new AbortController(), reason = new DOMException("Observer detached", "AbortError");
  controller.abort(reason);
  let rejectInput!: (error: Error) => void, subscriptions = 0;
  const input = new Promise<void>((_resolve, reject) => { rejectInput = reject; });
  const then = input.then.bind(input);
  input.then = ((...args: Parameters<typeof input.then>) => { subscriptions++; return then(...args); }) as typeof input.then;
  const unhandled: unknown[] = [], observe = (error: unknown) => { unhandled.push(error); };
  process.on("unhandledRejection", observe);
  try {
    await assert.rejects(awaitWithAbort(input, controller.signal), error => error === reason);
    assert.equal(subscriptions, 1, "the already-running input must have both outcome handlers before cancellation returns");
    rejectInput(new Error("Late transport failure"));
    await nextTurn();
    assert.deepEqual(unhandled, [], "late failure after cancellation cannot escape the observed input");
  } finally { process.off("unhandledRejection", observe); }
});

test("combined abort: active business failures retain their original rejection", async () => {
  const failure = new Error("Business permission denied");
  await assert.rejects(awaitWithAbort(Promise.reject(failure), new AbortController().signal), error => error === failure);
});

for (const blockedStage of ["initial history", "prepare", "current record", "current history"] as const) {
  test(`combined durable: detach during ${blockedStage} cannot create a status, submit or cancel request`, async () => {
    const controller = new AbortController(), reason = new DOMException("Observer detached", "AbortError");
    const session = { id: "owned-session", messages: [] }, identity = { ownerId: "synthetic-owner", sessionId: session.id,
      studentMessageId: "student", replyMessageId: "assistant", kind: "reply" as const, snapshot: {} };
    const record = { version: 1, ...identity, generationKey: "owned-session:student", jobId: "11111111-1111-4111-8111-111111111111",
      mode: "explain", state: "pending", body: { messages: [] }, createdAt: Date.now() };
    let entered!: () => void, release!: () => void;
    const storageEntered = new Promise<void>(resolveEntered => { entered = resolveEntered; });
    const storageReleased = new Promise<void>(resolveReleased => { release = resolveReleased; });
    const hold = async () => { entered(); await storageReleased; };
    let historyReads = 0, recordReads = 0;
    const key = `__combinedAbortBoundary_${crypto.randomUUID()}`;
    const registry = globalThis as unknown as Record<string, any>;
    registry[key] = {
      readHistorySessionRaw: async () => {
        historyReads++;
        if (blockedStage === "initial history" && historyReads === 1 || blockedStage === "current history" && historyReads === 2) await hold();
        return session;
      },
      prepareReplyRecovery: async () => { if (blockedStage === "prepare") await hold(); return record; },
      getReplyRecovery: async () => { recordReads++; if (blockedStage === "current record" && recordReads === 1) await hold(); return record; },
    };
    const target = resolve("src/ai/durableStudyReply.ts"), cacheDir = await mkdtemp(join(tmpdir(), "studywam-abort-boundary-"));
    const vite = await createServer({ configFile: false, envFile: false, cacheDir, appType: "custom", logLevel: "silent",
      server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [{ name: "combined-abort-storage-barrier", enforce: "pre",
        resolveId(source, importer) {
          if (importer !== target) return;
          if (source === "../localStudyStorage.ts") return "\0combined-abort:history";
          if (source === "./replyRecoveryStorage.ts") return "\0combined-abort:record";
        },
        load(id) {
          if (id === "\0combined-abort:history") return `export * from ${JSON.stringify(resolve("src/localStudyStorage.ts"))}; export const readHistorySessionRaw = globalThis[${JSON.stringify(key)}].readHistorySessionRaw;`;
          if (id === "\0combined-abort:record") return `export * from ${JSON.stringify(resolve("src/ai/replyRecoveryStorage.ts"))}; export const prepareReplyRecovery = globalThis[${JSON.stringify(key)}].prepareReplyRecovery; export const getReplyRecovery = globalThis[${JSON.stringify(key)}].getReplyRecovery;`;
        },
      }] });
    const requests: string[] = [];
    try {
      const { durableStudyReply } = await vite.ssrLoadModule(target);
      const running = durableStudyReply({ messages: [] }, identity, record.generationKey, "explain", async (path: string) => {
        requests.push(path); throw new Error("Detached observer must not execute any custom transport callback");
      }, { signal: controller.signal });
      const rejected = assert.rejects(running, error => error === reason);
      await storageEntered;
      controller.abort(reason); release();
      await rejected;
      assert.deepEqual(requests, [], "storage resumption cannot start even a custom callback that ignores cancellation");
    } finally { release(); delete registry[key]; await vite.close(); await rm(cacheDir, { recursive: true, force: true }); }
  });
}
