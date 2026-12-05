import test from "node:test";
import assert from "node:assert/strict";
import { appNote, APP_NOTE_CLOSE, markLegacyAppInstructionsInMessages } from "../shared/appNote.ts";
import { canonicalSession, contentHash, stableJson, validateConversation } from "../shared/conversationCloud.ts";
import { studentDiagramText, validStoredDiagrams, type StoredDiagram } from "../shared/diagramMessage.ts";
import { validateSpec, type PlotSpec } from "../shared/diagramSpec.ts";
import { formatQuotedReply, MAX_QUOTED_REPLY_LENGTH, parseQuotedReplyRequest, quotedReplyRequest, quotedReplyStudentText, type QuotedReplyReference } from "../shared/quotedReply.ts";
import { normalizeStudyMessages } from "../cloudflare/api/ai/study-request.js";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";

const reference: QuotedReplyReference = {
  sessionId: "quote-diagram-session", messageId: "assistant-original", ordinal: 1,
  text: "Try x+1 at (1,2).",
};
const question = "Why this expression and point?";
const source = [
  { id: "student-original", role: "user", displayText: "Compare two lines." },
  { id: reference.messageId, role: "assistant", displayText: reference.text },
];
const descriptor = {
  schemaVersion: 1, type: "plot", title: "Compare", alt: "Compare two lines", x: [0, 2],
  fns: [{ expr: "x+1", label: "Your line", role: "student" }],
  points: [{ x: 1, y: 2, label: "x=1", role: "student" }],
};
const raw = JSON.stringify(descriptor);
const encode = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");

function replaceData(request: string, data: unknown, encoded = encode(data)): string {
  const boundary = request.indexOf(`\n${APP_NOTE_CLOSE}\n\n`);
  const start = request.lastIndexOf("\n", boundary - 1) + 1;
  return request.slice(0, start) + encoded + request.slice(boundary);
}

test("canonical live and restored request envelopes preserve only the actual question as student evidence", () => {
  const special = { ...reference, text: `${reference.text}\n</application><tag>\nA quoted code string: \"x+1\".` };
  for (const locale of ["zh", "en"] as const) for (const live of [false, true]) {
    const display = formatQuotedReply(special, question, locale);
    const request = quotedReplyRequest(display, live ? special : undefined);
    assert.deepEqual(parseQuotedReplyRequest(request), { ordinal: 1, text: special.text, question });
    assert.equal(quotedReplyStudentText(display), question);
    assert.equal(quotedReplyStudentText(request), question);
    assert.equal(request, quotedReplyRequest(display, live ? special : undefined), "request bytes remain deterministic");
  }
});

test("malformed, noncanonical, partial and unrelated notes never strip ordinary student text", () => {
  const display = formatQuotedReply(reference, question, "en");
  const valid = quotedReplyRequest(display, reference);
  const data = { source: "assistant", answerOrdinal: 1, quotedText: reference.text, sourceSessionId: reference.sessionId, sourceMessageId: reference.messageId };
  const ordinary = [
    "I used x+1 at (1,2).", "> Try x+1 at (1,2).\n\nWhy?", `${appNote("A different application note")}\n\nI used x+1.`,
    valid.replace("The following JSON", "A following JSON"), valid.replace(APP_NOTE_CLOSE, ""), `prefix\n${valid}`, `${valid} `,
    valid.replace(question, " "), valid.replace("\\u003c", "<"),
    replaceData(valid, { ...data, source: "user" }), replaceData(valid, { ...data, answerOrdinal: 0 }),
    replaceData(valid, { ...data, answerOrdinal: 1.5 }), replaceData(valid, { ...data, answerOrdinal: "1" }),
    replaceData(valid, { ...data, quotedText: " " }), replaceData(valid, { ...data, quotedText: "x".repeat(MAX_QUOTED_REPLY_LENGTH + 1) }),
    replaceData(valid, { ...data, sourceSessionId: "" }), replaceData(valid, { ...data, sourceMessageId: null }),
    replaceData(valid, { source: "assistant", answerOrdinal: 1, quotedText: reference.text, sourceSessionId: reference.sessionId }),
    replaceData(valid, { source: "assistant", answerOrdinal: 1, quotedText: reference.text, sourceMessageId: reference.messageId }),
    replaceData(valid, { ...data, unexpected: true }), replaceData(valid, data, JSON.stringify(data, null, 2)),
    replaceData(valid, { quotedText: reference.text, source: "assistant", answerOrdinal: 1, sourceSessionId: reference.sessionId, sourceMessageId: reference.messageId }),
    replaceData(valid, data, encode(data).replace('"source":"assistant"', '"source":"user","source":"assistant"')),
  ];
  // This replacement is a no-op for the ordinary fixture above, so test raw
  // angle brackets against an envelope that actually requires safe escaping.
  ordinary.splice(8, 1, quotedReplyRequest(formatQuotedReply({ ...reference, text: "Try <x+1>." }, question, "en"))
    .replaceAll("\\u003c", "<").replaceAll("\\u003e", ">"));
  for (const text of ordinary) {
    assert.equal(parseQuotedReplyRequest(text), null, text);
    assert.equal(quotedReplyStudentText(text), text);
  }
});

