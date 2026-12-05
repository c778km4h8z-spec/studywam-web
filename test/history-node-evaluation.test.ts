import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";
import { projectDiagramMessage, validStoredDiagrams } from "../shared/diagramMessage.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { listHistorySessions, readAllHistorySessionsRaw, saveHistorySession } from "../src/localStudyStorage.ts";
import { historyMatchesQuery } from "../src/history.ts";
import { redoHistoryNote } from "../src/solve/redoContext.ts";
import { requestContentFor, requestMessagesWithAnnotations } from "../src/solve/evaluationMarker.ts";

Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
const json = '{"schemaVersion":1,"source":"ai","verdict":"stuck"}';
const screenshotMarker = `<node-evaluation">${json}</node-evaluation>`;
const body = "Compare $x<2$ and $(-3)^2$.\n\n| x | value |\n|---|---|\n| 1 | 9 |";
const contaminated = `${screenshotMarker}${body}`;
const evaluation = { schemaVersion: 1, source: "ai", targetMessageId: "msg-1-history-student", verdict: "stuck", stuckPoint: "Check the sign" };
const noImages = { getImage: async () => null, readImage: async () => assert.fail("No image should be read") };

test("assistant persistence removes screenshot, invalid, duplicate and interrupted node blocks without promoting evidence", () => {
  const fixtures = [
    { raw: contaminated, expected: body },
    { raw: `<node-evaluation>${json}</node-evaluation>${body}`, expected: body },
    { raw: `<node-evaluation">{broken json}</node-evaluation>${body}`, expected: body },
    { raw: `${screenshotMarker}${screenshotMarker}${body}`, expected: body },
    { raw: `${body}<node-evaluation">${json}`, expected: body },
    { raw: `${body}<node-evaluation"`, expected: body },
  ];
  for (const fixture of fixtures) {
    const records = buildHistoryMessageRecords([
      { id: "msg-1-history-student", role: "user", displayText: fixture.raw },
      { id: "msg-2-history-assistant", role: "assistant", displayText: fixture.raw, generationStatus: "incomplete" },
    ]);
    assert.equal(records[0].displayText, fixture.raw, "student text is never sanitized");
    assert.equal(records[1].displayText, fixture.expected);
    assert.equal(records[1].evaluation, undefined, "hidden text does not become new evidence");
    assert.equal(records[1].generationStatus, "incomplete");
    const withEvidence = buildHistoryMessageRecords([{ role: "assistant", displayText: fixture.raw, evaluation }])[0];
    assert.deepEqual(withEvidence.evaluation, evaluation, "independent evidence remains intact");
  }
});

test("old canonical history restores clean assistant text for text and image follow-ups without mutating records", async () => {
  const userText = `Student quoted ${screenshotMarker} and wrote $x<2$.`;
  const session = { id: "node-history-reopen", cloudCanonical: true, messages: [
    { id: "msg-1-history-student", role: "user", displayText: userText, imageIds: ["original-request-bytes"] },
    { id: "msg-2-history-assistant", role: "assistant", displayText: contaminated },
  ] };
  const original = structuredClone(session);
  const requested: string[] = [];
  const restored = await restoreHistoryMessages(session, {
    getImage: async id => { requested.push(id); return { blob: new Blob(["same-request-image"]) }; },
    readImage: async blob => ({ dataUrl: `data:image/png;base64,${await blob.text()}`, mediaType: "image/png", base64: await blob.text() }),
  });
  assert.deepEqual(requested, ["original-request-bytes"]);
  assert.equal(restored[0].displayText, userText);
  const userBlocks = restored[0].apiContent as Array<{ type: string; text?: string; source?: { data?: string } }>;
  assert.equal(userBlocks[0].source?.data, "same-request-image");
  assert.equal(userBlocks.at(-1)?.text, userText);
  assert.equal(restored[1].displayText, body);
  assert.equal(restored[1].apiContent, body);
  assert.equal(restored[1].evaluation, undefined);
  assert.equal(requestContentFor(restored[1] as { role: string; apiContent: unknown }), body);
  assert.deepEqual(session, original, "reading old records must not migrate or rewrite them");
  const persisted = buildHistoryMessageRecords(restored);
  assert.equal(persisted[1].displayText, body);
  assert.equal(persisted[1].evaluation, undefined);
});

test("old records are projected clean for history/search/redo while raw CAS and backup reads retain original bytes", async () => {
  const ownerId = "node-history-read-owner";
  const session = { id: "node-history-read", ownerId, updatedAt: "2026-10-10T00:00:00Z", wrongBookEntryId: "wrong-node", messages: [
    { id: "msg-1-history-student", role: "user", displayText: "$x<2$" },
    { id: "msg-2-history-assistant", role: "assistant", displayText: contaminated, text: contaminated, content: contaminated },
  ] };
  await saveHistorySession(session, { prune: false });
  const projected = (await listHistorySessions(ownerId, { prune: false }))[0];
  for (const field of ["displayText", "text", "content"]) assert.equal(projected.messages![1][field], body);
  assert.equal(historyMatchesQuery({ messages: projected.messages }, "schemaVersion"), false);
  assert.equal(historyMatchesQuery({ messages: projected.messages }, "Compare"), true);
  const note = redoHistoryNote({ id: "wrong-node" }, [projected], ownerId);
  assert.match(note, /Compare/);
  assert.doesNotMatch(note, /node-evaluation|schemaVersion|source.*ai/);
  const raw = (await readAllHistorySessionsRaw(ownerId))[0];
  assert.equal(raw.messages![1].displayText, contaminated);
  assert.equal(raw.messages![1].text, contaminated);
  assert.equal(raw.messages![1].evaluation, undefined);
});

