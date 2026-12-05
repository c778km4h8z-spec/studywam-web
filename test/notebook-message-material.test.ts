import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import React from "react";
import { JSDOM } from "jsdom";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { notebookMessageImages, readNotebookMessageImage, saveNotebookMessageMaterial } from "../src/notebookStudy/notebookMessageMaterial.ts";
import { notebookMaterialsCopy as copy } from "../src/copy/notebookMaterials.ts";
import type { NotebookMaterial } from "../shared/notebookMaterials.ts";
import type { NotebookMaterialsApi } from "../src/notebookStudy/materialsApi.ts";

const ORIGIN = "https://studywam.test";
const DATA = "data:image/jpeg;base64,/9j/AA==";
const ID = "22222222-2222-4222-8222-222222222222";
const material: NotebookMaterial = { id: ID, notebookId: "nb-science", sectionId: null, kind: "image", title: "Selected image", byteSize: 4,
  pageCount: 1, sha256: "a".repeat(64), contentType: "image/jpeg", status: "pending", outline: [], textTokens: 0, hasPages: false,
  pagesHash: "", createdAt: "2026-10-13T00:00:00Z", updatedAt: "2026-10-13T00:00:00Z" };
function fixture(duplicate = false, complete = false) {
  const calls: Array<{ action: string; value?: unknown }> = [];
  const row = { ...material, hasPages: complete, status: complete ? "ready" as const : "pending" as const };
  const api = {
    async prepare(value: unknown) { calls.push({ action: "prepare", value }); return { material: row, duplicate }; },
    async uploadOriginal(_row: NotebookMaterial, blob: Blob) { calls.push({ action: "original", value: blob }); return { material: row }; },
    async uploadPages(_row: NotebookMaterial, value: unknown) { calls.push({ action: "pages", value }); return { material: { ...row, status: "uploaded" as const, hasPages: true } }; },
  } as NotebookMaterialsApi;
  const input = { api, notebookId: "nb-science", source: { kind: "data" as const, url: DATA }, title: "Selected image", consent: true,
    signal: new AbortController().signal, compress: async () => new Blob(["local jpeg"], { type: "image/jpeg" }) };
  return { calls, api, input };
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

test("Only student messages expose existing source images", () => {
  assert.equal(notebookMessageImages({ role: "assistant", imageDataUrls: [DATA] }, ORIGIN).hasImages, false);
  assert.equal(notebookMessageImages({ role: "user", content: "Text only" }, ORIGIN).hasImages, false);
  assert.deepEqual(notebookMessageImages({ role: "user", imageDataUrls: [DATA, DATA] }, ORIGIN).images, [{ kind: "data", url: DATA }]);
});

test("Compressed image objects, base64 content and legacy data URL arrays are supported without duplicating a blob preview", () => {
  const blob = new Blob(["jpeg"], { type: "image/jpeg" });
  const message = { role: "user", imageObjects: [{ blob, dataUrl: DATA }], imageDataUrls: [DATA] };
  assert.deepEqual(notebookMessageImages(message, ORIGIN).images, [{ kind: "blob", blob }]);
  const base64 = notebookMessageImages({ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "/9j/AA==" } }] }, ORIGIN);
  assert.deepEqual(base64.images, [{ kind: "data", url: DATA }]);
  assert.equal(notebookMessageImages({ role: "user", imageObjects: [{ base64: "/9j/AA==", mediaType: "image/jpeg" }] }, ORIGIN).images.length, 1);
});

test("Remote, foreign blob and SVG sources are unavailable and never fetched", async () => {
  for (const url of ["https://external.test/photo.jpg", "blob:https://other.test/id", "data:image/svg+xml;base64,PHN2Zz4="]) {
    const result = notebookMessageImages({ role: "user", imageDataUrls: [url] }, ORIGIN);
    assert.deepEqual(result.images, []); assert.equal(result.unavailable, true);
  }
  let fetched = false;
  await assert.rejects(readNotebookMessageImage({ kind: "blob_url", url: "https://external.test/photo.jpg", origin: ORIGIN }, new AbortController().signal,
    async () => { fetched = true; return new Response(); }));
  assert.equal(fetched, false);
});

