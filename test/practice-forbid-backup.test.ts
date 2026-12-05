import test from "node:test";
import assert from "node:assert/strict";
import { toCloudRecord, mergeCloudStudyRecords } from "../src/cloudStudySync.ts";
import { mergeStudyBackupData, validateStudyBackup } from "../src/studyBackup.ts";
import { buildConversationDocument } from "../src/cloud/conversationSync.ts";
import { validateConversation } from "../shared/conversationCloud.ts";
import { projectDiagramMessage } from "../shared/diagramMessage.ts";

const stamp = "2026-10-09T00:00:00.000Z";
const entry = {
  id: "practice-forbid-entry", source: "generated_practice", problem: "Find the vertex.",
  subject: "math", dateAdded: stamp, nextReview: stamp, updatedAt: stamp, status: "active",
  diagramForbid: ["(1, 2)"],
};

test("practice metadata survives the JSON backup format and collection restore", () => {
  const file = JSON.parse(JSON.stringify({
    format: "studywam-local-backup", version: 1,
    data: { entries: [entry], flashcards: [], customChaptersBySubject: {}, historySessions: [], images: [] },
  }));
  const backup = validateStudyBackup(file);
  const restored = mergeStudyBackupData({ entries: [], flashcards: [], customChaptersBySubject: {} }, backup);
  assert.deepEqual(restored.entries[0].diagramForbid, ["(1, 2)"]);
  assert.equal(restored.entries[0].source, "generated_practice");
  assert.equal(restored.entries[0].answer, undefined);
});

test("practice metadata survives wrong-book cloud record serialization and a new-device restore", () => {
  const record = toCloudRecord("mistake", { ...entry, diagramForbid: ["  (1, 2)  "] })!;
  assert.deepEqual(record.payload.diagramForbid, ["(1, 2)"]);
  assert.equal(record.payload.source, "generated_practice");
  const restored = mergeCloudStudyRecords({}, JSON.parse(JSON.stringify([record])));
  assert.deepEqual(restored.entries[0].diagramForbid, ["(1, 2)"]);
  assert.equal(restored.entries[0].source, "generated_practice");
});

test("legacy wrong-book writer omission retains labels only for the same question and explicit empty clears", () => {
  const legacy = toCloudRecord("mistake", { ...entry, updatedAt: "2026-10-10T00:00:00.000Z" })!;
  delete legacy.payload.diagramForbid;
  const retained = mergeCloudStudyRecords({ entries: [entry] }, [legacy]);
  assert.deepEqual(retained.entries[0].diagramForbid, ["(1, 2)"]);
  const cleared = mergeCloudStudyRecords({ entries: [entry] }, [{ ...legacy, payload: { ...legacy.payload, diagramForbid: [] } }]);
  assert.deepEqual(cleared.entries[0].diagramForbid, []);
  const changed = mergeCloudStudyRecords({ entries: [entry] }, [{ ...legacy, payload: { ...legacy.payload, problem: "Another question." } }]);
  assert.equal(changed.entries[0].diagramForbid, undefined);
});

test("malformed wrong-book cloud metadata is ignored without dropping the question", () => {
  for (const value of [null, "x=1", [7], [""], ["x".repeat(41)]]) {
    const outgoing = toCloudRecord("mistake", { ...entry, diagramForbid: value })!;
    assert.equal(outgoing.payload.diagramForbid, undefined);
    const incoming = mergeCloudStudyRecords({}, [{ ...outgoing, payload: { ...outgoing.payload, diagramForbid: value } }]);
    assert.equal(incoming.entries[0].diagramForbid, undefined);
    assert.equal(incoming.entries[0].problem, entry.problem);
    const newer = { ...outgoing, updatedAt: "2026-10-10T00:00:00.000Z", payload: { ...outgoing.payload, diagramForbid: value } };
    const ignored = mergeCloudStudyRecords({ entries: [entry] }, [newer]);
    assert.deepEqual(ignored.entries[0].diagramForbid, ["(1, 2)"]);
  }
});

test("conversation validation rejects stored answer labels and accepts their scrubbed roundtrip", async () => {
  const reply = `<diagram>${JSON.stringify({ schemaVersion: 1, type: "plot", title: "Given parabola", alt: "A quadratic curve.",
    x: [-1, 3], fns: [{ expr: "x^2-2x+3", label: "Given expression", role: "given" }],
    points: [{ x: 1, y: 2, label: "Vertex (1, 2)", role: "given" }] })}</diagram>`;
  const session = {
    id: "practice-cloud-diagram", historyType: "solve", problem: entry.problem, diagramForbid: entry.diagramForbid,
    messages: [{ id: "question", role: "user", displayText: entry.problem },
      { id: "answer", role: "assistant", ...projectDiagramMessage(reply, { forbid: entry.diagramForbid }) }],
  };
  const snapshot = await buildConversationDocument(session, false, async () => null);
  validateConversation(snapshot.document);
  assert.equal(snapshot.document.session.messages[1].diagrams[0].spec.points[0].label, "");
  snapshot.document.session.messages[1].diagrams = projectDiagramMessage(reply).diagrams;
  assert.throws(() => validateConversation(snapshot.document), /invalid_diagrams/);
});
