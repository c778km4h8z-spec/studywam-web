import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";
import { parseSolveReply } from "../shared/solveReply.ts";
import { validNodeEvaluation } from "../src/ui/nodeEvidence.ts";
import { evaluationMarkerFor, requestContentFor } from "../src/solve/evaluationMarker.ts";
import { visibleStudyAnswer } from "../shared/studyAnswerText.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { saveHistorySession, readAllHistorySessionsRaw } from "../src/localStudyStorage.ts";
import { buildConversationDocument, restoreConversation, type ConversationSyncDependencies } from "../src/cloud/conversationSync.ts";
import { contentHash, stableJson, validateConversation } from "../shared/conversationCloud.ts";
import { getStudySystemPrompt } from "../cloudflare/compat/_lib/study-prompts.js";

Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
const target = { id: "msg-1-after-hint", role: "user", text: "The answer is 9", revision: "r1" };
const base = { schemaVersion: 1, source: "ai", verdict: "got_it", targetMessageId: target.id, targetRevision: "r1" };
const marker = (value: unknown) => `<node-evaluation>${JSON.stringify(value)}</node-evaluation>\nCheck the next step.`;

for (const verdict of ["got_it", "stuck"] as const) {
  for (const afterHint of [true, false, "true", 1, null, {}, [], undefined]) {
    test(`afterHint is retained only for got_it true: ${verdict}/${JSON.stringify(afterHint)}`, () => {
      const input = { ...base, verdict, afterHint };
      const expected = verdict === "got_it" && afterHint === true;
      const parsed = parseSolveReply(marker(input), target.id);
      const normalized = validNodeEvaluation(input, target);
      assert.equal(Object.hasOwn(parsed.evaluation!, "afterHint"), expected);
      assert.equal(Object.hasOwn(normalized!, "afterHint"), expected);
      assert.equal(evaluationMarkerFor(input).includes('"afterHint":true'), expected);
      assert.equal(parsed.text, "Check the next step.");
      assert.equal(visibleStudyAnswer(marker(input)), parsed.text);
      assert.equal(parsed.evaluation?.targetMessageId, target.id);
      assert.equal(parsed.evaluation?.targetRevision, "r1");
    });
  }
}

test("afterHint never relaxes target, revision, empty-answer or verdict checks", () => {
  const input = { ...base, afterHint: true };
  assert.equal(parseSolveReply(marker(input)).evaluation, undefined);
  assert.equal(parseSolveReply(marker({ ...input, targetMessageId: "other" }), target.id).evaluation, undefined);
  assert.equal(parseSolveReply(marker({ ...input, verdict: "open" }), target.id).evaluation, undefined);
  assert.equal(validNodeEvaluation(input, { ...target, revision: "r2" }), null);
  assert.equal(validNodeEvaluation(input, { ...target, text: "不知道" }), null);
  assert.equal(validNodeEvaluation({ ...input, verdict: "open" }, target), null);
  const old = parseSolveReply(marker(base), target.id).evaluation;
  assert.deepEqual(old, base);
  const stuck = { ...base, verdict: "stuck", afterHint: true, slipKind: "careless", stuckPoint: "Check the sign" };
  assert.equal(parseSolveReply(marker(stuck), target.id).evaluation?.slipKind, "careless");
  assert.equal(validNodeEvaluation(stuck, target)?.stuckPoint, "Check the sign");
});

test("request replay includes afterHint once, omits target identity and stays hidden in the body", () => {
  const evaluation = { ...base, afterHint: true };
  const request = requestContentFor({ role: "assistant", apiContent: marker(evaluation), evaluation }) as string;
  assert.equal(request.match(/<node-evaluation>/g)?.length, 1);
  assert.match(request, /"afterHint":true/);
  assert.doesNotMatch(request, /targetMessageId|targetRevision/);
  assert.equal(visibleStudyAnswer(request), "Check the next step.");
  assert.equal(parseSolveReply(request, target.id).evaluation?.afterHint, true);
});

