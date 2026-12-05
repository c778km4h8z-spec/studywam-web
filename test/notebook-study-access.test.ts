import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createCheckUsageHandler } from "../cloudflare/api/handlers/check-usage.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import { notebookStudyAccess, notebookAccessAfterUsage, notebookStudyAdmissionPending } from "../src/notebookStudy/notebookStudyAccess.ts";
import { routeAccessForTab } from "../src/navigation.ts";
import { featuresForPlan } from "../shared/billing.ts";
import { canManageNotebooks, guardNotebookManagement, type NotebookManagementActions } from "../src/notebookStudy/notebookManagement.ts";
import { entitlementForCache } from "../src/account/runtimeStorage.ts";

const owner = "00000000-0000-4000-8000-000000000001";
type Plan = "free" | "plus" | "pro" | "max" | "lifetime";
function fixture(plan: Plan, { allFree = false, developer = false, localUnlimited = false, enabled = true } = {}) {
  const reads: string[] = [];
  const row = { user_id: owner, plan_key: plan, unlocked: plan === "lifetime", quota_used: 0,
    quota_limit: 1000, period_ends_at: "2100-01-01T00:00:00Z" };
  const client = {
    from(table: string) {
      reads.push(table);
      const filters: Record<string, unknown> = {};
      const query = {
        select() { return query; },
        eq(key: string, value: unknown) { filters[key] = value; return query; },
        not() { return query; }, limit() { return query; }, abortSignal() { return query; },
        async maybeSingle() {
          if (table === "app_settings") return { data: { setting_value: { mode: allFree ? "all_free" : "subscriptions" } }, error: null };
          assert.equal(filters.user_id, owner);
          if (table === "admin_users") return { data: developer ? { user_id: owner } : null, error: null };
          if (table === "usage_entitlements") return { data: row, error: null };
          assert.equal(table, "payment_orders"); return { data: null, error: null };
        },
      };
      return query;
    },
  };
  const handler = createCheckUsageHandler({ getClient: () => client as unknown as SupabaseClient,
    requireUser: async () => ({ id: owner }) as User });
  const env = { NOTEBOOK_STUDY_ENABLED: enabled ? "true" : "false",
    ...(localUnlimited ? { UNLIMITED_MODE: "true", CONTEXT: "dev" } : {}) } as CloudflareEnv;
  const read = async () => {
    const response = await handler(new Request("https://app.test/api/check-usage", {
      method: "POST", body: JSON.stringify({ peek: true, userId: "spoofed" }),
    }), env);
    assert.equal(response.status, 200);
    return response.json();
  };
  return { read, reads };
}

test("enabled usage reads report actual notebook permission for all four plans, lifetime and developer", async () => {
  for (const plan of ["free", "plus", "pro", "max", "lifetime"] as const) {
    const f = fixture(plan); const result = await f.read();
    const writable = plan === "max" || plan === "lifetime";
    assert.deepEqual(result.notebookStudyAccess, { enabled: true, writable }, plan);
    assert.equal(result.features.notebookStudy, writable, plan);
    assert.ok(f.reads.includes("admin_users"));
    assert.ok(!f.reads.some(table => table.startsWith("notebook_")), "usage admission must not read new notebook tables");
  }
  const developer = await fixture("free", { developer: true }).read();
  assert.deepEqual(developer.notebookStudyAccess, { enabled: true, writable: true });
});

test("site-free grants F11 to free accounts while local-unlimited keeps actual account gate", async () => {
  for (const options of [{ allFree: true }, { localUnlimited: true }]) {
    const free = await fixture("free", options).read();
    assert.deepEqual(free.notebookStudyAccess, { enabled: true, writable: Boolean(options.allFree) });
    assert.equal(free.features.notebookStudy, Boolean(options.allFree));
    const max = await fixture("max", options).read();
    assert.deepEqual(max.notebookStudyAccess, { enabled: true, writable: true });
    const developer = await fixture("free", { ...options, developer: true }).read();
    assert.deepEqual(developer.notebookStudyAccess, { enabled: true, writable: true });
  }
});

test("disabled usage keeps the old site-free/local-unlimited shapes and skips extra account reads", async () => {
  for (const options of [{ allFree: true }, { localUnlimited: true }]) {
    const f = fixture("free", { ...options, enabled: false });
    const result = await f.read();
    assert.equal(Object.hasOwn(result, "notebookStudyAccess"), false);
    assert.equal(result.features.notebookStudy, true, "preserve the old generic feature result while disabled");
    assert.deepEqual(f.reads, options.allFree ? ["app_settings"] : []);
  }
});

test("frontend trusts only explicit server admission and a usage settlement can tighten but never grant access", () => {
  assert.deepEqual(notebookStudyAccess({}), { enabled: false, writable: false });
  assert.deepEqual(notebookStudyAccess({ notebookStudyAccess: { enabled: "true", writable: true } }), { enabled: false, writable: false });
  const locked = { notebookStudyAccess: { enabled: true, writable: false } };
  const allowed = { notebookStudyAccess: { enabled: true, writable: true } };
  assert.deepEqual(notebookAccessAfterUsage({ features: { notebookStudy: true } }, locked), locked.notebookStudyAccess);
  assert.deepEqual(notebookAccessAfterUsage({ remaining: 90 }, allowed), allowed.notebookStudyAccess);
  assert.deepEqual(notebookAccessAfterUsage({ features: { notebookStudy: false } }, allowed), locked.notebookStudyAccess);
  assert.equal(notebookAccessAfterUsage({ notebookStudyAccess: null }, allowed), null, "a fresh disabled check-usage read clears prior admission");
  assert.deepEqual(notebookAccessAfterUsage({ notebookStudyAccess: allowed.notebookStudyAccess }, locked), allowed.notebookStudyAccess);
});

