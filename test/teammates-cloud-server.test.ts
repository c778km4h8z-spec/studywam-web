import test from "node:test";
import assert from "node:assert/strict";
import { teammatesHead, teammatesHeadId, teammatesSegmentId } from "../shared/teammatesCloud.ts";
import { emptyClassroom } from "../shared/teammates.ts";
import { teammatesCloudFixture as fixture, bob } from "./support-teammates-cloud.ts";
import { createTestD1 } from "./support-d1.ts";
import { readFile } from "node:fs/promises";
import { contentHash } from "../shared/conversationCloud.ts";

const at = (n: number) => new Date(Date.UTC(2026, 9, 16, 0, 0, n)).toISOString();

const room = () => ({ ...emptyClassroom(), startedAt: at(0), calls: 1, messages: [
  { id: "msg-u", role: "user" as const, text: "Look", at: at(1), images: 1 }, { id: "msg-a", role: "assistant" as const, speaker: "mate-0000a001" as const, text: "A cell!", at: at(2) }] });
const segment = (r: ReturnType<typeof room>, assets: any[] = [], imageMode: "text" | "full" = assets.length ? "full" : "text") =>
  ({ kind: "teammates-segment", schemaVersion: 1, sessionId: "mates-abc", epoch: r.epoch, segment: 0, imageMode, messages: r.messages, assets });

test("teammate documents are stored with CAS, read back, paged, and kept per account", async () => {
  const f = await fixture();
  const r = room();
  const head = teammatesHead("mates-abc", r);
  const first = await f.put(teammatesHeadId("mates-abc"), head);
  assert.equal(first.status, 200); assert.equal(first.body.revision, 1);
  assert.equal((await f.put(teammatesHeadId("mates-abc"), { ...head, calls: 2 })).status, 409, "A stale revision is a conflict");
  assert.equal((await f.put(teammatesHeadId("mates-abc"), { ...head, calls: 2 }, 1)).status, 200);
  const got = await f.call({ action: "teammates_get", conversationId: teammatesHeadId("mates-abc") });
  assert.equal(got.body.document.calls, 2); assert.equal(got.body.row.revision, 2);
  assert.equal((await f.call({ action: "teammates_get", conversationId: teammatesHeadId("mates-abc") }, bob)).body.row, null, "Another account sees nothing");
  for (let n = 0; n < 205; n++) assert.equal((await f.put(teammatesHeadId(`mates-${n}`), teammatesHead(`mates-${n}`, r))).status, 200);
  const page = await f.call({ action: "teammates_list" });
  assert.equal(page.body.rows.length, 200); assert.equal(page.body.nextOffset, 200);
  const rest = await f.call({ action: "teammates_list", offset: 200 });
  assert.equal(rest.body.rows.length, 6); assert.equal(rest.body.nextOffset, null, "Every plan pages through all rows; no 30-row window");
  assert.ok(rest.body.rows.every((row: any) => row.conversation_id.startsWith("tm:")));
});

test("the ordinary schema-1 actions never list, read or overwrite teammate documents", async () => {
  const f = await fixture();
  await f.put(teammatesHeadId("mates-abc"), teammatesHead("mates-abc", room()));
  const listed = await f.call({ action: "list" });
  assert.equal(listed.status, 200); assert.deepEqual(listed.body.rows, [], "Old clients and MCP do not see tm: rows");
  assert.equal((await f.call({ action: "get", conversationId: teammatesHeadId("mates-abc") })).status, 400);
  assert.equal((await f.call({ action: "put", conversationId: teammatesHeadId("mates-abc"), document: {}, expectedRevision: 1, operationId: "0".repeat(64) })).status, 400);
  assert.equal((await f.call({ action: "teammates_get", conversationId: "mates-abc" })).status, 400, "Teammate actions only take tm: ids");
  assert.equal((await f.put(teammatesHeadId("mates-abc"), { ...teammatesHead("mates-abc", room()), extra: 1 })).status, 400, "Documents are validated");
});

test("corrupt teammate JSON with a matching index hash is an explicit unavailable document", async () => {
  const f = await fixture();
  const id = teammatesHeadId("mates-corrupt");
  assert.equal((await f.put(id, teammatesHead("mates-corrupt", room()))).status, 200);
  const remote = await f.call({ action: "teammates_get", conversationId: id });
  const bytes = new TextEncoder().encode("{");
  const hash = await contentHash(bytes);
  const stored = f.objects.get(remote.body.row.object_key);
  f.objects.set(remote.body.row.object_key, { ...stored, bytes });
  await f.db.query("update study_conversations set content_hash=$1 where conversation_id=$2", [hash, id]);
  const response = await f.call({ action: "teammates_get", conversationId: id });
  assert.equal(response.status, 503);
  assert.equal(response.body.reason, "conversation_document_invalid");
});