// Handwritten simulation of the schema-1 whitelist projection based on v214 a62e555a,
// shared/conversationCloud.ts:37-54,75-76, independent of current canonicalSession.
// This regression check does not run the old Android APK or prove its behavior;
// it is not device validation.
const v214SessionFields = ["subject", "historyType", "title", "problem", "explanation", "feedbackRaw", "hadImage", "wrongBookEntryId", "completed", "createdAt", "updatedAt", "activeDurationMs", "lastStoppedAt", "lastStoppedMessageId", "contextTarget", "revisions", "diagramForbid"];
const v214MessageFields = ["role", "displayText", "hadImage", "imageCount", "evaluation", "selfClaim", "nodeAnnotation", "revision", "generationStatus", "submission", "diagrams"];
function v214WhitelistAccepts(session: Record<string, any>): boolean {
  const pick = (source: Record<string, any>, fields: string[]) => Object.fromEntries(fields.filter(key => source[key] !== undefined).map(key => [key, source[key]]));
  const canonical = { ...pick(session, v214SessionFields), id: session.id, messages: session.messages.map((message: Record<string, any>, index: number) => ({
    ...pick(message, v214MessageFields),
    ...(message.imageIds?.length && !message.imageCount ? { imageCount: message.imageIds.length } : {}),
    id: message.id || `legacy:${session.id}:${index}`,
  })) };
  return stableJson(canonical) === stableJson(session);
}

test("IndexedDB, history restoration and current cloud restore preserve nested afterHint; simulated legacy whitelist projection regression check (not device validation)", async () => {
  const evaluation = { ...base, afterHint: true };
  const messages = buildHistoryMessageRecords([
    { ...target, displayText: target.text },
    { id: "msg-2-after-hint", role: "assistant", displayText: marker(evaluation), evaluation },
  ]);
  const session = { id: "after-hint-roundtrip", ownerId: "after-hint-owner", messages };
  await saveHistorySession(session, { prune: false });
  const stored = (await readAllHistorySessionsRaw(session.ownerId)).find(item => item.id === session.id)!;
  assert.deepEqual(stored.messages![1].evaluation, evaluation);
  const restored = await restoreHistoryMessages(stored, { getImage: async () => null, readImage: async () => assert.fail("No image expected") });
  assert.deepEqual(restored[1].evaluation, evaluation);
  assert.equal(restored[1].displayText, "\nCheck the next step.");
  const { document } = await buildConversationDocument(stored, false, async () => null);
  validateConversation(document);
  assert.deepEqual(document.session.messages[1].evaluation, evaluation);
  assert.equal(v214WhitelistAccepts(document.session), true);
  const unknownMessageField = structuredClone(document);
  unknownMessageField.session.messages[1].afterHint = true;
  assert.equal(v214WhitelistAccepts(unknownMessageField.session), false);
  assert.throws(() => validateConversation(unknownMessageField), /unexpected_history_fields/);
  assert.equal(v214WhitelistAccepts({ ...document.session, afterHint: true }), false);
  let cloudRestored: any;
  const dependencies = {
    ownerId: session.ownerId, images: false, signal: new AbortController().signal,
    request: async () => ({ row: { content_hash: await contentHash(stableJson(document)) }, document: structuredClone(document) }),
    restore: async (_expected: unknown, incoming: unknown) => { cloudRestored = incoming; },
    state: async () => ({}),
  } as unknown as ConversationSyncDependencies;
  await restoreConversation(dependencies, session.id, null);
  assert.deepEqual(cloudRestored.messages[1].evaluation, evaluation);
  assert.deepEqual(validNodeEvaluation(cloudRestored.messages[1].evaluation, target), evaluation);
});

test("teacher prompt limits afterHint to previously prompted correct steps", () => {
  const prompt = getStudySystemPrompt("math", "solve");
  assert.match(prompt, /本轮之前老师已给过提示（提示阶梯、反问或指出位置）/);
  assert.match(prompt, /独立答出时不写，stuck 时不写/);
  assert.match(prompt, /"verdict":"got_it","afterHint":true/);
});