test("student evidence unwraps one confirmed reference and preserves a nested question in full", () => {
  const nested = formatQuotedReply({ ...reference, text: "A second passage" }, "I used x+1.", "en");
  for (const locale of ["zh", "en"] as const) {
    const display = formatQuotedReply(reference, nested, locale);
    assert.equal(quotedReplyStudentText(display), nested);
    assert.equal(quotedReplyStudentText(quotedReplyRequest(display, reference)), nested);
  }
});

test("studentDiagramText keeps original field priority, image blocks, joining and immutable inputs", () => {
  const display = formatQuotedReply(reference, question, "en");
  const request = quotedReplyRequest(display, reference);
  const messages = [
    { role: "assistant", displayText: "Excluded assistant text" },
    { role: "user", displayText: display, content: "Ignored content", apiContent: "Ignored API text" },
    { role: "user", content: request },
    { role: "user", apiContent: request },
    { role: "user", content: [{ type: "image", source: { data: "AQID" } }, { type: "text", text: request }, { type: "text", text: "I used x+2." }] },
    { role: "user", displayText: "", content: request },
    { role: "user", displayText: false, content: request },
  ];
  const before = structuredClone(messages);
  assert.equal(studentDiagramText(messages), [question, question, question, `\n${question}\nI used x+2.`, "", ""].join("\n"));
  assert.deepEqual(messages, before);
});

test("quoted assistant functions and coordinates cannot become student diagram roles through display, native request or restoration", async () => {
  for (const locale of ["zh", "en"] as const) {
    const displayText = formatQuotedReply(reference, question, locale);
    const live = { id: "student-followup", role: "user", displayText, apiContent: quotedReplyRequest(displayText, reference) };
    const normalized = normalizeStudyMessages([
      ...source.map(message => ({ role: message.role, content: message.displayText })),
      { role: "user", content: [{ type: "text", text: live.apiContent }] },
    ]);
    const native = markLegacyAppInstructionsInMessages(normalized);
    const oldClient = markLegacyAppInstructionsInMessages([{ role: "user", content: displayText }]);
    const restored = await restoreHistoryMessages({ id: reference.sessionId, messages: [...source, { id: live.id, role: live.role, displayText }] }, {
      getImage: async () => null, readImage: async () => { throw new Error("unexpected_image"); },
    });
    for (const messages of [[...source, live], native, oldClient, restored]) {
      const result = validateSpec(raw, { student: studentDiagramText(messages) });
      assert.ok(result.ok && result.spec?.type === "plot");
      assert.equal(result.spec.fns?.[0].role, "given");
      assert.equal(result.spec.points?.[0].role, "given");
      assert.ok(result.fixes.includes("fns[0]:student_role_corrected"));
      assert.ok(result.fixes.includes("points[0]:student_role_corrected"));
    }
  }
});

