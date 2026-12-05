import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import { window } from "./support-dom.ts";

Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { itemContent } = await vite.ssrLoadModule("/src/reviewChat/useReviewChat.ts");
const model = await vite.ssrLoadModule("/src/reviewChat/reviewChatModel.ts");
const { restoreWrongBookEntryImages } = await vite.ssrLoadModule("/src/cloudWrongBookImages.ts");
const { reviewItemSection } = await vite.ssrLoadModule("/cloudflare/api/studentPlan/reviewChat.ts");
test.after(() => vite.close());

// Review of a wrong question that is only a picture (S8): the learner has to see the picture and the teacher has to get it, or be told
// plainly that it is missing. Before the fix, a picture that was not on this device yet was dropped without a trace.
const ENTRY = { id: "w1", problem: "", imageIds: ["img-1"], stuckPoint: undefined };
const baseDeps = (extra: Record<string, unknown> = {}) => ({
  ownerId: "owner-1", entries: [ENTRY], flashcards: [], historySessions: [], ...extra,
}) as any;
const item = { kind: "wrong", id: "w1" } as any;
const stored = () => ({ blob: new Blob(["x"], { type: "image/png" }) });

test("the picture on this device reaches the page message and the teacher's request", async () => {
  const content = await itemContent(item, baseDeps(), async () => stored());
  assert.equal(content.images.length, 1);
  assert.equal(content.missingImages, undefined);
  const message = model.itemPageMessage(item, content, 1, 1, "m1");
  assert.equal(message.imageDataUrls.length, 1, "the learner sees the picture");
  const sent = model.reviewRequestBase([message]);
  assert.equal(sent[0].apiContent[0].type, "image", "the teacher is sent the picture");
  assert.equal(model.reviewItemForRequest(content, 1, 1)?.imageCount, 1);
});

test("a picture not on this device yet is fetched from the cloud copy before the item is shown", async () => {
  const local = new Map<string, unknown>();
  let fetched = 0;
  const deps = baseDeps({ restoreEntryImages: async (entry: any) => { fetched += 1; assert.equal(entry.id, "w1"); local.set("img-1", stored()); } });
  const content = await itemContent(item, deps, async (_owner: string, id: string) => (local.get(id) as any) ?? null);
  assert.equal(fetched, 1);
  assert.equal(content.images.length, 1, "the downloaded picture is on the page");
  assert.equal(content.missingImages, undefined);
});

test("a picture that cannot be had is said so to the learner and the teacher, not hidden", async () => {
  const content = await itemContent(item, baseDeps({ restoreEntryImages: async () => { throw new Error("plan required"); } }), async () => null);
  assert.equal(content.images.length, 0);
  assert.equal(content.missingImages, 1);
  const message = model.itemPageMessage(item, content, 1, 1, "m1");
  assert.match(message.displayText, /还没有取到|could not be loaded/, "the page says the picture is missing");
  assert.ok(!/^（看图里的题）$/.test(message.displayText), "not a bare see-the-picture line");
  // The teacher is sent that same line, so it can say the truth instead of "the picture was not sent".
  const sent = model.reviewRequestBase([message]);
  assert.equal(typeof sent[0].apiContent, "string");
  assert.match(sent[0].apiContent, /还没有取到|could not be loaded/);
  assert.equal(model.reviewItemForRequest(content, 1, 1)?.imageCount, undefined, "nothing is claimed to be attached");
});

test("text of the problem is kept next to the missing-picture line", () => {
  const message = model.itemPageMessage(item, { kind: "wrong", problem: "Solve x+1=2", images: [], missingImages: 2 }, 1, 1, "m1");
  assert.match(message.displayText, /^Solve x\+1=2\n/);
  assert.equal(message.imageDataUrls, undefined);
});

test("without a cloud fetcher the item still opens, with the missing note", async () => {
  const content = await itemContent(item, baseDeps(), async () => null);
  assert.equal(content.missingImages, 1);
});

test("restoreWrongBookEntryImages downloads only the missing pictures and records them in the manifest", async () => {
  const saved: string[] = [];
  const calls: string[] = [];
  const store = new Map<string, string>();
  const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } } as unknown as Storage;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push(String(url));
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      assert.equal(body.action, "download");
      assert.deepEqual(body.imageIds, ["img-2"], "the picture already on the device is not asked for again");
      return new Response(JSON.stringify({ images: [{ imageId: "img-2", url: "/api/signed/img-2" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Type": "image/jpeg" } });
  }) as unknown as typeof fetch;
  const count = await restoreWrongBookEntryImages({
    userId: "u1", entry: { id: "w9", imageIds: ["img-1", "img-2"] },
    getImage: async (id: string) => (id === "img-1" ? { blob: new Blob(["a"]) } : null),
    saveImage: async ({ id }: { id: string }) => { saved.push(id); },
    options: { accessToken: "t", fetchImpl }, storage,
  });
  assert.equal(count, 1);
  assert.deepEqual(saved, ["img-2"]);
  assert.match(store.get("studywam-wrong-book-cloud-images-v1:u1") ?? "", /w9:img-2/);
  assert.equal(await restoreWrongBookEntryImages({ userId: "u1", entry: { id: "w9", imageIds: ["img-1"] }, getImage: async () => ({ blob: new Blob(["a"]) }), saveImage: async () => {}, options: { accessToken: "t", fetchImpl }, storage }), 0);
});

test("the teacher's rules tell it to say so when the picture does not reach it, and the wiring is in place", () => {
  const rules = readFileSync(new URL("../cloudflare/api/studentPlan/reviewChat.ts", import.meta.url), "utf8");
  assert.match(rules, /no image reaches you/);
  assert.match(rules, /never claim the picture was sent or shown/);
  assert.match(reviewItemSection({ kind: "wrong", position: 1, total: 1, imageCount: 1 }), /Images shown with the problem: 1\./);
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /restoreEntryImages: wrongBookImageCloudEntitled && cloudBackupOptIn && accessToken/, "only Pro / Max with backup on may fetch from the cloud copy");
});
