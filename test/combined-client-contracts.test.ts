import test from "node:test";
import assert from "node:assert/strict";
import React, { act, type ComponentType, type PropsWithChildren } from "react";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { indexedDB } from "fake-indexeddb";
import { mount, window } from "./support-dom.ts";
import { featuresForPlan } from "../shared/billing.ts";
import { stableJson, conversationOperationId } from "../shared/conversationCloud.ts";
import { validateConversation as validateLegacyConversation } from "./fixtures/pre-notebook-study-conversation.ts";
import { buildConversationDocument } from "../src/cloud/conversationSync.ts";
import { readAllHistorySessionsRaw, reserveHistoryWrite, saveHistorySession } from "../src/localStudyStorage.ts";
import { readEntitlementCache, writeEntitlementCache } from "../src/account/runtimeStorage.ts";
import { ACCOUNT_LOCAL_STORAGE_KEYS, accountStorageKey, writeAccountStorageValue } from "../src/account/localAccountStorage.ts";
import { notebookStudyAccess, notebookStudyAdmissionPending } from "../src/notebookStudy/notebookStudyAccess.ts";

Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });

test("combined T6 placement survives a fenced legacy save while stale writes cannot change P4 bytes or another account", async () => {
  const owner = "combined-placement-owner", other = "combined-placement-other", id = "same-history";
  const source = { ownerId: owner, id, historyType: "chat", notebookId: "combined-book", studyMode: "learn" as const,
    updatedAt: "2026-10-13T00:00:00Z", cloudCanonical: true,
    messages: [{ id: "student", role: "user", displayText: "Why does this work?" },
      { id: "reply", role: "assistant", displayText: "Recall the definition first." }] };
  await saveHistorySession(source, { prune: false });
  await saveHistorySession({ ...source, ownerId: other, notebookId: "other-book" }, { prune: false });
  const before = await buildConversationDocument(source, false, async () => null);
  const stale = await reserveHistoryWrite(owner, id);
  const accepted = await reserveHistoryWrite(owner, id);
  const { notebookId: _book, studyMode: _mode, ...legacy } = source;
  await saveHistorySession(legacy, { prune: false, writeTicket: accepted });
  await assert.rejects(saveHistorySession({ ...legacy, notebookId: "wrong-book", messages: [{ id: "reply", role: "assistant", displayText: "Late partial" }] },
    { prune: false, writeTicket: stale }), { code: "history_write_superseded" });
  const saved = (await readAllHistorySessionsRaw(owner)).find(row => row.id === id)!;
  assert.equal(saved.notebookId, source.notebookId);
  assert.equal(saved.studyMode, source.studyMode);
  assert.equal(saved.cloudCanonical, true);
  assert.deepEqual(saved.messages, source.messages);
  assert.equal((await readAllHistorySessionsRaw(other)).find(row => row.id === id)!.notebookId, "other-book");
  const after = await buildConversationDocument(saved, false, async () => null);
  validateLegacyConversation(after.document);
  assert.equal(stableJson(after.document), stableJson(before.document), "local fences and retained placement must not change immutable P4 bytes");
  assert.equal(after.hash, before.hash);
  assert.deepEqual(after.placement, before.placement);
  assert.equal(await conversationOperationId(id, 2, after.hash, after.placement),
    await conversationOperationId(id, 2, before.hash, before.placement));
  assert.doesNotMatch(stableJson(after.document), /history_write_fence|history-write:|writeTicket|combined-book/);
  await saveHistorySession({ ...legacy, notebookId: null, studyMode: null }, { prune: false });
  const cleared = (await readAllHistorySessionsRaw(owner)).find(row => row.id === id)!;
  assert.equal(cleared.notebookId, null, "an explicit clear remains distinct from an old writer's omitted field");
  assert.equal(cleared.studyMode, null);
  await assert.rejects(saveHistorySession(source, { prune: false, writeTicket: accepted }), { code: "history_write_superseded" });
});

