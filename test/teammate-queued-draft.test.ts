import test from "node:test";
import assert from "node:assert/strict";
import { appendQueuedDraft, draftIssue, restoreQueuedDraft, snapshotDraft } from "../src/teammates/queuedDraft.ts";
import { rememberSelectedStudyImage, markStudyDraftImageFailed } from "../src/images/studyImagePreupload.ts";
import type { CompressedStudyImage } from "../src/images/imageCompression.ts";
const image = (id = "a"): CompressedStudyImage => ({ base64: id, dataUrl: `data:image/png;base64,${id}`, mediaType: "image/png", blob: new Blob([id]) });

test("image-only and mixed drafts queue prepared image identities in order", () => {
  const first = image(), second = image("b");
  const initial = appendQueuedDraft(null, { text: "", images: [first] }, 4);
  assert.equal(initial.issue, null); assert.equal(initial.payload.images[0], first);
  const next = appendQueuedDraft(initial.payload, { text: " Explain ", images: [second] }, 4);
  assert.equal(next.issue, null); assert.equal(next.payload.text, "Explain");
  assert.deepEqual(next.payload.images, [first, second]); assert.deepEqual(initial.payload.images, [first]);
});
test("snapshot freezes text, quote and image container without replacing upload identity", () => {
  const quote = { messageId: "reply", text: "why" }, images = [image()];
  const next = snapshotDraft({ text: " next ", images, quote });
  quote.text = "later"; images.push(image("b"));
  assert.equal(next.quote?.text, "why"); assert.equal(next.images.length, 1); assert.equal(next.images[0], images[0]);
});
for (const reason of ["stop", "undelivered failure", "take back"]) test(`${reason} restores all content before the newer draft without clipping`, () => {
  const queued = { text: "a".repeat(1600), images: [image("a"), image("b")] };
  const later = { text: "b".repeat(900), images: [image("c"), image("d"), image("e")] };
  const restored = restoreQueuedDraft(queued, later);
  assert.equal(restored.text, `${queued.text}\n${later.text}`); assert.deepEqual(restored.images, [...queued.images, ...later.images]);
  assert.equal(draftIssue(restored, 4), "images");
  assert.equal(draftIssue({ ...restored, images: [] }, 4), "text");
  assert.equal(later.images.length, 3);
});
test("aggregate limits reject before replacing the queue or consuming the current draft", () => {
  const queued = { text: "a".repeat(1999), images: [image(), image(), image()] };
  const draft = { text: "b", images: [image(), image()] };
  assert.equal(appendQueuedDraft(queued, draft, 4).issue, "images");
  assert.equal(appendQueuedDraft(queued, { ...draft, images: [] }, 4).issue, "text");
  assert.equal(queued.text.length, 1999); assert.equal(queued.images.length, 3); assert.equal(draft.images.length, 2);
  assert.equal(appendQueuedDraft(null, { text: "x".repeat(2000), images: Array.from({ length: 4 }, () => image()) }, 4).issue, null);
});
test("preparing, failed preparation, uploading, failed upload and absent base64 cannot queue", () => {
  for (const state of ["preparing", "failed"] as const) {
    assert.equal(appendQueuedDraft(null, { text: "", images: [{ ...image(), preparation: { id: "p", state } }] }, 4).issue, "unready");
  }
  assert.equal(draftIssue({ text: "", images: [{ ...image(), base64: "" }] }, 4), "unready");
  const uploading = image(); rememberSelectedStudyImage(uploading, "owner");
  assert.equal(appendQueuedDraft(null, { text: "x", images: [uploading] }, 4).issue, "unready");
  markStudyDraftImageFailed(uploading, "owner");
  assert.equal(draftIssue({ text: "x", images: [uploading] }, 4), "unready");
});
test("different quoted sources cannot silently replace the queued quote", () => {
  const queued = { text: "old", images: [], quote: { messageId: "a", text: "source a" } };
  assert.equal(appendQueuedDraft(queued, { text: "new", images: [], quote: { messageId: "b", text: "source b" } }, 4).issue, "quote");
  assert.equal(queued.quote.messageId, "a");
});

test("scheduled dispatch keeps the queue retractable and takes the latest aggregate", async () => {
  const { scheduleQueuedDraft } = await import("../src/teammates/queuedDraft.ts");
  let queued: ReturnType<typeof snapshotDraft> | null = snapshotDraft({ text: "first", images: [] });
  const sent: string[] = [];
  const cancel = scheduleQueuedDraft(() => { const draft = queued; queued = null; return draft; }, draft => sent.push(draft.text));
  assert.equal(queued.text, "first");
  queued = appendQueuedDraft(queued, { text: "correction", images: [] }, 4).payload;
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(sent, ["first\ncorrection"]); assert.equal(queued, null);
  cancel();
});

test("taking back a scheduled draft cancels dispatch and restores attachments exactly once", async () => {
  const { scheduleQueuedDraft } = await import("../src/teammates/queuedDraft.ts");
  const picture = image();
  let queued: ReturnType<typeof snapshotDraft> | null = snapshotDraft({ text: "queued", images: [picture] });
  let sent = false;
  const cancel = scheduleQueuedDraft(() => { const draft = queued; queued = null; return draft; }, () => { sent = true; });
  cancel();
  const restored = restoreQueuedDraft(queued, { text: "newer", images: [] }); queued = null;
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(sent, false); assert.equal(restored.text, "queued\nnewer"); assert.deepEqual(restored.images, [picture]);
});