test("A current-page blob URL is read locally and stale history IDs request local reselection", async () => {
  const selected = notebookMessageImages({ role: "user", imageDataUrls: [`blob:${ORIGIN}/id`] }, ORIGIN);
  let fetched = "";
  const result = await readNotebookMessageImage(selected.images[0], new AbortController().signal, async input => {
    fetched = String(input); return new Response(new Blob(["local jpeg"], { type: "image/jpeg" }));
  });
  assert.equal(fetched, `blob:${ORIGIN}/id`); assert.equal(result.type, "image/jpeg");
  assert.deepEqual(notebookMessageImages({ role: "user", imageIds: ["expired-local-id"] }, ORIGIN), { images: [], unavailable: true, hasImages: true });
});

test("An expired same-page blob URL gets a localized local-reselection error", async () => {
  await assert.rejects(readNotebookMessageImage({ kind: "blob_url", url: `blob:${ORIGIN}/expired`, origin: ORIGIN }, new AbortController().signal,
    async () => { throw new TypeError("fixture blob expired"); }), { message: copy.messageImageUnavailable });
});

test("No consent makes no prepare, upload, recognition or model request", async () => {
  const s = fixture(); await assert.rejects(saveNotebookMessageMaterial({ ...s.input, consent: false })); assert.deepEqual(s.calls, []);
});

test("Confirming saves one compressed original to this book and one pending scan page", async () => {
  const s = fixture(); const saved = await saveNotebookMessageMaterial(s.input);
  assert.deepEqual(s.calls.map(call => call.action), ["prepare", "original", "pages"]);
  const prepare = s.calls[0].value as Record<string, unknown>;
  assert.equal(prepare.notebookId, "nb-science"); assert.equal(prepare.kind, "image"); assert.equal(prepare.pageCount, 1);
  assert.equal(prepare.contentType, "image/jpeg"); assert.match(String(prepare.sha256), /^[a-f0-9]{64}$/);
  assert.deepEqual(s.calls[2].value, { version: 1, outline: [], pages: [{ page: 1, text: "", source: "scan", status: "pending" }] });
  assert.equal(saved.material.status, "uploaded");
});

test("A completed duplicate is reported without overwriting text or repeating uploads", async () => {
  const s = fixture(true, true); const result = await saveNotebookMessageMaterial(s.input);
  assert.equal(result.duplicate, true); assert.deepEqual(s.calls.map(call => call.action), ["prepare"]);
});

test("An incomplete duplicate can resume the original and pending pages upload", async () => {
  const s = fixture(true, false); await saveNotebookMessageMaterial(s.input);
  assert.deepEqual(s.calls.map(call => call.action), ["prepare", "original", "pages"]);
});

test("Account or book departure during prepare prevents the old message's late image upload", async () => {
  const s = fixture(), stop = new AbortController(), pending = deferred<{ material: NotebookMaterial; duplicate: boolean }>();
  const prepared = deferred<boolean>();
  s.api.prepare = async () => { s.calls.push({ action: "prepare" }); prepared.resolve(true); return pending.promise; };
  const saving = saveNotebookMessageMaterial({ ...s.input, signal: stop.signal }); await prepared.promise;
  stop.abort(); pending.resolve({ material, duplicate: false });
  await assert.rejects(saving); assert.deepEqual(s.calls.map(call => call.action), ["prepare"]);
});

test("Message departure after original upload prevents a late pages pointer write", async () => {
  const s = fixture(), stop = new AbortController(), pending = deferred<{ material: NotebookMaterial }>(), uploaded = deferred<boolean>();
  s.api.uploadOriginal = async () => { s.calls.push({ action: "original" }); uploaded.resolve(true); return pending.promise; };
  const saving = saveNotebookMessageMaterial({ ...s.input, signal: stop.signal }); await uploaded.promise;
  stop.abort(); pending.resolve({ material }); await assert.rejects(saving);
  assert.deepEqual(s.calls.map(call => call.action), ["prepare", "original"]);
});

