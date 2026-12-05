import test from "node:test";
import assert from "node:assert/strict";
import React, { type ComponentType, type PropsWithChildren } from "react";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { mount, window } from "./support-dom.ts";
import { writeEntitlementCache } from "../src/account/runtimeStorage.ts";
import { featuresForPlan } from "../shared/billing.ts";
import { notebookStudyAccess, notebookStudyAdmissionPending } from "../src/notebookStudy/notebookStudyAccess.ts";

test("real entitlement provider surfaces a cached F11 admission failure and retry replaces it with fresh readonly access", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const target = resolve(root, "src/account/EntitlementProvider.tsx");
  const owner = "notebook-provider-cached-free";
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });
  writeEntitlementCache(owner, { planKey: "free", productMode: "subscriptions", ok: true,
    features: featuresForPlan("free"), notebookStudyAccess: { enabled: true, writable: false } });
  let usageReads = 0;
  const auth = { accessToken: "fixture", user: { id: owner }, refreshSession: async () => null, clearSession() {} };
  const mocks: Record<string, Record<string, unknown>> = {
    "src/auth/AuthContext.tsx": { useAuth: () => auth },
    "src/ai/studyApi.ts": { checkUsage: async () => {
      if (++usageReads === 1) throw Object.assign(new Error("temporary outage"), { reason: "network_error" });
      return { planKey: "free", productMode: "subscriptions", ok: true, features: featuresForPlan("free"),
        notebookStudyAccess: { enabled: true, writable: false } };
    } },
    "src/payment/api.ts": { paymentRequest: async () => ({ isAdmin: false, orders: [] }) },
    "src/account/productModeRequest.ts": { productModeRequest: async () => ({ mode: "subscriptions" }) },
    "src/account/MaxGiftProvider.tsx": { MaxGiftProvider: ({ children }: PropsWithChildren) => children },
    "src/notebookStudy/feature.ts": { notebookStudyUiEnabled: true },
  };
  const key = `__notebookProvider_${crypto.randomUUID()}`;
  const registry = globalThis as unknown as Record<string, unknown>;
  registry[key] = mocks;
  const paths = new Map(Object.keys(mocks).map(path => [resolve(root, path), path]));
  const cacheDir = await mkdtemp(resolve(tmpdir(), "notebook-provider-test-"));
  const vite = await createServer({ root, configFile: false, envFile: false, cacheDir,
    server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [react(), {
      name: "notebook-provider-io-boundaries",
      enforce: "pre",
      resolveId(source, importer) {
        if (importer !== target || !source.startsWith(".")) return;
        const path = paths.get(resolve(dirname(importer), source));
        if (path) return `\0notebook-provider:${path}`;
      },
      load(id) {
        if (!id.startsWith("\0notebook-provider:")) return;
        const path = id.slice("\0notebook-provider:".length);
        return Object.keys(mocks[path]).map(name => `export const ${name} = globalThis[${JSON.stringify(key)}][${JSON.stringify(path)}][${JSON.stringify(name)}];`).join("\n");
      },
    }],
  });
  type Runtime = { entitlement: Record<string, unknown>; entitlementLoadError: string; retryEntitlement: () => Promise<unknown> };
  let runtime!: Runtime;
  try {
    const module = await vite.ssrLoadModule(target) as { EntitlementProvider: ComponentType<PropsWithChildren>; useEntitlement: () => Runtime };
    function Probe() {
      runtime = module.useEntitlement();
      return React.createElement("div", null, runtime.entitlementLoadError,
        runtime.entitlementLoadError ? React.createElement("button", { onClick: () => void runtime.retryEntitlement() }, "Retry") : null);
    }
    const harness = await mount(() => React.createElement(module.EntitlementProvider, null, React.createElement(Probe)));
    try {
      assert.equal(usageReads, 1);
      assert.ok(runtime.entitlementLoadError, "a cache must not turn admission failure into an indefinite empty spinner");
      assert.equal(notebookStudyAdmissionPending("notebooks", true, runtime.entitlement), true);
      assert.equal(Object.hasOwn(runtime.entitlement, "notebookStudyAccess"), false);
      await harness.click("button");
      assert.equal(usageReads, 2);
      assert.equal(runtime.entitlementLoadError, "");
      assert.equal(notebookStudyAdmissionPending("notebooks", true, runtime.entitlement), false);
      assert.deepEqual(notebookStudyAccess(runtime.entitlement), { enabled: true, writable: false });
    } finally { harness.unmount(); }
  } finally {
    await vite.close(); await rm(cacheDir, { recursive: true, force: true });
    delete registry[key]; window.localStorage.removeItem(`msc-entitlement-v1:${owner}`);
    if (storageDescriptor) Object.defineProperty(globalThis, "localStorage", storageDescriptor);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
