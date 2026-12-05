import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { indexedDB } from "fake-indexeddb";
import { mount } from "./support-dom.ts";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import type AccountRuntimeProviders from "../src/app/AccountRuntimeProviders.tsx";
import { useConversationSync } from "../src/cloud/useConversationSync.ts";
import { saveHistorySession } from "../src/localStudyStorage.ts";
import { contentHash, stableJson } from "../shared/conversationCloud.ts";

Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
test("mounted Free account binding enables real R2 text upload but leaves teammate and image gates closed", async () => {
  const ownerId = "free-binding-account";
  await saveHistorySession({ id: "free-history", ownerId, historyType: "chat", messages: [{ id: "free-msg", role: "user", displayText: "Free full transcript" }] });
  const passthrough = ({ children }: any) => children;
  const noop = () => {};
  let runner: (() => Promise<void>) | null = null;
  let bound: any;
  let teammate: any;
  const cloud = { configure: noop, start: async () => {}, stop: noop, setConversationState: noop,
    registerConversationSync: (value: any) => { runner = value; }, registerConversationRestore: noop };
  const backup = { readable: true, expired: false, optIn: true, entitled: true, setStatusError: noop };
  const data = { ready: true, historyReady: true, historySessions: [], refreshLocalStudyData: async () => {}, readLocalRecords: noop, applyCloudRemoteRecords: noop };
  const entitlement = { entitlement: { planKey: "free", effectivePlanKey: "free", features: { cloudBackup: true } }, productMode: "paid", isAdmin: false, wrongBookImageCloudEntitled: false };
  const originalFetch = globalThis.fetch;
  const puts: any[] = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    if (body.action === "list") return Response.json({ ok: true, rows: [], nextOffset: null });
    if (body.action === "get") return Response.json({ ok: true, row: null });
    assert.equal(body.action, "put"); puts.push(body);
    return Response.json({ ok: true, revision: 1, contentHash: await contentHash(stableJson(body.document)) });
  };
  const loaded = await loadRuntimeHook<typeof AccountRuntimeProviders>("src/app/AccountRuntimeProviders.tsx", {
    "src/auth/AuthContext.tsx": { useAuth: () => ({ accessToken: "free-token", user: { id: ownerId }, refreshSession: noop, clearSession: noop }) },
    "src/account/EntitlementProvider.tsx": { EntitlementProvider: passthrough, useEntitlement: () => entitlement },
    "src/study/StudyDataProvider.tsx": { StudyDataProvider: passthrough, useStudyData: () => data },
    "src/backup/useBackupController.tsx": { BackupControllerProvider: passthrough, useBackupRuntime: () => backup },
    "src/cloud/useCloudSyncController.tsx": { CloudSyncControllerProvider: passthrough, useCloudSyncRuntime: () => cloud, useWrongBookImageSyncController: noop },
    "src/cloud/useConversationSync.ts": { useConversationSync: (props: any) => { bound = props; useConversationSync(props); } },
    "src/cloud/useTeammatesSync.ts": { useTeammatesSync: (props: any) => { teammate = props; } },
  });
  let view: Awaited<ReturnType<typeof mount>> | undefined;
  try {
    view = await mount(() => React.createElement(loaded.hook, null, React.createElement("output", null, "free")));
    assert.equal(bound.enabled, true); assert.equal(bound.writable, true); assert.equal(bound.images, false);
    assert.equal(teammate.enabled, false); assert.equal(teammate.writable, false);
    assert.ok(runner);
    await act(async () => { await runner!(); });
    assert.equal(puts.length, 1);
    assert.equal(puts[0].document.imageMode, "text");
    assert.deepEqual(puts[0].document.assets, []);
    assert.equal(puts[0].document.session.messages[0].displayText, "Free full transcript");
  } finally { view?.unmount(); await loaded.close(); globalThis.fetch = originalFetch; }
});
