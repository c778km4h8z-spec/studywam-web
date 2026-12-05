import test from "node:test";
import assert from "node:assert/strict";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import type useHistoryPersistence from "../src/history/useHistoryPersistence.ts";
import type { HistoryPersistenceDeps } from "../src/history/useHistoryPersistence.ts";
import type { SolveHistorySession } from "../src/solve/useSolveSession.ts";
import { projectDiagramMessage, validStoredDiagrams } from "../shared/diagramMessage.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";

const labels = ["(1, 2)", "x=1"];

async function fixture() {
  const records: any[] = [];
  const events: string[] = [];
  const loaded = await loadRuntimeHook<typeof useHistoryPersistence>("src/history/useHistoryPersistence.ts", {
    "src/history/historyImages.ts": { persistHistoryMessageImages: async () => { events.push("images"); } },
    "src/localStudyStorage.ts": {
      reserveHistoryWrite: async (ownerId: string, sessionId: string) => ({ ownerId, sessionId, version: records.length + 1, token: `fixture-${records.length + 1}` }),
      saveHistorySession: async (record: unknown) => { events.push("save"); records.push(JSON.parse(JSON.stringify(record))); return []; },
    },
  });
  const deps: HistoryPersistenceDeps = { historyOwnerId: "synthetic-history-owner", historyOwnerRef: { current: "synthetic-history-owner" },
    historyPruneAcknowledged: true, explainRouteKeyRef: { current: "" }, entries: [], flashcards: [], hasFeature: () => true,
    scheduleHistoryDeletionTombstones: () => { events.push("prune"); }, refreshLocalStudyData: async () => { events.push("refresh"); return []; },
    setLocalStorageError: () => {}, cloudRuntime: { schedule: () => { events.push("cloud"); } } };
  const actions = loaded.hook(deps);
  const save = (diagramForbid?: unknown, assistant = { id: "practice-assistant", role: "assistant", displayText: "Compare the curve.", apiContent: "Compare the curve." }) => {
    const session: Omit<SolveHistorySession, "diagramForbid"> & { diagramForbid?: unknown } = { id: "practice-history", createdAt: "2026-10-09T10:00:00.000Z",
      problem: "Describe this quadratic.", title: "Practice quadratic", source: diagramForbid ? "generated_practice" : "manual",
      ...(diagramForbid === undefined ? {} : { diagramForbid }) };
    // Invalid legacy data deliberately crosses the runtime validation boundary.
    return actions.persistHistorySnapshot({ session: session as SolveHistorySession, messages: [
      { id: "practice-user", role: "user", displayText: "Describe this quadratic.", apiContent: "Describe this quadratic." },
      assistant,
    ], subjectKey: "math", ownerId: deps.historyOwnerId, isCurrent: () => true });
  };
  return { records, events, save, close: loaded.close };
}

test("real solve history persistence keeps the validated session forbid list in the saved local record", async () => {
  const f = await fixture();
  try {
    assert.equal(await f.save(labels), true);
    assert.equal(f.records.length, 1);
    assert.deepEqual(f.records[0].diagramForbid, labels);
    assert.equal(f.records[0].ownerId, "synthetic-history-owner");
    assert.equal(f.records[0].historyType, "solve");
    assert.equal(f.records[0].messages.length, 2);
    assert.equal(f.records[0].answer, undefined);
    assert.deepEqual(f.events, ["images", "save", "prune", "cloud", "refresh"]);
  } finally { await f.close(); }
});

test("real history persistence scrubs both raw diagram markers and restored unsanitized placements using the session list", async () => {
  const f = await fixture();
  const source = `Compare.\n<diagram>${JSON.stringify({ schemaVersion: 1, type: "plot", title: "Compare points",
    alt: "One marked point sits above the origin.", x: [-2, 4], y: [-2, 5],
    fns: [{ expr: "x^2", label: "Given curve", role: "given" }],
    points: [{ x: 1, y: 2, label: "Vertex (1, 2)", role: "given" }, { x: 0, y: 0, label: "Origin", role: "given" }] })}</diagram>\nExplain the height.`;
  const stored = projectDiagramMessage(source);
  assert.equal(stored.diagrams?.[0].spec?.type, "plot");
  assert.equal((stored.diagrams?.[0].spec as any).points[0].label, "Vertex (1, 2)", "the fixture simulates an older unfiltered placement");
  try {
    for (const assistant of [
      { id: "raw-diagram", role: "assistant", displayText: source, apiContent: source },
      { id: "stored-diagram", role: "assistant", ...stored },
    ]) {
      assert.equal(await f.save(labels, assistant), true);
      const message = f.records.at(-1).messages[1];
      assert.equal(message.diagrams.length, 1);
      assert.equal(message.diagrams[0].spec.points[0].label, "");
      assert.equal(message.diagrams[0].spec.points[1].label, "Origin");
      assert.equal(message.diagrams[0].spec.fns[0].label, "Given curve");
      assert.deepEqual([message.diagrams[0].spec.points[0].x, message.diagrams[0].spec.points[0].y], [1, 2]);
      assert.equal(validStoredDiagrams(message.diagrams, message.displayText, { forbid: labels }), true);
      assert.doesNotMatch(message.displayText, /schemaVersion|<\/?diagram>|Vertex \(1, 2\)/);
      assert.deepEqual(f.records.at(-1).diagramForbid, labels);
    }
    assert.equal(f.records.length, 2);
    assert.equal(f.events.filter(event => event === "cloud").length, 2);
  } finally { await f.close(); }
});

