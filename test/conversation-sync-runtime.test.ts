import test from "node:test";
import assert from "node:assert/strict";
import React, { act, useState } from "react";
import { indexedDB } from "fake-indexeddb";
import { mount } from "./support-dom.ts";
import { useConversationSync } from "../src/cloud/useConversationSync.ts";
import { saveHistorySession } from "../src/localStudyStorage.ts";
import { contentHash, stableJson } from "../shared/conversationCloud.ts";
import { registerMessageTiming } from "../src/ai/studyTiming.ts";
import { createStudyTiming, type StudyTimingEvent } from "../shared/studyTiming.ts";
Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });

test("P4 mounted runtime: no saved state while put pending/failed; manual retry awaits confirmation; disable clears old account state", async () => {
  const session = { id: "mounted", ownerId: "runtime-owner", historyType: "chat", messages: [{ id: "msg-1-runtime", role: "user", displayText: "真实完整文字" }] };
  const events: StudyTimingEvent[] = [];
  registerMessageTiming("msg-1-runtime", createStudyTiming({ runtime: "browser", sink: event => events.push(event) }));
  await saveHistorySession(session, { prune: false });
  const originalFetch = globalThis.fetch;
  const rows = new Map<string, any>();
  let blocked = true;
  let rejectPut: ((error: Error) => void) | undefined;
  let runner: (() => Promise<void>) | null = null;
  let observed: any;
  const cloud: any = { registerConversationSync: (value: any) => { runner = value; } };
  const props: any = { enabled: true, ownerId: session.ownerId, accessToken: "test-token", images: false, writable: true, sessions: [session], refresh: async () => {}, cloud };
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-token");
    if (body.action === "list") return Response.json({ ok: true, rows: [...rows.values()].map(r => r.row), nextOffset: null });
    if (body.action === "get") return Response.json({ ok: true, ...(rows.get(body.conversationId) || { row: null }) });
    assert.equal(body.action, "put");
    if (blocked) return new Promise((_resolve, reject) => {
      rejectPut = reject;
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
    const hash = await contentHash(stableJson(body.document));
    const row = { conversation_id: body.conversationId, revision: body.expectedRevision + 1, content_hash: hash };
    rows.set(body.conversationId, { row, document: body.document });
    return Response.json({ ok: true, revision: row.revision, contentHash: hash });
  };
  function Probe() {
    const [state, setState] = useState<any>({ phase: "disabled", errors: [] });
    cloud.setConversationState = setState;
    observed = state;
    useConversationSync(props);
    return React.createElement("output", { "data-phase": state.phase }, state.phase);
  }
  const view = await mount(() => React.createElement(Probe));
  try {
    assert.equal(observed.phase, "pending");
    let first!: Promise<void>;
    await act(async () => { first = runner!(); first.catch(() => {}); });
    for (let n = 0; n < 100 && !rejectPut; n++) await act(async () => { await new Promise(r => setTimeout(r, 2)); });
    assert.ok(rejectPut);
    assert.equal(view.find("output").getAttribute("data-phase"), "syncing");
    await act(async () => { rejectPut!(new Error("R2 confirmation failed")); await assert.rejects(first); });
    assert.equal(observed.phase, "error");
    assert.ok(!events.some(event => event.stage === "cloud_save"));
    assert.ok(events.some(event => event.stage === "cloud_document_commit" && event.outcome === "error"));
    blocked = false;
    await act(async () => { await runner!(); });
    assert.equal(observed.phase, "saved");
    assert.equal(events.filter(event => event.stage === "cloud_save").length, 1);
    assert.doesNotMatch(JSON.stringify(events), /真实完整文字|test-token|runtime-owner/);
    assert.equal(rows.get("mounted").row.revision, 1);
    assert.equal(rows.get("mounted").document.session.messages[0].displayText, "真实完整文字");
    props.enabled = false;
    await view.rerender();
    assert.equal(observed.phase, "disabled");
    assert.deepEqual(observed.errors, []);
    assert.equal(runner, null);
  } finally { view.unmount(); globalThis.fetch = originalFetch; }
});
