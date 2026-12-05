import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const preferences = new Map<string, string>();
let storageFailure = false;
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key: string) => preferences.get(key) ?? null,
  setItem: (key: string, value: string) => { if (storageFailure) throw new Error("storage unavailable"); preferences.set(key, value); },
} });
let beforeRefresh: (() => Promise<void>) | null = null;
let beforeSession: (() => Promise<void>) | null = null;
let respond: typeof fetch | undefined;
const state = { authCalls: 0, requests: [] as { url: string; body: any }[], userId: "alice" };
const sdk = { auth: {
  getSession: async () => { state.authCalls++; await beforeSession?.(); return { data: { session: { user: { id: state.userId }, access_token: "test-token" } }, error: null }; },
  refreshSession: async () => { state.authCalls++; await beforeRefresh?.(); return { data: { session: { user: { id: state.userId }, access_token: "refreshed-token" } }, error: null }; },
} };
(globalThis as Record<string, unknown>).__annotationLearningTestSdk = sdk;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  state.requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
  return respond ? respond(input, init) : Response.json({ ok: true, rows: [], nextOffset: null });
};
const servers = await Promise.all([false, true].map(enabled => createServer({
  configFile: false, root: process.cwd(), server: { middlewareMode: true }, appType: "custom", logLevel: "silent",
  define: { "import.meta.env.VITE_ANNOTATION_MARKS": JSON.stringify(String(enabled)) },
  plugins: [{ name: "test-annotation-auth", transform(_source, id) {
    if (id.endsWith("/src/auth/supabase.ts")) return "export const supabase = globalThis.__annotationLearningTestSdk;";
  } }],
})));
test.after(async () => { await Promise.all(servers.map(server => server.close())); globalThis.fetch = originalFetch; if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage); else delete (globalThis as Record<string, unknown>).localStorage; delete (globalThis as Record<string, unknown>).__annotationLearningTestSdk; });
const [off, on] = await Promise.all(servers.map(server => server.ssrLoadModule("/src/study/annotationLearningApi.ts")));
const preference = await servers[1].ssrLoadModule("/src/account/runtimeStorage.ts");
const messages = [
  { id: "msg-1-user", role: "user", displayText: "alpha", imageDataUrls: ["private-image"], apiContent: "private transport", selfClaim: { untouched: true } },
  { id: "msg-2-reply", role: "assistant", displayText: '```study-marks\n{"marks":[{"id":1,"kind":"cross","verdict":"wrong","quote":"alpha"}]}\n```\n[[mark:1]] Review alpha' },
];
test("client flag off performs zero auth reads or requests for sync, list or grade", async () => {
  await off.syncAnnotationLearning("alice", "session", "math", messages, () => true);
  await off.annotationLearningRequest("alice", { action: "list" }, () => true);
  await off.annotationLearningRequest("alice", { action: "grade" }, () => true);
  assert.equal(state.authCalls, 0);
  assert.deepEqual(state.requests, []);
});
test("enabled sync sends only complete textual evidence, strips image/transport/legacy learning fields, and is owner-bound", async () => {
  await on.syncAnnotationLearning("alice", "session", "math", messages, () => true);
  assert.equal(state.requests.length, 1);
  assert.equal(state.requests[0].url, "/api/annotation-learning");
  assert.deepEqual(Object.keys(state.requests[0].body.messages[0]).sort(), ["displayText", "id", "role"]);
  assert.doesNotMatch(JSON.stringify(state.requests), /private-image|private transport|selfClaim/);
  await on.syncAnnotationLearning("alice", "session", "math", [messages[0], { ...messages[1], generationStatus: "incomplete" }], () => true);
  await on.syncAnnotationLearning("alice", "session", "math", messages, () => false);
  assert.equal(state.requests.length, 1);
  state.userId = "bob";
  await assert.rejects(on.syncAnnotationLearning("alice", "session", "math", messages, () => true), { name: "AbortError" });
  assert.equal(state.requests.length, 1);
});

test("a streaming/interrupted reply is never upgraded to complete while syncing older completed marks", async () => {
  state.userId = "alice";
  const previous = state.requests.length;
  await on.syncAnnotationLearning("alice", "session", "math", [...messages,
    { ...messages[0], id: "msg-3-another" }, { ...messages[1], id: "msg-4-stream", streaming: true },
  ], () => true);
  assert.equal(state.requests.length, previous + 1);
  assert.equal(state.requests.at(-1)!.body.messages.at(-1).generationStatus, "incomplete");
});


