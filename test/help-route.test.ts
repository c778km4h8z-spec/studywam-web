import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";
import { renderToString } from "react-dom/server";
import { helpCenterEnabled } from "../shared/runtimeFlags.ts";
import { resolveRoutePath } from "../src/app/routePolicy.ts";
import { renderRouteAtPath } from "./support-route-render.ts";

test("help gate accepts only explicit true and leaves the default route table unchanged", () => {
  for (const value of [undefined, null, false, true, 1, "1", "TRUE", "false", " true "]) {
    assert.equal(helpCenterEnabled({ VITE_HELP_CENTER_ENABLED: value }), false);
  }
  assert.equal(helpCenterEnabled({ VITE_HELP_CENTER_ENABLED: "true" }), true);
  assert.deepEqual(resolveRoutePath("/help"), { tab: "solve", canonicalPath: "/", isCanonical: false });
});

test("enabled help is canonical, account-owned, independent of entitlement and rendered by the real route table", async () => {
  const vite = await createServer({ envFile: false, define: { "import.meta.env.VITE_HELP_CENTER_ENABLED": '"true"' },
    server: { middlewareMode: true }, appType: "custom" });
  try {
    const navigation = await vite.ssrLoadModule("/src/navigation.ts");
    const config = await vite.ssrLoadModule("/src/app/routeConfig.ts");
    const policy = await vite.ssrLoadModule("/src/app/routePolicy.ts");
    assert.equal(navigation.tabForPath("/help"), "help");
    assert.equal(navigation.pathForTab("help"), "/help");
    assert.equal(config.primaryTabForRoute("help"), "mine");
    assert.equal(navigation.routeAccessForTab("help", { permissionsReady: true, features: {} }).allowed, true);
    assert.deepEqual(policy.resolveRoutePath("/help/"), { tab: "help", canonicalPath: "/help", isCanonical: false });
    const html = await renderRouteAtPath(vite, "/help", {});
    for (const id of ["study", "teacherTeammates", "multiplayer", "notebooks", "review", "memory", "plans", "data", "platforms", "faq", "feedback"]) {
      assert.ok(html.includes(`id="help-${id}"`), id);
    }
    assert.match(html, /href="\/settings#feedback"/);
    assert.match(html, /href="\/backup"/);
    assert.match(html, /href="\/teammates"/);
    assert.match(html, /href="\/memory"/);
    assert.match(html, /同一位 AI 老师/);
    assert.match(html, /认识真人同学之后，可以联机一起练几题/);
    assert.match(html, /对话节点区分待答/);
    assert.match(html, /href="\/account\?studywam-connections=1"/);
  } finally { await vite.close(); }
});

test("public help renders the complete shell and login/feedback links without an account provider", async () => {
  const vite = await createServer({ envFile: false, define: { "import.meta.env.VITE_HELP_CENTER_ENABLED": '"true"' },
    server: { middlewareMode: true }, appType: "custom" });
  try {
    const { default: PublicHelp } = await vite.ssrLoadModule("/src/help/PublicHelp.tsx");
    const html = renderToString(React.createElement(MemoryRouter, { initialEntries: ["/help"] }, React.createElement(PublicHelp)));
    assert.match(html, /msc-desktop-sidebar/);
    assert.match(html, /msc-mobile-menu/);
    assert.match(html, /help-page/);
    assert.match(html, /href="\/"/);
    assert.match(html, /href="\/settings#feedback"/);
    assert.doesNotMatch(html, /href="\/backup"/);
    assert.doesNotMatch(html, /href="\/teammates"/);
    assert.doesNotMatch(html, /href="\/memory"/);
    assert.match(html, /id="help-teacherTeammates"/);
    assert.match(html, /id="help-multiplayer"/);
    assert.doesNotMatch(html, /help-onboarding-dialog/);
  } finally { await vite.close(); }
});