test("real solve history persistence omits absent or invalid forbid lists without blocking ordinary history saves", async () => {
  const f = await fixture();
  try {
    for (const value of [undefined, "x=1", [7], [""], ["x".repeat(41)], Array.from({ length: 13 }, () => "x=1")]) {
      assert.equal(await f.save(value), true);
      assert.equal(f.records.at(-1).diagramForbid, undefined);
    }
    assert.equal(f.records.length, 6);
    assert.equal(f.events.filter(event => event === "cloud").length, 6);
  } finally { await f.close(); }
});

test("actual history restore filters raw and older stored diagrams only for a valid nonempty session forbid list", async () => {
  const source = `Compare.\n<diagram>${JSON.stringify({ schemaVersion: 1, type: "plot", title: "Compare points",
    alt: "One marked point sits above the origin.", x: [-2, 4], y: [-2, 5],
    fns: [{ expr: "x^2", label: "Given curve", role: "given" }],
    points: [{ x: 1, y: 2, label: "Vertex (1, 2)", role: "given" }, { x: 0, y: 0, label: "Origin", role: "given" }] })}</diagram>\nExplain the height.`;
  const stored = projectDiagramMessage(source);
  const messages = [
    { id: "restore-user", role: "user", displayText: "I wrote x^2." },
    { id: "restore-raw", role: "assistant", displayText: source },
    { id: "restore-stored", role: "assistant", displayText: stored.displayText, diagrams: stored.diagrams },
  ];
  const session = { id: "practice-restore", messages };
  const io = {
    getImage: async () => { throw new Error("text-only restoration must not read image storage"); },
    readImage: async () => { throw new Error("text-only restoration must not decode images"); },
  };
  const filtered = await restoreHistoryMessages({ ...session, diagramForbid: ["  (1, 2)  ", " x=1 "] }, io);
  assert.equal(filtered[0].displayText, messages[0].displayText);
  for (const message of filtered.slice(1)) {
    assert.equal(message.diagrams?.length, 1);
    const plot = message.diagrams![0].spec;
    assert.equal(plot?.type, "plot");
    if (plot?.type !== "plot") assert.fail("expected the restored plot descriptor");
    assert.equal(plot.points?.[0].label, "");
    assert.equal(plot.points?.[1].label, "Origin");
    assert.equal(plot.fns?.[0].label, "Given curve");
    assert.equal(plot.fns?.[0].expr, "x^2");
    assert.deepEqual(plot.points?.map(point => [point.x, point.y]), [[1, 2], [0, 0]]);
    assert.deepEqual(plot.x, [-2, 4]);
    assert.deepEqual(plot.y, [-2, 5]);
    assert.equal(message.displayText, stored.displayText);
    assert.equal(message.apiContent, message.displayText, "follow-up request content uses the restored marker-free body");
    assert.doesNotMatch(message.displayText, /schemaVersion|<\/?diagram>|Vertex \(1, 2\)/);
    assert.equal(validStoredDiagrams(message.diagrams, message.displayText, { student: messages[0].displayText, forbid: labels }), true);
  }

  const baseline = await restoreHistoryMessages(session, io);
  assert.equal(baseline[1].displayText, source, "an ordinary legacy raw-marker response keeps its original restoration behavior");
  assert.equal(baseline[1].apiContent, source);
  assert.equal(baseline[1].diagrams, undefined);
  assert.deepEqual(baseline[2].diagrams, stored.diagrams);
  assert.equal((baseline[2].diagrams?.[0].spec as any).points[0].label, "Vertex (1, 2)");
  for (const diagramForbid of [undefined, [7], [""], []]) {
    const ordinary = await restoreHistoryMessages({ ...session, diagramForbid }, io);
    assert.deepEqual(ordinary, baseline, "absent, invalid and empty lists preserve the complete baseline restore result");
  }
});