test("The transcript accessory is absent by default and targets only the student message", async () => {
  const vite = await createServer({ configFile: false, cacheDir: `/tmp/t6-vite-${randomUUID()}`, optimizeDeps: { noDiscovery: true }, root: fileURLToPath(new URL("..", import.meta.url)), server: { middlewareMode: true, watch: null }, appType: "custom", logLevel: "silent" });
  try {
    const Transcript = (await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx")).default;
    const props = { messages: [{ id: "student-1", role: "user", content: "Student source" }, { id: "assistant-1", role: "assistant", content: "Teacher reply" }], mode: "chat", sessionId: "local-session", MathText: ({ text }: { text: string }) => React.createElement("span", null, text) };
    const defaultHtml = renderToStaticMarkup(React.createElement(Transcript, props));
    assert.doesNotMatch(defaultHtml, /data-local-accessory|Manual save/);
    const called: string[] = [];
    const html = renderToStaticMarkup(React.createElement(Transcript, { ...props, studentMessageAccessory: (message: { id: string }) => { called.push(message.id); return React.createElement("span", { "data-local-accessory": "true" }, "Manual save"); } }));
    assert.deepEqual(called, ["student-1"]);
    const dom = new JSDOM(html);
    try {
      const accessory = dom.window.document.querySelector('[data-local-accessory="true"]');
      assert.ok(accessory);
      assert.equal(dom.window.document.querySelectorAll('[data-local-accessory="true"]').length, 1);
      assert.ok(accessory.closest(".msc-line-answer"));
    } finally { dom.window.close(); }
  } finally { await vite.close(); }
});

test("The message save entry is hidden when read-only and never renders an editor before a manual click", async () => {
  const vite = await createServer({ configFile: false, cacheDir: `/tmp/t6-vite-${randomUUID()}`, optimizeDeps: { noDiscovery: true }, root: fileURLToPath(new URL("..", import.meta.url)), server: { middlewareMode: true, watch: null }, appType: "custom", logLevel: "silent",
    plugins: [{ name: "message-material-auth", enforce: "pre", load(id) { if (id.endsWith("/src/auth/AuthContext.tsx")) return "export const useAuth=()=>({user:{id:'local-owner'},accessToken:'local-token',refreshSession:async()=>null,clearSession(){}});"; } }],
  });
  try {
    const Button = (await vite.ssrLoadModule("/src/notebookStudy/NotebookMessageMaterialButton.tsx")).default;
    const props = { notebookId: "nb-science", message: { id: "student-1", role: "user", imageDataUrls: [DATA] } };
    assert.equal(renderToStaticMarkup(React.createElement(Button, { ...props, writable: false })), "");
    const html = renderToStaticMarkup(React.createElement(Button, { ...props, writable: true }));
    assert.ok(html.includes(copy.saveMessageImage)); assert.doesNotMatch(html, /<form|<img/);
  } finally { await vite.close(); }
});

type P13Step = "prepare" | "original" | "pages";
async function mountedMessageSave(target: P13Step, behavior: "refresh" | "late" | "success", options: { blobSource?: boolean; obsoletePreviewImplementation?: boolean } = {}) {
  const refreshReply = deferred<{ access_token: string; user: { id: string } }>();
  const refreshEntered = deferred<boolean>(), stepEntered = deferred<boolean>(), lateReply = deferred<Response>();
  const fixture = {
    owner: "owner-a", requests: [] as Array<{ step: P13Step; token: string; body: unknown; signal: AbortSignal | null | undefined }>,
    clearedOwners: [] as string[], refreshForces: [] as boolean[], compressed: 0,
    async refreshSession(options?: { force?: boolean }) { fixture.refreshForces.push(options?.force === true); refreshEntered.resolve(true); return refreshReply.promise; },
    clearSession() { fixture.clearedOwners.push(fixture.owner); },
  };
  const dom = new JSDOM("<!doctype html><html><body><main></main></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
  dom.window.localStorage.setItem("studywam-locale", "zh");
  const globals = globalThis as Record<string, unknown>;
  const replacements: Record<string, unknown> = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node, Event: dom.window.Event, MouseEvent: dom.window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
    __p13BoundFixture: fixture,
    fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), ORIGIN);
      assert.equal(url.pathname, "/api/notebook-materials", "Only the local materials endpoint may be called");
      const step = init.method === "POST" ? "prepare" : url.searchParams.get("part") as P13Step;
      assert.ok(["prepare", "original", "pages"].includes(step));
      const body = step === "original" ? init.body : JSON.parse(String(init.body));
      if (step === "prepare") assert.equal(body.action, "prepare");
      fixture.requests.push({ step, token: new Headers(init.headers).get("authorization") || "", body, signal: init.signal });
      if (step === target) {
        stepEntered.resolve(true);
        if (behavior === "refresh") return new Response(null, { status: 401 });
        if (behavior === "late") return lateReply.promise;
      }
      return Response.json({ ok: true, duplicate: false, material: { ...material, status: step === "prepare" ? "pending" : "uploaded", hasPages: step === "pages" } });
    },
  };
  const descriptors = new Map(Object.keys(replacements).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(replacements)) Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  const activePreviewUrls = new Set<string>(), revokedPreviewUrls = new Set<string>(), invalidPreviewInsertions: string[] = [];
  const urlDescriptors = new Map(["createObjectURL", "revokeObjectURL"].map(name => [name, Object.getOwnPropertyDescriptor(URL, name)]));
  if (options.blobSource) {
    Object.defineProperty(URL, "createObjectURL", { configurable: true, writable: true, value: (blob: Blob) => {
      assert.ok(blob instanceof Blob); const url = `blob:http://localhost/p13-${randomUUID()}`; activePreviewUrls.add(url); return url;
    } });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, writable: true, value: (url: string) => {
      assert.ok(activePreviewUrls.delete(url), "A preview URL must be released exactly once"); revokedPreviewUrls.add(url);
    } });
  }
  const checkInsertedPreview = (node: Node) => {
    if (!(node instanceof dom.window.Element)) return;
    const images = node.matches("img") ? [node] : [...node.querySelectorAll("img")];
    for (const image of images) {
      const url = image.getAttribute("src") || "";
      if (revokedPreviewUrls.has(url)) invalidPreviewInsertions.push(url);
    }
  };
  // The browser consumes src at insertion time. Capture that exact commit,
  // because a MutationObserver can run after an effect has already replaced
  // children inside the newly inserted form.
  const nodePrototype = dom.window.Node.prototype;
  const insertionDescriptors = new Map(["appendChild", "insertBefore"].map(name => [name, Object.getOwnPropertyDescriptor(nodePrototype, name)!]));
  for (const [name, descriptor] of insertionDescriptors) Object.defineProperty(nodePrototype, name, {
    ...descriptor, value: function (this: Node, ...args: Node[]) {
      if (this.isConnected) checkInsertedPreview(args[0]);
      return Reflect.apply(descriptor.value, this, args);
    },
  });
  const previewObserver = new dom.window.MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) checkInsertedPreview(node);
  });
  previewObserver.observe(dom.window.document.querySelector("main")!, { childList: true, subtree: true });
  const vite = await createServer({ configFile: false, cacheDir: `/tmp/t6-vite-${randomUUID()}`, optimizeDeps: { noDiscovery: true },
    root: fileURLToPath(new URL("..", import.meta.url)), server: { middlewareMode: true, watch: null }, appType: "custom", logLevel: "silent",
    plugins: [{ name: "p13-actor-bound-mount", enforce: "pre", load(id) {
      if (options.obsoletePreviewImplementation && id.endsWith("/src/notebookStudy/NotebookMessageMaterialButton.tsx")) {
        const fixed = readFileSync(new URL("../src/notebookStudy/NotebookMessageMaterialButton.tsx", import.meta.url), "utf8");
        assert.equal((fixed.match(/setPreviews\(\[\]\); /g) || []).length, 3, "The regression overlay removes only the three preview-reset fixes");
        return fixed.replaceAll("setPreviews([]); ", "");
      }
      if (id.endsWith("/src/auth/AuthContext.tsx")) return "export const useAuth=()=>{const f=globalThis.__p13BoundFixture;return {user:{id:f.owner},accessToken:'token-'+f.owner,refreshSession:f.refreshSession,clearSession:f.clearSession}};";
      if (id.endsWith("/src/images/imageCompression.ts")) return "export const readImageAsCompressedBase64=async()=>{globalThis.__p13BoundFixture.compressed++;return {blob:new Blob(['local jpeg'],{type:'image/jpeg'}),dataUrl:'data:image/jpeg;base64,/9j/AA==',base64:'/9j/AA==',mediaType:'image/jpeg'}};";
    } }],
  });
  const { createRoot } = await import("react-dom/client");
  const { act } = await import("react");
  const root = createRoot(dom.window.document.querySelector("main")!);
  const Button = (await vite.ssrLoadModule("/src/notebookStudy/NotebookMessageMaterialButton.tsx")).default;
  const message = options.blobSource
    ? { id: "student-1", role: "user", imageObjects: [{ blob: new Blob(["source jpeg"], { type: "image/jpeg" }) }] }
    : { id: "student-1", role: "user", imageDataUrls: [DATA] };
  const props = { notebookId: "nb-science", writable: true, message };
  const render = () => React.createElement(React.StrictMode, null, React.createElement(Button, props));
  const flush = async () => { await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)); }); };
  const waitFor = async (value: Promise<unknown>, label: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([value, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`P13 mount did not reach ${label}`)), 2000); })]); }
    finally { if (timer) clearTimeout(timer); }
  };
  const click = async (label: string) => {
    const button = [...dom.window.document.querySelectorAll<HTMLButtonElement>("button")].find(candidate => candidate.textContent === label);
    assert.ok(button, `Missing button ${label}`); assert.equal(button.disabled, false);
    await act(async () => { button.click(); }); await flush();
  };
  await act(async () => { root.render(render()); }); await flush();
  return { fixture, dom, refreshReply, lateReply, refreshEntered, stepEntered, waitFor, flush, click, activePreviewUrls, revokedPreviewUrls, invalidPreviewInsertions,
    rerender: async () => { await act(async () => { root.render(render()); }); await flush(); },
    close: async () => {
      await act(async () => { root.unmount(); }); previewObserver.disconnect(); await vite.close();
      for (const [name, descriptor] of insertionDescriptors) Object.defineProperty(nodePrototype, name, descriptor);
      dom.window.close();
      if (options.blobSource) for (const [name, descriptor] of urlDescriptors) {
        if (descriptor) Object.defineProperty(URL, name, descriptor); else Reflect.deleteProperty(URL, name);
      }
      for (const [name, descriptor] of descriptors) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globals[name]; }
    },
  };
}

