import test from "node:test";
import assert from "node:assert/strict";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { teammatePrompt } from "../cloudflare/api/teammates/prompt.ts";
import { extractDiagram, validateSpec } from "../shared/diagramSpec.ts";

const owner = "33333333-3333-4333-8333-333333333333";
const flow = JSON.stringify({ schemaVersion: 1, type: "flow", title: "GPCR", alt: "Four steps of the GPCR cycle.",
  steps: [{ label: "Rest" }, { label: "Ligand binds" }, { label: "GDP to GTP" }, { label: "Effect" }], loop: { label: "GTP → GDP" } });

async function teammateTurn(id: "teacher" | "mate-0000a002", env: Record<string, string>) {
  const requests: any[] = [];
  const handler = createAskClaudeHandler({ env: { DEEPSEEK_API_KEY: "offline", ...env }, getClient: () => ({}),
    requireUser: async () => ({ id: owner, user_metadata: {} }), unlimitedMode: true,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    loadPromptMemories: async () => ({ text: "", contextText: "", markUsed() {}, tools: null }),
    loadSearchTools: async () => null,
    fetchImpl: async (_url: unknown, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)));
      return Response.json({ choices: [{ message: { content: `Here it is:\n<diagram>${flow}</diagram>\nWhich step turns it off?` }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 10 } });
    } } as any);
  const response = await handler({ httpMethod: "POST", body: JSON.stringify({ subject: "biology", mode: "chat",
    teammate: { version: 1, id }, messages: [{ role: "user", content: "Draw it for me" }] }) });
  assert.equal(response.statusCode, 200, String(response.body));
  return { system: requests[0].messages[0].content as string, body: String(response.body) };
}

test("with diagrams on, the teacher and classmates get the diagram section and their own drawing rules", async () => {
  const teacher = await teammateTurn("teacher", { DIAGRAM_ENABLED: "true" });
  assert.match(teacher.system, /## 示意图/); assert.match(teacher.system, /"type":"flow"/);
  assert.match(teacher.system, /DRAWING: follow the diagram section's guidance/); assert.match(teacher.system, /outranks staying silent/);
  assert.match(teacher.system, /什么时候画（主动画/);
  assert.doesNotMatch(teacher.system, /no diagram blocks/);
  assert.ok(teacher.system.indexOf("## 示意图") < teacher.system.indexOf("DRAWING:"), "The role rules come after, and override, the general diagram advice");
  const kept = extractDiagram(JSON.parse(teacher.body).content?.[0]?.text ?? teacher.body).find(item => item.kind === "diagram");
  assert.ok(kept && kept.kind === "diagram" && validateSpec(kept.json).ok, "A valid diagram in a teammate reply is kept");
  const classmate = await teammateTurn("mate-0000a002", { DIAGRAM_ENABLED: "true" });
  assert.match(classmate.system, /as a classmate scribbling on scratch paper/); assert.match(classmate.system, /must never be left standing/);
});

test("with diagrams off, teammates are told to write text only", async () => {
  const { system } = await teammateTurn("teacher", {});
  assert.doesNotMatch(system, /## 示意图/); assert.doesNotMatch(system, /DRAWING:/);
  assert.match(system, /Use text and inline LaTeX only; no diagram blocks/);
  for (const id of ["teacher", "mate-0000a001"] as const) {
    assert.doesNotMatch(teammatePrompt({ version: 1, id }), /DRAWING:/);
    assert.match(teammatePrompt({ version: 1, id }), /Never talk about your tools, output formats/);
  }
});

test("the flow chart in a teammate reply is extracted and valid", () => {
  const fragments = extractDiagram(`Look:\n<diagram>${flow}</diagram>\nok`);
  const diagram = fragments.find(item => item.kind === "diagram");
  assert.ok(diagram && diagram.kind === "diagram" && validateSpec(diagram.json).ok);
});

test("a teammate's drawing is stored with the reply and shown: the display text alone has it taken out", async () => {
  const { createTeachingReplyProjector } = await import("../shared/teachingReply.ts");
  const { teammateAnswerWithDiagrams, validClassroom, emptyClassroom, TEAMMATE_LIMITS } = await import("../shared/teammates.ts");
  const { splitMateState } = await import("../shared/mateState.ts");
  const raw = `Here is the cycle:\n<diagram>${flow}</diagram>\nWhich step turns it off?\n<mate-state>{"focus":"GPCR"}</mate-state>`;
  const reply = createTeachingReplyProjector({ student: "Draw it", evaluation: false }).finish(raw);
  assert.doesNotMatch(reply.displayText, /<diagram>/, "What the page used to store: text only");
  const stored = teammateAnswerWithDiagrams(splitMateState(reply.displayText).text, reply.diagrams);
  const card = extractDiagram(stored).find(item => item.kind === "diagram");
  assert.ok(card && card.kind === "diagram" && validateSpec(card.json).ok, "The drawing comes back as a block the chat renders");
  assert.match(stored, /^Here is the cycle:/); assert.match(stored, /Which step turns it off\?$/);
  const message = { id: "m1", role: "assistant" as const, speaker: "teacher" as const, text: stored, at: "2026-10-17T00:00:00.000Z" };
  assert.equal(validClassroom({ ...emptyClassroom(), messages: [message] }), true);
  const long = teammateAnswerWithDiagrams("x".repeat(TEAMMATE_LIMITS.answer + 50), [{ at: TEAMMATE_LIMITS.answer + 10, spec: JSON.parse(flow) }, { at: 3, spec: JSON.parse(flow) }]);
  assert.equal(extractDiagram(long).filter(item => item.kind === "diagram").length, 1, "A diagram past the clamped text is dropped, not cut in half");
});

test("a diagram drawn last, just before the hidden state block, is kept when the reply is stored", async () => {
  const { createTeachingReplyProjector } = await import("../shared/teachingReply.ts");
  const { teammateAnswerWithDiagrams } = await import("../shared/teammates.ts");
  const { splitMateState } = await import("../shared/mateState.ts");
  for (const raw of [`看这张图：\n\n<diagram>${flow}</diagram>\n\n<mate-state>{"focus":"GPCR"}</mate-state>`, `Here:\n<diagram>${flow}</diagram>\n<mate-state>{}</mate-state>`]) {
    const reply = createTeachingReplyProjector({ student: "Draw it", evaluation: false }).finish(raw);
    const stored = teammateAnswerWithDiagrams(splitMateState(reply.displayText).text, reply.diagrams);
    const card = extractDiagram(stored).find(item => item.kind === "diagram");
    assert.ok(card && card.kind === "diagram" && validateSpec(card.json).ok, raw.slice(0, 12));
    assert.match(stored, /<\/diagram>$/, "It ends the stored reply");
  }
});
