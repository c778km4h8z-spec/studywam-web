import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyNotebookMaterialDeletion, materialDeletionOutcomeText, type MaterialDeletionScope } from "../src/notebookStudy/notebookMaterialDeletion.ts";
import { notebookMaterialsCopy } from "../src/copy/notebookMaterials.ts";
import { createNotebookMaterialsApi } from "../src/notebookStudy/materialsApi.ts";
const book = (id: string) => ({ id, name: id, cover: "ruled" as const, sections: [], sortOrder: 0, createdAt: "2026-10-13T10:00:00Z", updatedAt: "2026-10-13T10:00:00Z" });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
function setup() {
  let scope: MaterialDeletionScope = { ownerId: "owner", writable: true, canManage: true, notebooks: [book("source"), book("target")] };
  const events: string[] = [];
  const api = { async deleteNotebook(id: string) { events.push(`delete:${id}`); return { deleted: true }; }, async moveNotebook(id: string, target: string) { events.push(`move:${id}:${target}`); return { ok: true }; } };
  return { api, events, current: () => scope, set scope(next: MaterialDeletionScope) { scope = next; }, get scope() { return scope; } };
}
test("Remote deletion is confirmed before any local deletion, and successful local removal is expected", async () => {
  const s = setup();
  const result = await applyNotebookMaterialDeletion({ kind: "delete", bookId: "source", api: s.api, current: s.current, applyLocal: () => {
    assert.deepEqual(s.events, ["delete:source"]); s.scope = { ...s.scope, notebooks: [book("target")] }; return true;
  } });
  assert.deepEqual(result, { applied: true, remoteCommitted: true, stale: false });
});
test("Remote move failure never invokes local F9 actions", async () => {
  const s = setup(); s.api.moveNotebook = async () => { throw Error("R2 delete/metadata failed"); };
  await assert.rejects(applyNotebookMaterialDeletion({ kind: "move", bookId: "source", destinationId: "target", api: s.api, current: s.current, applyLocal: () => assert.fail("Unexpected local mutation") }));
});
test("A lost acknowledgement or false remote receipt cannot publish local deletion success", async () => {
  const s = setup(); s.api.deleteNotebook = async () => ({ deleted: false });
  await assert.rejects(applyNotebookMaterialDeletion({ kind: "delete", bookId: "source", api: s.api, current: s.current, applyLocal: () => assert.fail("Unexpected local mutation") }), /material_operation_unconfirmed/);
});
test("Remote committed plus local persistence failure returns truthful partial outcome without inverse move", async () => {
  for (const throws of [false, true]) {
    const s = setup();
    const result = await applyNotebookMaterialDeletion({ kind: "move", bookId: "source", destinationId: "target", api: s.api, current: s.current, applyLocal: () => { if (throws) throw Error("local_quota"); return false; } });
    assert.deepEqual(result, { applied: false, remoteCommitted: true, stale: false }); assert.deepEqual(s.events, ["move:source:target"]);
  }
});
for (const change of ["owner", "writable", "canManage", "source", "destination", "updated", "cancel"] as const) {
  test(`Pending material move refuses stale local mutation after ${change} changes`, async () => {
    const s = setup(), wait = deferred<{ ok: boolean }>();
    s.api.moveNotebook = async () => wait.promise;
    const work = applyNotebookMaterialDeletion({ kind: "move", bookId: "source", destinationId: "target", api: s.api, current: s.current, applyLocal: () => assert.fail("Unexpected stale mutation") });
    if (change === "owner") s.scope = { ...s.scope, ownerId: "different" };
    if (change === "writable" || change === "cancel") s.scope = { ...s.scope, writable: false };
    if (change === "canManage") s.scope = { ...s.scope, canManage: false };
    if (change === "source") s.scope = { ...s.scope, notebooks: [book("target")] };
    if (change === "destination") s.scope = { ...s.scope, notebooks: [book("source")] };
    if (change === "updated") s.scope = { ...s.scope, notebooks: [{ ...book("source"), updatedAt: "newer" }, book("target")] };
    wait.resolve({ ok: true });
    const result = await work;
    assert.deepEqual(result, { applied: false, remoteCommitted: true, stale: true });
    if (change === "updated") assert.equal(materialDeletionOutcomeText(result, "move"), notebookMaterialsCopy.remoteChangedIncomplete);
  });
}
test("Non-writable or absent actors never contact the material API", async () => {
  for (const partial of [{ writable: false }, { ownerId: "" }, { canManage: false }]) {
    const s = setup(); s.scope = { ...s.scope, ...partial };
    const result = await applyNotebookMaterialDeletion({ kind: "delete", bookId: "source", api: s.api, current: s.current, applyLocal: () => assert.fail("Unexpected local mutation") });
    assert.deepEqual(result, { applied: false, remoteCommitted: false, stale: true }); assert.deepEqual(s.events, []);
  }
});
test("The UI keeps original direct synchronous empty/move paths when there is no writable F11 adapter", () => {
  const route = readFileSync(new URL("../src/notebooks/NotebookRoute.tsx", import.meta.url), "utf8");
  assert.match(route, /if \(props.study\?\.canStudy\) \{ void materialFirst\("delete"/);
  assert.match(route, /if \(managementActions.deleteEmpty\(deletingBook.id\)\) closeDelete\(\)/);
  assert.match(route, /if \(managementActions.deleteAndMove\(deletingBook.id, destinationId\)\) \{ closeDelete\(\); navigate\("\/notebooks"\)/);
  assert.match(route, /const notices = props.study \?/);
});
test("SQL book authority rejects a missing payload ID with a null-safe comparison", () => {
  const sql = readFileSync(new URL("../supabase_notebook_materials.sql", import.meta.url), "utf8");
  assert.match(sql, /book.payload->>'id' is distinct from p_notebook_id/);
});

test("A bounded remote timeout aborts its request and never applies a later successful acknowledgement locally", async () => {
  const s = setup(), wait = deferred<{ ok: boolean }>(); let signal: AbortSignal | null = null, applied = 0;
  await assert.rejects(applyNotebookMaterialDeletion({ kind: "move", bookId: "source", destinationId: "target", deadlineMs: 15, current: s.current,
    api: requestSignal => { signal = requestSignal; return { ...s.api, moveNotebook: async () => wait.promise }; }, applyLocal: () => { applied++; return true; } }),
  (cause: any) => cause.reason === "material_operation_timed_out");
  assert.equal((signal as unknown as AbortSignal).aborted, true); assert.equal(applied, 0); assert.equal(s.scope.notebooks.length, 2);
  wait.resolve({ ok: true }); await Promise.resolve(); assert.equal(applied, 0);
});

test("An actor scope abort immediately stops waiting for an old material response", async () => {
  const s = setup(), stop = new AbortController(), wait = deferred<{ deleted: boolean }>(); let captured: AbortSignal | null = null;
  const work = applyNotebookMaterialDeletion({ kind: "delete", bookId: "source", signal: stop.signal, current: s.current,
    api: requestSignal => { captured = requestSignal; return { ...s.api, deleteNotebook: async () => wait.promise }; }, applyLocal: () => assert.fail("Unexpected stale mutation") });
  stop.abort(); await assert.rejects(work, (cause: any) => cause.name === "AbortError");
  assert.equal((captured as unknown as AbortSignal).aborted, true); wait.resolve({ deleted: true });
});

test("A confirmed busy remote operation cannot be dismissed or have its target changed", () => {
  const route = readFileSync(new URL("../src/notebooks/NotebookRoute.tsx", import.meta.url), "utf8");
  assert.match(route, /const closeDelete = \(\) => \{\s*if \(materialDeleting\) return/);
  assert.match(route, /const dismiss = materialDeleting \? \(\) => \{\} : closeDelete/);
  assert.match(route, /msc-notebook-delete-choices" disabled=\{materialDeleting \|\| Boolean\(materialPartial\)\}/);
  assert.match(route, /if \(result.applied\) \{ clearDelete\(\); navigate/);
  assert.match(route, /else if \(result.remoteCommitted\) \{\s*setMaterialPartial\([\s\S]*?setMaterialDeleteError\(materialDeletionOutcomeText\(result, kind\)\)/);
  assert.match(route, /materialDeleteError && <p role="alert">\{materialDeleteError\}/);
  assert.match(route, /latestManagementActions.current = managementActions/);
  for (const method of ["deleteEmpty", "deleteAndMove", "deleteWithContents"]) assert.match(route, new RegExp(`latestManagementActions.current\\.${method}\\(`));
  assert.match(route, /materialPartial\?\.kind !== "move"/);
  assert.match(route, /materialPartial.kind !== kind \|\| materialPartial.destinationId !== target/);
  assert.match(route, /if \(materialPartial\) \{ materialOperation.current\+\+; setDeleteId\(null\); return/);
});

test("An old actor's 401 refresh cannot resend a migrated notebook write with a new actor's token or clear that actor", async () => {
  const before = globalThis.fetch;
  for (const renderLag of [false, true]) {
    const requests: string[] = []; let owner = "actor-A", clears = 0, local = 0;
    globalThis.fetch = async (_input, init) => { requests.push(new Headers(init?.headers).get("Authorization") || ""); return Response.json({}, { status: 401 }); };
    const s = setup(); s.scope = { ...s.scope, ownerId: "actor-A" };
    try {
      await assert.rejects(applyNotebookMaterialDeletion({ kind: "delete", bookId: "source", current: s.current,
        api: signal => createNotebookMaterialsApi({ accessToken: "token-A", signal, ownerId: "actor-A", currentOwnerId: () => owner,
          getSession: async () => { if (!renderLag) owner = "actor-B"; return { access_token: "token-B", user: { id: "actor-B" } }; }, onAuthFailure: () => { clears++; } }),
        applyLocal: () => { local++; return true; } }), (cause: any) => cause.name === "AbortError");
      assert.deepEqual(requests, ["Bearer token-A"]); assert.equal(clears, 0); assert.equal(local, 0);
    } finally { globalThis.fetch = before; }
  }
});

test("An owner-bound material request still retries once for the same actor and rejects stale requests before dispatch", async () => {
  const before = globalThis.fetch, requests: string[] = []; let owner = "actor-A";
  globalThis.fetch = async (_input, init) => { requests.push(new Headers(init?.headers).get("Authorization") || ""); return requests.length === 1 ? Response.json({}, { status: 401 }) : Response.json({ ok: true, deleted: true }); };
  try {
    const api = createNotebookMaterialsApi({ accessToken: "token-A", ownerId: "actor-A", currentOwnerId: () => owner,
      getSession: async () => ({ access_token: "token-A-new", user: { id: "actor-A" } }) });
    assert.equal((await api.deleteNotebook("source")).deleted, true);
    assert.deepEqual(requests, ["Bearer token-A", "Bearer token-A-new"]);
    owner = "actor-B"; await assert.rejects(api.deleteNotebook("source"), (cause: any) => cause.name === "AbortError");
    assert.equal(requests.length, 2);
  } finally { globalThis.fetch = before; }
});

test("An unverified material refresh failure cannot clear a new SDK actor before React commits", async () => {
  const before = globalThis.fetch;
  try {
    for (const failedRefresh of ["throws", "null"] as const) {
      const requests: string[] = [], clearedActors: string[] = [];
      let sdkActor = "actor-A";
      globalThis.fetch = async (_input, init) => {
        requests.push(new Headers(init?.headers).get("Authorization") || "");
        return Response.json({}, { status: 401 });
      };
      const api = createNotebookMaterialsApi({ accessToken: "token-A", ownerId: "actor-A", currentOwnerId: () => "actor-A",
        getSession: async () => { sdkActor = "actor-B"; if (failedRefresh === "throws") throw new Error("offline_refresh"); return null; },
        onAuthFailure: () => { clearedActors.push(sdkActor); } });
      await assert.rejects(api.deleteNotebook("source"));
      assert.deepEqual(requests, ["Bearer token-A"]);
      assert.deepEqual(clearedActors, []);
    }
  } finally { globalThis.fetch = before; }
});

test("A second material 401 cannot clear a new SDK actor after a verified original-actor refresh", async () => {
  const before = globalThis.fetch, requests: string[] = [], clearedActors: string[] = [];
  let sdkActor = "actor-A";
  globalThis.fetch = async (_input, init) => {
    requests.push(new Headers(init?.headers).get("Authorization") || "");
    if (requests.length === 2) sdkActor = "actor-B";
    return Response.json({}, { status: 401 });
  };
  try {
    const api = createNotebookMaterialsApi({ accessToken: "token-A", ownerId: "actor-A", currentOwnerId: () => "actor-A",
      getSession: async () => ({ access_token: "token-A-new", user: { id: "actor-A" } }), onAuthFailure: () => { clearedActors.push(sdkActor); } });
    await assert.rejects(api.deleteNotebook("source"), (cause: any) => cause.reason === "auth_session_expired");
    assert.deepEqual(requests, ["Bearer token-A", "Bearer token-A-new"]);
    assert.deepEqual(clearedActors, []);
  } finally { globalThis.fetch = before; }
});