test("A real mounted message button performs no save until the user selects and confirms", async () => {
  const view = await mountedMessageSave("pages", "success");
  try {
    assert.equal(view.fixture.requests.length, 0); assert.equal(view.fixture.compressed, 0);
    await view.click(copy.saveMessageImage);
    assert.equal(view.fixture.requests.length, 0); assert.equal(view.fixture.compressed, 0);
    assert.ok(view.dom.window.document.querySelector(".msc-message-material-previews img"));
    await view.click(copy.messageImageConfirm); await view.waitFor(view.stepEntered.promise, "pages"); await view.flush();
    assert.deepEqual(view.fixture.requests.map(request => request.step), ["prepare", "original", "pages"]);
    assert.ok(view.fixture.requests.every(request => request.token === "Bearer token-owner-a"));
    assert.equal(view.fixture.compressed, 1); assert.ok(view.dom.window.document.body.textContent?.includes(copy.messageImageSaved));
  } finally { await view.close(); }
});

for (const step of ["prepare", "original", "pages"] as const) for (const rerenderB of [false, true]) {
  test(`Mounted P13 ${step} 401 refreshing B never resends or clears B (${rerenderB ? "rendered B" : "React ref still A"})`, async () => {
    const view = await mountedMessageSave(step, "refresh");
    try {
      await view.click(copy.saveMessageImage); await view.click(copy.messageImageConfirm);
      await view.waitFor(view.refreshEntered.promise, "401 session refresh");
      if (rerenderB) { view.fixture.owner = "owner-b"; await view.rerender(); }
      view.refreshReply.resolve({ access_token: "token-owner-b", user: { id: "owner-b" } }); await view.flush();
      const expected = ["prepare", "original", "pages"].slice(0, ["prepare", "original", "pages"].indexOf(step) + 1);
      assert.deepEqual(view.fixture.requests.map(request => request.step), expected);
      assert.ok(view.fixture.requests.every(request => request.token === "Bearer token-owner-a"));
      assert.deepEqual(view.fixture.refreshForces, [true]); assert.deepEqual(view.fixture.clearedOwners, []);
      assert.equal(view.dom.window.document.body.textContent?.includes(copy.messageImageSaved), false);
      assert.equal(view.dom.window.document.body.textContent?.includes(copy.duplicate), false);
      if (rerenderB) assert.equal(view.dom.window.document.querySelector(".msc-message-material-editor"), null);
    } finally { await view.close(); }
  });
}

