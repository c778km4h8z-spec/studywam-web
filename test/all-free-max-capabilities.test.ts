import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { allFreeEntitlementResult as nativeAllFree } from "../cloudflare/api/entitlement.ts";
import { allFreeEntitlementResult as compatAllFree } from "../cloudflare/compat/check-usage.js";
import { resolveEffectiveEntitlement } from "../shared/effectiveEntitlement.ts";
import { usageServerCopy } from "../shared/copy/serverUsage.ts";
import { memoryLimitForPlan } from "../shared/learningMemory.ts";
import { conversationAccess } from "../cloudflare/api/handlers/conversations.ts";
import { multiplayerRetention } from "../cloudflare/api/handlers/multiplayer-rooms.ts";
import { loadMemoryAccess } from "../cloudflare/api/memory/service.ts";
import { mcpAccessAllowed } from "../cloudflare/api/mcp/access.ts";
import { loadNotebookStudyAccess } from "../cloudflare/api/notebookStudy/settings.ts";

const userId = "00000000-0000-4000-8000-000000000001";

function freeAccount(mode: "all_free" | "subscriptions") {
  const reads: string[] = [];
  const client = {
    from(table: string) {
      reads.push(table);
      const query = {
        select: () => query, eq: () => query, not: () => query, limit: () => query, abortSignal: () => query,
        maybeSingle: async () => ({ data: table === "app_settings" ? { setting_value: { mode } }
          : table === "usage_entitlements" ? { plan_key: "free", quota_limit: 20, quota_used: 0 } : null, error: null }),
      };
      return query;
    },
  };
  return { client: client as unknown as SupabaseClient, reads };
}

test("native and compat all-free helpers expose identical unlimited Max capabilities", () => {
  const max = resolveEffectiveEntitlement({ plan_key: "max" });
  for (const model of max.allowedModels) {
    const native = nativeAllFree(model);
    const compat = compatAllFree(model);
    assert.deepEqual(native, compat);
    for (const key of ["basePlanKey", "currentPlanKey", "storedPlanKey", "effectivePlanKey", "planKey"] as const) {
      assert.equal(native[key], "max", key);
    }
    assert.equal(native.accessMode, "site_free");
    assert.equal(native.productMode, "all_free");
    assert.equal(native.planLabel, usageServerCopy.allFree);
    assert.deepEqual(native.features, max.features);
    assert.deepEqual(native.allowedModels, max.allowedModels);
    assert.deepEqual(native.selectableModels, max.allowedModels);
    assert.deepEqual(native.modelAvailability, max.modelAvailability);
    assert.equal(native.maxImagesPerTurn, max.maxImagesPerTurn);
    assert.equal(native.canStoreWrongBookImages, true);
    assert.equal(native.ok, true);
    assert.equal(native.quotaLimit, null);
    assert.equal(native.remaining, null);
    assert.deepEqual(native.quota, { ...max.quota, limit: null, remaining: null, remainingPercent: null });
  }
});

test("a real free account gains Max cloud and study gates in all-free; subscriptions restore free rules", async () => {
  for (const mode of ["all_free", "subscriptions"] as const) {
    const fixture = freeAccount(mode);
    const expected = mode === "all_free";
    assert.deepEqual(await conversationAccess(fixture.client, userId), {
      writable: true, images: expected, teammatesWritable: expected,
    });
    assert.equal(await multiplayerRetention(fixture.client, userId), expected ? 90 : 7);
    assert.equal(await mcpAccessAllowed(fixture.client, userId), expected);
    assert.deepEqual(await loadNotebookStudyAccess(fixture.client, userId), { writable: expected });
    const memory = await loadMemoryAccess(fixture.client, userId);
    assert.equal(memory.limit, memoryLimitForPlan(expected ? "max" : "free"));
    assert.equal(memory.planKey, expected ? "max" : "free");
    assert.equal(memory.developer, false);
    if (expected) assert.deepEqual(fixture.reads, Array(5).fill("app_settings"), "all-free needs no paid entitlement reads");
    else assert.ok(fixture.reads.includes("usage_entitlements"), "subscriptions must read the real plan");
  }
});