test("request content removes existing node blocks at every assistant text-block boundary and retains images and users", () => {
  for (let split = 0; split <= contaminated.length; split += 1) {
    const blocks = [{ type: "text", text: contaminated.slice(0, split) }, { type: "text", text: contaminated.slice(split) }];
    const clean = requestContentFor({ role: "assistant", apiContent: blocks }) as Array<{ text: string }>;
    assert.equal(clean.map(block => block.text).join(""), body, `text boundary ${split}`);
    assert.equal(blocks.map(block => block.text).join(""), contaminated, "input arrays remain unchanged");
    assert.equal(requestContentFor({ role: "user", apiContent: blocks }), blocks);
    const image = { type: "image", source: { type: "base64", data: "between-text-blocks" } };
    const mixed = [blocks[0], image, blocks[1]];
    const cleanMixed = requestContentFor({ role: "assistant", apiContent: mixed }) as Array<{ text?: string }>;
    assert.equal(cleanMixed.map(block => block.text ?? "").join(""), body, `image boundary ${split}`);
    assert.equal(cleanMixed[1], image);
    assert.equal(requestContentFor({ role: "user", apiContent: mixed }), mixed);
  }
  const image = { type: "image", source: { type: "base64", data: "request-image" } };
  const blocks = [{ type: "text", text: contaminated }, image, { type: "text", text: "Next question" }];
  const clean = requestContentFor({ role: "assistant", apiContent: blocks }) as unknown[];
  assert.deepEqual(clean[0], { type: "text", text: body });
  assert.equal(clean[1], image);
  assert.equal(clean[2], blocks[2]);
  const unchanged = [image];
  assert.equal(requestContentFor({ role: "assistant", apiContent: unchanged }), unchanged);
  const ordinary = [{ type: "text", text: "Let $x<" }, { type: "text", text: "2$. <node-evaluation-example> stays visible." }];
  assert.equal(requestContentFor({ role: "assistant", apiContent: ordinary }), ordinary);
});

test("validated evidence is reinserted once and student corrections clean the annotation bypass", () => {
  const request = requestContentFor({ role: "assistant", apiContent: contaminated, evaluation }) as string;
  assert.equal(request.match(/<node-evaluation>/g)?.length, 1);
  assert.doesNotMatch(request, /<node-evaluation"|targetMessageId/);
  assert.ok(request.endsWith(body));
  const user = { id: evaluation.targetMessageId, role: "user", revision: "r1", apiContent: "My sign is correct", nodeAnnotation: {
    schemaVersion: 1, source: "student", targetMessageId: evaluation.targetMessageId,
    targetRevision: "r1", state: "open", comment: "The sign is correct", updatedAt: "2026-10-10T00:00:00Z",
  } };
  const messages = requestMessagesWithAnnotations([user, { role: "assistant", apiContent: contaminated, evaluation: { ...evaluation, targetRevision: "r1" } }]);
  assert.equal(messages[0].content, user.apiContent);
  assert.match(String(messages[1].content), /The student corrected/);
  assert.match(String(messages[1].content), /Compare/);
  assert.doesNotMatch(String(messages[1].content), /node-evaluation|schemaVersion|verdict/);
});

test("node cleanup shifts stored diagram anchors while preserving the same validated drawing", async () => {
  const spec = { schemaVersion: 1, type: "plot", title: "Line", alt: "A straight line", x: [0, 2], fns: [{ expr: "x+1", label: "Line", role: "student" }] };
  const original = projectDiagramMessage(`${screenshotMarker}before<diagram>${JSON.stringify(spec)}</diagram>after`, { student: "x+1" });
  assert.equal(original.diagrams?.[0].at, screenshotMarker.length + 6);
  const messages = [{ role: "user", displayText: "x+1" }, { role: "assistant", ...original }];
  const saved = buildHistoryMessageRecords(messages);
  assert.equal(saved[1].displayText, "beforeafter");
  assert.equal(saved[1].diagrams?.[0].at, 6);
  assert.deepEqual(saved[1].diagrams?.[0].spec, original.diagrams?.[0].spec);
  assert.equal(validStoredDiagrams(saved[1].diagrams, saved[1].displayText, { student: "x+1" }), true);
  const restored = await restoreHistoryMessages({ id: "old-node-diagram", messages }, noImages);
  assert.equal(restored[1].displayText, "beforeafter");
  assert.deepEqual(restored[1].diagrams, saved[1].diagrams);
  const request = requestContentFor({ role: "assistant", apiContent: restored[1].apiContent, diagrams: restored[1].diagrams }) as string;
  assert.equal(request.startsWith("before<diagram>"), true);
  assert.equal(request.endsWith("</diagram>after"), true);
  assert.doesNotMatch(request, /node-evaluation|verdict/);
});