for (const step of ["prepare", "original", "pages"] as const) test(`Canceling a mounted P13 ${step} request ignores its late successful response`, async () => {
  const view = await mountedMessageSave(step, "late");
  try {
    await view.click(copy.saveMessageImage); await view.click(copy.messageImageConfirm); await view.waitFor(view.stepEntered.promise, step);
    await view.click(copy.cancel);
    assert.equal(view.fixture.requests.at(-1)?.signal?.aborted, true);
    view.lateReply.resolve(Response.json({ ok: true, duplicate: false, material: { ...material, status: "uploaded", hasPages: true } })); await view.flush();
    const expected = ["prepare", "original", "pages"].slice(0, ["prepare", "original", "pages"].indexOf(step) + 1);
    assert.deepEqual(view.fixture.requests.map(request => request.step), expected);
    assert.equal(view.dom.window.document.querySelector(".msc-message-material-editor"), null);
    assert.equal(view.dom.window.document.body.textContent?.includes(copy.messageImageSaved), false);
    assert.deepEqual(view.fixture.clearedOwners, []);
  } finally { await view.close(); }
});

for (const departure of ["cancel", "success"] as const) test(`A mounted Blob preview ${departure} then reopen never inserts a revoked first-commit URL`, async () => {
  // Exercise the same mounted flow with and without just the three reset calls.
  // The old implementation must trip the detector, so a final-DOM-only check
  // cannot silently pass while missing the original browser failure.
  for (const obsoletePreviewImplementation of [true, false]) {
    const view = await mountedMessageSave("pages", "success", { blobSource: true, obsoletePreviewImplementation });
    try {
      await view.click(copy.saveMessageImage);
      const first = view.dom.window.document.querySelector(".msc-message-material-previews img")?.getAttribute("src");
      assert.ok(first); assert.ok(first.startsWith("blob:http://localhost/p13-")); assert.ok(view.activePreviewUrls.has(first));
      assert.equal(view.invalidPreviewInsertions.length, 0);
      if (departure === "cancel") await view.click(copy.cancel);
      else {
        await view.click(copy.messageImageConfirm); await view.waitFor(view.stepEntered.promise, "saved Blob pages"); await view.flush();
        assert.ok(view.dom.window.document.body.textContent?.includes(copy.messageImageSaved));
      }
      assert.ok(view.revokedPreviewUrls.has(first)); assert.equal(view.activePreviewUrls.size, 0);
      assert.equal(view.dom.window.document.querySelector(".msc-message-material-editor"), null);
      await view.click(copy.saveMessageImage);
      const second = view.dom.window.document.querySelector(".msc-message-material-previews img")?.getAttribute("src");
      assert.ok(second); assert.notEqual(second, first); assert.ok(view.activePreviewUrls.has(second));
      assert.equal(view.activePreviewUrls.size, 1);
      assert.equal(view.fixture.requests.length, departure === "cancel" ? 0 : 3, "Reopening must not save automatically");
      if (obsoletePreviewImplementation) assert.ok(view.invalidPreviewInsertions.includes(first), "The old code must expose its revoked first-commit img src");
      else assert.deepEqual(view.invalidPreviewInsertions, [], "The fixed code must never insert a released preview URL");
    } finally { await view.close(); }
  }
});