test("cloud backup opt-out blocks every annotation request before auth and remains scoped to the owner", async () => {
  const previousRequests = state.requests.length, previousAuth = state.authCalls;
  preference.writeCloudBackupPreference("alice", false);
  await on.syncAnnotationLearning("alice", "session", "math", messages, () => true);
  await on.annotationLearningRequest("alice", { action: "upsert", messages }, () => true);
  await on.annotationLearningRequest("alice", { action: "list" }, () => true);
  await on.annotationLearningRequest("alice", { action: "grade" }, () => true);
  assert.equal(state.requests.length, previousRequests);
  assert.equal(state.authCalls, previousAuth);
  state.userId = "bob";
  await on.syncAnnotationLearning("bob", "session", "math", messages, () => true);
  assert.equal(state.requests.length, previousRequests + 1);
  state.userId = "alice";
  preference.writeCloudBackupPreference("alice", true);
});

test("turning backup off cancels an in-flight upload", async () => {
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let requestSignal: AbortSignal | undefined;
  respond = async (_input, init) => new Promise((_resolve, reject) => {
    requestSignal = init?.signal ?? undefined;
    requestSignal!.addEventListener("abort", () => reject(requestSignal!.reason), { once: true });
    started();
  });
  try {
    const pending = on.syncAnnotationLearning("alice", "session", "math", messages, () => true);
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await ready;
    const before = state.requests.length;
    preference.writeCloudBackupPreference("bob", false);
    assert.equal(requestSignal!.aborted, false);
    preference.writeCloudBackupPreference("alice", false);
    await rejected;
    assert.equal(requestSignal!.aborted, true);
    await on.syncAnnotationLearning("alice", "session", "math", messages, () => true);
    assert.equal(state.requests.length, before);
  } finally { respond = undefined; preference.writeCloudBackupPreference("alice", true); preference.writeCloudBackupPreference("bob", true); }
});

test("opt-out while authentication is pending prevents any upload, including when preference storage fails", async () => {
  let finish!: () => void;
  beforeSession = () => new Promise<void>(resolve => { finish = resolve; });
  const count = state.requests.length;
  const pending = on.syncAnnotationLearning("alice", "session", "math", messages, () => true);
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await Promise.resolve();
  storageFailure = true;
  preference.writeCloudBackupPreference("alice", false);
  finish();
  await rejected;
  assert.equal(preference.readCloudBackupPreference("alice"), false);
  await on.syncAnnotationLearning("alice", "session", "math", messages, () => true);
  assert.equal(state.requests.length, count);
  storageFailure = false; beforeSession = null;
  preference.writeCloudBackupPreference("alice", true);
});


test("opt-out during a 401 session refresh prevents the retry from sending any conversation text", async () => {
  let refreshing!: () => void, finish!: () => void;
  const ready = new Promise<void>(resolve => { refreshing = resolve; });
  beforeRefresh = () => new Promise<void>(resolve => { finish = resolve; refreshing(); });
  respond = async () => Response.json({ reason: "invalid_session" }, { status: 401 });
  const before = state.requests.length;
  try {
    const pending = on.syncAnnotationLearning("alice", "session", "math", messages, () => true);
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await ready;
    preference.writeCloudBackupPreference("alice", false);
    finish();
    await rejected;
    assert.equal(state.requests.length, before + 1);
  } finally { respond = undefined; beforeRefresh = null; preference.writeCloudBackupPreference("alice", true); }
});

test("a backup opt-out in another tab cancels an active request for that account", async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const events = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: events });
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  respond = async (_input, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
    started();
  });
  try {
    const pending = on.syncAnnotationLearning("alice", "session", "math", messages, () => true);
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await ready;
    preferences.set("msc-cloud-backup-preference-v1:alice", "false");
    events.dispatchEvent(Object.assign(new Event("storage"), { key: "msc-cloud-backup-preference-v1:alice" }));
    await rejected;
  } finally {
    respond = undefined;
    preference.writeCloudBackupPreference("alice", true);
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else delete (globalThis as Record<string, unknown>).window;
  }
});
