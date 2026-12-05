import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";

// The real guard, router and route policy; only the entitlement context is replaced.
const fixture: { value: Record<string, unknown> } = { value: {} };
Object.assign(globalThis, { __guardFixture: fixture });
const vite = await createServer({
  server: { middlewareMode: true }, appType: "custom", logLevel: "silent",
  plugins: [{ name: "guard-entitlement", enforce: "pre", load(id) {
    if (id.endsWith("/src/account/EntitlementProvider.tsx")) return "export const useEntitlement = () => globalThis.__guardFixture.value;";
    return undefined;
  } }],
});
test.after(async () => { await vite.close(); });
const { RouteAccessGuard } = await vite.ssrLoadModule("/src/app/routeGuards.tsx");
const { MemoryRouter, useLocation } = await vite.ssrLoadModule("react-router-dom");

const freeCache = { effectivePlanKey: "free", planKey: "free", features: {}, accessMode: "free" };

test("缓存说免费、服务端还没确认时不跳走付费页；确认仍是免费才跳到订阅页（审计 F3）", async () => {
  let path = "";
  const notices: string[] = [];
  const Where = () => { path = useLocation().pathname; return null; };
  fixture.value = { entitlement: freeCache, entitlementConfirmed: false, allFreeMode: false, isAdmin: false, isAdminReady: true,
    setSubscriptionNotice: (notice: string) => notices.push(notice) };
  const view = await mount(() => React.createElement(MemoryRouter, { initialEntries: ["/wrong-book"] },
    React.createElement(RouteAccessGuard), React.createElement(Where)));
  try {
    assert.equal(path, "/wrong-book", "Waits for the server instead of acting on the cache");
    assert.equal(notices.length, 0);
    fixture.value = { ...fixture.value, entitlementConfirmed: true };
    await view.rerender();
    assert.equal(path, "/subscription", "Confirmed Free: the locked page redirects as before");
    assert.equal(notices.length, 1);
  } finally { view.unmount(); }
});