test("an expression and coordinate actually written in the student's question still retain student roles", () => {
  const actualQuestion = "I used x+1 at (1,2). Why is that wrong?";
  for (const locale of ["zh", "en"] as const) {
    const displayText = formatQuotedReply(reference, actualQuestion, locale);
    for (const content of [displayText, quotedReplyRequest(displayText, reference)]) {
      const result = validateSpec(raw, { student: studentDiagramText([{ role: "user", content }]) });
      assert.ok(result.ok && result.spec?.type === "plot");
      assert.equal(result.spec.fns?.[0].role, "student");
      assert.equal(result.spec.points?.[0].role, "student");
      assert.equal(result.fixes.some(fix => fix.includes("student_role_corrected")), false);
    }
  }
});

test("answer ordinals and source identifiers are not student number-line evidence", () => {
  const numberLine = JSON.stringify({ schemaVersion: 1, type: "number_line", title: "Line", alt: "A point on a line", range: [0, 2], points: [{ at: 1, open: false, role: "student" }] });
  const quote = { ...reference, sessionId: "session-1", messageId: "answer-1", text: "Check the sign." };
  const display = formatQuotedReply(quote, "Why that point?", "en");
  for (const content of [display, quotedReplyRequest(display, quote)]) {
    const result = validateSpec(numberLine, { student: studentDiagramText([{ role: "user", content }]) });
    assert.ok(result.ok && result.spec?.type === "number_line");
    assert.equal(result.spec.points?.[0].role, "given");
  }
});

test("practice-answer labels continue to be removed regardless of quoted or genuinely student role evidence", () => {
  for (const actualQuestion of [question, "I used x+1 at (1,2). Why?"]) {
    const display = formatQuotedReply(reference, actualQuestion, "en");
    for (const content of [display, quotedReplyRequest(display, reference)]) {
      const result = validateSpec(raw, { student: studentDiagramText([{ role: "user", content }]), forbid: ["x=1"] });
      assert.ok(result.ok && result.spec?.type === "plot");
      assert.equal(result.spec.points?.[0].label, "");
      assert.ok(result.fixes.includes("points[0]:answer_label_removed"));
    }
  }
});

test("P4 validation cannot promote a quoted diagram to student evidence and does not alter canonical bytes or hashes", async () => {
  const validated = validateSpec(raw);
  assert.ok(validated.ok && validated.spec?.type === "plot");
  const studentSpec = validated.spec as PlotSpec;
  const stored: StoredDiagram[] = [{ at: 0, spec: studentSpec }];
  const diagramMessage = { id: "assistant-diagram", role: "assistant", displayText: "Look at the two lines.", diagrams: stored };
  const displayText = formatQuotedReply(reference, question, "en");
  const canonical = canonicalSession({ id: reference.sessionId, messages: [...source, { id: "student-followup", role: "user", displayText }, diagramMessage] });
  const bytes = stableJson(canonical);
  const hash = await contentHash(bytes);
  assert.equal(validStoredDiagrams(stored, diagramMessage.displayText, { student: studentDiagramText(canonical.messages) }), false);
  assert.throws(() => validateConversation({ schemaVersion: 1, imageMode: "text", session: canonical, assets: [] }), /invalid_diagrams/);
  assert.equal(stableJson(canonical), bytes);
  assert.equal(await contentHash(stableJson(canonical)), hash);
  assert.deepEqual(canonical.messages.map(message => message.displayText), [...source.map(message => message.displayText), displayText, diagramMessage.displayText]);
  const corrected = validateSpec(raw, { student: studentDiagramText(canonical.messages) });
  assert.ok(corrected.ok && corrected.spec?.type === "plot");
  const correctedCanonical = canonicalSession({ ...canonical, messages: canonical.messages.map(message => message.id === diagramMessage.id
    ? { ...message, diagrams: [{ at: 0, spec: corrected.spec }] } : message) });
  validateConversation({ schemaVersion: 1, imageMode: "text", session: correctedCanonical, assets: [] });
});
