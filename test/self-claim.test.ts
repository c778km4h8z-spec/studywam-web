import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { normalizeMessage, turnsFromMessages } from "../src/ui/workingLineModel.ts";
import { sessionReview } from "../src/solve/sessionReview.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { canonicalSession, validateConversation } from "../shared/conversationCloud.ts";

const opener = { id: "msg-1700000000000-opener", role: "user", displayText: "Find x." };
const question = { id: "msg-1700000000001-q", role: "assistant", displayText: "What is the inverse?" };
const answer = { id: "msg-1700000000002-a", role: "user", displayText: "Subtract two.", revision: "r1" };
const feedback = { id: "msg-1700000000003-f", role: "assistant", displayText: "Continue." };
const claim = { schemaVersion: 1, claimedAt: "2026-09-16T08:00:00.000Z", targetRevision: "r1" };
const base = [opener, question, answer, feedback];
const legacy = [opener, question, { ...answer, selfClaim: claim }, feedback];

test("legacy selfClaim is ignored by normalization, nodes and reports without losing messages", () => {
  for (const value of [claim, true, null, { schemaVersion: 99 }, "old value"]) {
    const messages = [opener, question, { ...answer, selfClaim: value }, feedback];
    assert.deepEqual(normalizeMessage(messages[2]), normalizeMessage(answer));
    assert.deepEqual(turnsFromMessages(messages, "solve"), turnsFromMessages(base, "solve"));
    assert.deepEqual(sessionReview(messages), sessionReview(base));
    assert.deepEqual(turnsFromMessages(messages, "chat"), turnsFromMessages(base, "chat"));
  }
  assert.equal(turnsFromMessages(legacy, "solve")[1].state, "open");
  assert.equal(sessionReview(legacy).answeredTurns, 1);
});

test("legacy claims do not override AI judgments or student annotations", () => {
  for (const verdict of ["got_it", "stuck"] as const) {
    const evaluated = { ...feedback, evaluation: { schemaVersion: 1, source: "ai", targetMessageId: answer.id, targetRevision: "r1", verdict } };
    const messages = [...legacy.slice(0, 3), evaluated];
    assert.equal(turnsFromMessages(messages, "solve")[1].state, verdict);
    assert.equal(sessionReview(messages).steps[0].state, verdict);
    const corrected = { ...answer, selfClaim: claim, nodeAnnotation: { schemaVersion: 1, source: "student", targetMessageId: answer.id, targetRevision: "r1", state: "open", comment: "Still thinking.", updatedAt: claim.claimedAt } };
    assert.equal(turnsFromMessages([opener, question, corrected, evaluated], "solve")[1].state, "open");
  }
});

test("history ignores old claims on either role and never writes them back", async () => {
  const messages = legacy.map(message => ({ ...message, selfClaim: claim }));
  assert.deepEqual(buildHistoryMessageRecords(messages), buildHistoryMessageRecords(base));
  const dependencies = { getImage: async () => null, readImage: async () => { throw new Error("no images"); } };
  const restored = await restoreHistoryMessages({ id: "old-local", messages }, dependencies);
  const plain = await restoreHistoryMessages({ id: "old-local", messages: base }, dependencies);
  assert.deepEqual(restored, plain);
  assert.equal(restored.length, base.length);
  assert.deepEqual(buildHistoryMessageRecords(restored), buildHistoryMessageRecords(plain));
});

test("cloud still accepts an old Android claim while readers ignore it", async () => {
  const session = canonicalSession({ id: "session-p6", historyType: "solve", messages: legacy });
  const document = { schemaVersion: 1, imageMode: "text", session, assets: [] };
  assert.doesNotThrow(() => validateConversation(document));
  assert.deepEqual(session.messages[2].selfClaim, claim);
  const restored = await restoreHistoryMessages({ ...session, cloudCanonical: true }, {
    getImage: async () => null, readImage: async () => { throw new Error("no images"); },
  });
  assert.equal(restored.length, base.length);
  assert.ok(restored.every(message => !Object.hasOwn(message, "selfClaim")));
  assert.deepEqual(sessionReview(restored), sessionReview(base));
  assert.ok(buildHistoryMessageRecords(restored).every(message => !Object.hasOwn(message, "selfClaim")));
  const invalid = structuredClone(document);
  invalid.session.messages[2].selfClaim.mastered = true;
  assert.throws(() => validateConversation(invalid), /invalid_self_claim/);
});

test("transcript and completion panel render legacy claims exactly like unmarked messages", async () => {
  const { createServer } = await import("vite");
  const React = (await import("react")).default;
  const { renderToString } = await import("react-dom/server");
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  try {
    const { default: Transcript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
    const { default: EndPanel } = await vite.ssrLoadModule("/src/solve/SessionEndPanel.tsx");
    const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);
    for (const mode of ["solve", "chat"] as const) {
      const render = (messages: unknown[]) => renderToString(React.createElement(Transcript, { messages, MathText, mode, sessionId: "legacy" }));
      assert.equal(render(legacy), render(base));
      assert.doesNotMatch(render(legacy), /msc-self-claim|我自己想出来了|worked this out myself/i);
    }
    const panel = (messages: unknown[]) => renderToString(React.createElement(EndPanel, {
      messages, subject: "Math", problemContent: "Find x", renderText: (text: string) => text,
      onContinue() {}, onSave() {}, onNext() {},
    }));
    assert.equal(panel(legacy), panel(base));
    assert.doesNotMatch(panel(legacy), /self_claim|自己想出|worked out yourself/);
  } finally { await vite.close(); }
});

test("teacher busy state keeps the last reply live; hidden annotations and claim writes are removed", async () => {
  const transcript = await readFile(new URL("../src/ui/WorkingLineTranscript.tsx", import.meta.url), "utf8");
  assert.match(transcript, /assistantLive=\{isLast && Boolean\(pendingIndicator \|\| pendingContext\?\.active \|\| aiBusy\)/);
  assert.doesNotMatch(transcript, /<NodeAnnotationControl|msc-node-annotation/);
  const parts = await readFile(new URL("../src/solve/conversationParts.tsx", import.meta.url), "utf8");
  assert.match(parts, /aiBusy=\{Boolean\(aiBusy\)\}/);
  for (const path of ["../src/solve/useSolveSession.ts", "../src/ui/WorkingLineTranscript.tsx", "../src/solve/SolveRoute.tsx"]) {
    const source = await readFile(new URL(path, import.meta.url), "utf8");
    assert.doesNotMatch(source, /withSelfClaim|setSelfClaim|onToggleSelfClaim|selfClaimLocked/);
  }
});