test("combined search and notebook admission coexist, revoke independently, and reject an old-account refresh after switching", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const target = resolve(root, "src/account/EntitlementProvider.tsx");
  const owners = ["combined-admission-a", "combined-admission-b"];
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });
  for (const owner of owners) {
    writeEntitlementCache(owner, { planKey: "max", ok: true, productMode: "subscriptions", features: featuresForPlan("max"),
      webSearchEnabled: true, notebookStudyAccess: { enabled: true, writable: true } });
    writeAccountStorageValue(owner, ACCOUNT_LOCAL_STORAGE_KEYS.webSearchMode, "on");
    const cached = readEntitlementCache(owner);
    assert.ok(cached);
    assert.equal(Object.hasOwn(cached, "notebookStudyAccess"), false);
    assert.equal(Object.hasOwn(cached, "webSearchEnabled"), false);
  }
  let auth = { accessToken: "combined-token-a", user: { id: owners[0] }, refreshSession: async () => null, clearSession() {} };
  const calls: Array<{ token: string; resolve: (result: Record<string, unknown>) => void }> = [];
  const mocks: Record<string, Record<string, unknown>> = {
    "src/auth/AuthContext.tsx": { useAuth: () => auth },
    "src/ai/studyApi.ts": { checkUsage: (token: string) => new Promise(resolve => calls.push({ token, resolve })) },
    "src/payment/api.ts": { paymentRequest: async () => ({ isAdmin: false, orders: [] }) },
    "src/account/productModeRequest.ts": { productModeRequest: async () => ({ mode: "subscriptions" }) },
    "src/account/MaxGiftProvider.tsx": { MaxGiftProvider: ({ children }: PropsWithChildren) => children },
    "src/notebookStudy/feature.ts": { notebookStudyUiEnabled: true },
  };
  const key = `__combinedAdmission_${crypto.randomUUID()}`;
  const registry = globalThis as unknown as Record<string, unknown>;
  registry[key] = mocks;
  const paths = new Map(Object.keys(mocks).map(path => [resolve(root, path), path]));
  const cacheDir = await mkdtemp(resolve(tmpdir(), "combined-client-contracts-"));
  const vite = await createServer({ root, configFile: false, envFile: false, cacheDir,
    server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [react(), {
      name: "combined-admission-platform-boundaries", enforce: "pre",
      resolveId(source, importer) {
        if (importer !== target || !source.startsWith(".")) return;
        const path = paths.get(resolve(dirname(importer), source));
        if (path) return `\0combined-admission:${path}`;
      },
      load(id) {
        if (!id.startsWith("\0combined-admission:")) return;
        const path = id.slice("\0combined-admission:".length);
        return Object.keys(mocks[path]).map(name => `export const ${name} = globalThis[${JSON.stringify(key)}][${JSON.stringify(path)}][${JSON.stringify(name)}];`).join("\n");
      },
    }],
  });
  type Runtime = { entitlement: Record<string, unknown>; refreshEntitlement: () => Promise<unknown>; applyUsageResult: (result: Record<string, unknown>) => unknown };
  type Preference = { currentSearchChoice: () => boolean; useSearchAvailability: () => boolean; bindSearchOwner: (owner: string | null) => void };
  let runtime!: Runtime, searchAvailable = false;
  const usage = (extra: Record<string, unknown>) => ({ planKey: "max", productMode: "subscriptions", ok: true, features: featuresForPlan("max"), ...extra });
  try {
    const module = await vite.ssrLoadModule(target) as { EntitlementProvider: ComponentType<PropsWithChildren>; useEntitlement: () => Runtime };
    const preference = await vite.ssrLoadModule(resolve(root, "src/search/searchPreference.ts")) as Preference;
    function Probe() {
      runtime = module.useEntitlement();
      searchAvailable = preference.useSearchAvailability();
      return React.createElement("div", null, String(searchAvailable));
    }
    const harness = await mount(() => React.createElement(module.EntitlementProvider, null, React.createElement(Probe)));
    const finish = async (index: number, result: Record<string, unknown>) => {
      await act(async () => calls[index].resolve(result));
      await harness.rerender();
    };
    try {
      assert.equal(calls[0].token, "combined-token-a");
      assert.equal(searchAvailable, false, "stored search selection is not fresh admission");
      assert.equal(preference.currentSearchChoice(), false);
      assert.equal(notebookStudyAdmissionPending("notebooks", true, runtime.entitlement), true);
      await finish(0, usage({ webSearchEnabled: true, notebookStudyAccess: { enabled: true, writable: true } }));
      assert.equal(searchAvailable, true);
      assert.equal(preference.currentSearchChoice(), true);
      assert.deepEqual(notebookStudyAccess(runtime.entitlement), { enabled: true, writable: true });
      await act(async () => { runtime.applyUsageResult(usage({ remaining: 90 })); });
      assert.deepEqual(notebookStudyAccess(runtime.entitlement), { enabled: true, writable: true }, "settlement without admission fields must preserve the fresh notebook decision");
      assert.equal(searchAvailable, true);
      let lateRefresh!: Promise<unknown>;
      await act(async () => { lateRefresh = runtime.refreshEntitlement(); });
      assert.equal(calls[1].token, "combined-token-a");
      auth = { ...auth, accessToken: "combined-token-b", user: { id: owners[1] } };
      await harness.rerender();
      assert.equal(calls[2].token, "combined-token-b");
      assert.equal(searchAvailable, false);
      assert.equal(notebookStudyAdmissionPending("notebooks", true, runtime.entitlement), true);
      await finish(1, usage({ webSearchEnabled: true, notebookStudyAccess: { enabled: true, writable: true }, remaining: 123 }));
      await lateRefresh;
      assert.notEqual(runtime.entitlement.remaining, 123, "old-account refresh cannot publish into the new account");
      assert.equal(searchAvailable, false);
      assert.equal(notebookStudyAdmissionPending("notebooks", true, runtime.entitlement), true);
      await finish(2, usage({ webSearchEnabled: false }));
      assert.equal(Object.hasOwn(runtime.entitlement, "notebookStudyAccess"), true);
      assert.equal(runtime.entitlement.notebookStudyAccess, null, "a fresh legacy/off response explicitly clears old notebook admission");
      assert.deepEqual(notebookStudyAccess(runtime.entitlement), { enabled: false, writable: false });
      assert.equal(notebookStudyAdmissionPending("notebooks", true, runtime.entitlement), false);
      assert.equal(searchAvailable, false);
      auth = { ...auth, accessToken: "combined-token-a", user: { id: owners[0] } };
      await harness.rerender();
      assert.equal(searchAvailable, false, "returning to an account still requires a fresh server read");
      assert.equal(notebookStudyAdmissionPending("notebooks", true, runtime.entitlement), true);
      await finish(3, usage({ webSearchEnabled: true, notebookStudyAccess: { enabled: false, writable: true } }));
      assert.equal(searchAvailable, true);
      assert.deepEqual(notebookStudyAccess(runtime.entitlement), { enabled: false, writable: false });
      let readonlyRefresh!: Promise<unknown>;
      await act(async () => { readonlyRefresh = runtime.refreshEntitlement(); });
      await finish(4, usage({ webSearchEnabled: false, notebookStudyAccess: { enabled: true, writable: false } }));
      await readonlyRefresh;
      assert.equal(searchAvailable, false);
      assert.deepEqual(notebookStudyAccess(runtime.entitlement), { enabled: true, writable: false });
      const cached = readEntitlementCache(owners[0]);
      assert.ok(cached);
      assert.equal(Object.hasOwn(cached, "notebookStudyAccess"), false);
      assert.equal(Object.hasOwn(cached, "webSearchEnabled"), false);
    } finally {
      harness.unmount();
      preference.bindSearchOwner(null);
    }
  } finally {
    await vite.close(); await rm(cacheDir, { recursive: true, force: true });
    delete registry[key];
    for (const owner of owners) {
      window.localStorage.removeItem(`msc-entitlement-v1:${owner}`);
      window.localStorage.removeItem(accountStorageKey(owner, ACCOUNT_LOCAL_STORAGE_KEYS.webSearchMode));
    }
    if (storageDescriptor) Object.defineProperty(globalThis, "localStorage", storageDescriptor);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