test("plans: free cannot write; Plus writes text only; Pro stores pictures that must already be uploaded", async () => {
  const f = await fixture();
  const r = room();
  const picture = await f.upload("cell-bytes");
  const asset = { messageId: "msg-u", slot: 0, hash: picture.hash, type: "image/jpeg", size: picture.size };
  const other = await f.upload("other-bytes");
  assert.equal((await f.put(teammatesSegmentId("mates-abc", 0), segment(r, [{ ...asset, hash: "f".repeat(64) }]))).status, 503, "Pictures must be stored first");
  assert.equal((await f.put(teammatesSegmentId("mates-abc", 0), segment(r, [asset]))).status, 200);
  f.access.images = false;
  const more = { ...r, messages: [...r.messages, { id: "msg-u2", role: "user" as const, text: "And this?", at: at(3), images: 1 }] };
  assert.equal((await f.put(teammatesSegmentId("mates-abc", 0), segment(more, [asset, { messageId: "msg-u2", slot: 0, hash: other.hash, type: "image/jpeg", size: other.size }]), 1)).status, 403, "Plus cannot add pictures");
  assert.equal((await f.put(teammatesSegmentId("mates-abc", 0), segment(more, [asset]), 1)).status, 200, "Plus keeps the pictures already stored");
  assert.equal((await f.put(teammatesSegmentId("mates-abc", 0), segment(more), 2)).status, 200, "Plus writes text");
  f.access.writable = false;
  assert.equal((await f.put(teammatesSegmentId("mates-abc", 0), segment(more), 3)).status, 403, "Free accounts do not store teammate chats");
  assert.equal((await f.call({ action: "teammates_get", conversationId: teammatesSegmentId("mates-abc", 0) })).status, 200, "Reading back stays possible");
});

test("only confirmed teammate segments index text, with independent revisions and isolated failures", async () => {
  const d1 = createTestD1();
  d1.sqlite.exec(await readFile(new URL("../d1/0010_conversation_text_index.sql", import.meta.url), "utf8"));
  d1.sqlite.exec(await readFile(new URL("../d1/0011_conversation_text_index_folded.sql", import.meta.url), "utf8"));
  const f = await fixture({ STUDY_DB: d1, HISTORY_SEARCH_ENABLED: "true" });
  const r = room();
  assert.equal((await f.put(teammatesHeadId("mates-abc"), teammatesHead("mates-abc", r))).status, 200);
  const id0 = teammatesSegmentId("mates-abc", 0), id1 = teammatesSegmentId("mates-abc", 1);
  assert.equal((await f.put(id0, segment(r))).status, 200);
  const other = { ...segment(r), segment: 1, messages: [{ id: "other", role: "user" as const, text: "Second segment", at: at(3) }] };
  assert.equal((await f.put(id1, other)).status, 200);
  assert.equal((await f.put(id0, { ...segment(r), messages: [{ id: "msg-u", role: "user", text: "Revised text", at: at(4) }] }, 1)).status, 200);
  assert.equal((await f.put(id0, segment(r), 0)).status, 200, "receipt replay succeeds");
  assert.deepEqual(d1.sqlite.prepare("select conversation_id, revision, text from conversation_text_index order by conversation_id, ordinal").all().map(row => ({ ...row })), [
    { conversation_id: id0, revision: 2, text: "Revised text" },
    { conversation_id: id1, revision: 1, text: "Second segment" },
  ]);
  assert.equal((await f.put(id1, { ...other, messages: [{ id: "other", role: "user", text: "Updated second segment", at: at(5) }] }, 1)).status, 200);
  assert.equal(Number(d1.sqlite.prepare("select count(*) n from conversation_text_index where conversation_id = ?").get(id1)!.n), 1);
  const broken = await fixture({ STUDY_DB: createTestD1(), HISTORY_SEARCH_ENABLED: "true" });
  assert.equal((await broken.put(id0, segment(r))).status, 200, "index failure does not fail CAS commit");
  const off = await fixture({ STUDY_DB: createTestD1() });
  assert.equal((await off.put(id0, segment(r))).status, 200, "switch off never touches missing D1 table");
});