test("notebook preview makes the enabled free upgrade page reachable while old and unrelated gates stay intact", () => {
  const free = { features: featuresForPlan("free"), permissionsReady: true };
  assert.equal(routeAccessForTab("notebooks", free).allowed, false, "default/off preserves the previous page gate");
  assert.equal(routeAccessForTab("notebooks", { ...free, notebookStudyPreview: true }).allowed, true);
  assert.equal(routeAccessForTab("explain", { ...free, notebookStudyPreview: true }).allowed, false);
  assert.equal(free.features.wrongBook, false); assert.equal(free.features.flashcards, false);
  for (const entitlement of [null, {}, { notebookStudyAccess: null }, { notebookStudyAccess: { enabled: false, writable: true } }]) {
    const preview = notebookStudyAccess(entitlement).enabled;
    assert.equal(routeAccessForTab("notebooks", { ...free, notebookStudyPreview: preview }).allowed, false, "pending/server-disabled cannot opt into preview");
  }
  const readonly = { notebookStudyAccess: { enabled: true, writable: false } };
  assert.equal(routeAccessForTab("notebooks", { ...free, notebookStudyPreview: notebookStudyAccess(readonly).enabled }).allowed, true);
  assert.equal(routeAccessForTab("notebooks", { ...free, permissionsReady: false }).allowed, true, "leave the existing pending gate unchanged");
});

test("preview-only notebook callbacks cannot create, edit, delete or move content, including retained callbacks after downgrade", async () => {
  const calls: string[] = [];
  const book = { id: "book", name: "Book", cover: "plain" as const, sections: [], sortOrder: 0, createdAt: "2026-10-13", updatedAt: "2026-10-13" };
  const bool = (kind: string) => () => { calls.push(kind); return true; };
  const actions: NotebookManagementActions = {
    create: () => { calls.push("create"); return book; }, rename: bool("rename"), changeCover: bool("cover"), reorder: bool("reorder"),
    addSection: () => { calls.push("section"); return { id: "section", name: "Section", sortOrder: 0 }; },
    renameSection: bool("rename-section"), reorderSections: bool("reorder-sections"), removeSection: bool("remove-section"),
    move: bool("move"), deleteEmpty: bool("delete-empty"), deleteAndMove: bool("delete-move"), deleteWithContents: async () => { calls.push("delete-contents"); return true; },
  };
  let allowed = canManageNotebooks(true, false, false);
  const guarded = guardNotebookManagement(actions, () => allowed);
  assert.equal(guarded.create("New"), null); assert.equal(guarded.rename("book", "New"), false);
  assert.equal(guarded.changeCover("book", "ruled"), false); assert.equal(guarded.reorder("book", 1), false);
  assert.equal(guarded.addSection("book", "New"), null); assert.equal(guarded.renameSection("book", "section", "New"), false);
  assert.equal(guarded.reorderSections("book", ["section"]), false); assert.equal(guarded.removeSection("book", "section"), false);
  assert.equal(guarded.move({ entryIds: ["wrong"], cardIds: ["card"], notebookId: "other" }), false);
  assert.equal(guarded.deleteEmpty("book"), false); assert.equal(guarded.deleteAndMove("book", "other"), false);
  assert.equal(await guarded.deleteWithContents("book"), false); assert.deepEqual(calls, []);
  assert.equal(canManageNotebooks(false, false, false), true, "disabled F11 leaves existing F9 controls unchanged");
  assert.equal(canManageNotebooks(true, true, false), true); assert.equal(canManageNotebooks(true, false, true), true);
  allowed = true; assert.equal(guarded.rename("book", "Allowed"), true);
  allowed = false; assert.equal(guarded.rename("book", "After downgrade"), false);
  assert.deepEqual(calls, ["rename"]);
});

test("cached free notebook admission stays pending on reload or recoverable read error; explicit server-off is known", () => {
  const fresh = { planKey: "free", features: featuresForPlan("free"), notebookStudyAccess: { enabled: true, writable: false } };
  const cached = entitlementForCache(fresh);
  assert.ok(cached);
  assert.equal(Object.hasOwn(cached, "notebookStudyAccess"), false, "do not persist the trusted admission decision");
  assert.equal(notebookStudyAdmissionPending("notebooks", true, cached), true);
  assert.equal(notebookStudyAdmissionPending("notebooks", true, null), true);
  assert.equal(notebookStudyAdmissionPending("notebooks", false, cached), false);
  assert.equal(notebookStudyAdmissionPending("chat", true, cached), false);
  assert.equal(notebookStudyAdmissionPending("notebooks", true, fresh), false);
  const afterRecoverableReadError = { ...cached, entitlementLoadError: "temporary connection failure" };
  assert.equal(notebookStudyAdmissionPending("notebooks", true, afterRecoverableReadError), true, "keep the cached decision pending so App shows its existing error/retry surface");
  const disabled = { ...cached, notebookStudyAccess: null };
  assert.equal(notebookStudyAdmissionPending("notebooks", true, disabled), false);
  assert.equal(routeAccessForTab("notebooks", { features: disabled.features, permissionsReady: true,
    notebookStudyPreview: notebookStudyAccess(disabled).enabled }).allowed, false);
});
