// F16 S1: the teacher knows what time it is (docs/STUDENT_ECOSYSTEM_PLAN.md §4.2 item 6, §5 S1).
//
// Covers the pure clock line, the timeZone request field (parse + build), the handler wiring
// (last paragraph of the system prompt, answer turns only) and the client rule (answer turns only).
// Fully offline: the model, the memory loader and the network are local doubles.
import test from "node:test";
import assert from "node:assert/strict";
import { askClaude } from "../src/ai/studyApi.ts";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { DEFAULT_LEARNER_TIME_ZONE, learnerTimeZone, timeContextLine } from "../cloudflare/api/ai/timeContext.ts";
import { buildStudyTurnBody, parseStudyTurnRequest, STUDY_TURN_BODY_FIELDS, validTimeZone, type StudyTurnEntry } from "../shared/studyTurn.ts";

const SHANGHAI_LINE = /^Now: [A-Z][a-z]+ \d{4}-\d{2}-\d{2}, around \d{2}:00 \(Asia\/Shanghai\)\.$/;

// ---------------------------------------------------------------------------
// The clock line

test("a valid time zone is used, an invalid or missing one falls back to Asia/Shanghai", () => {
  const at = new Date("2026-10-23T13:30:00Z");
  assert.equal(DEFAULT_LEARNER_TIME_ZONE, "Asia/Shanghai");
  assert.equal(timeContextLine(at, "Asia/Shanghai"), "Now: Friday 2026-10-23, around 21:00 (Asia/Shanghai).");
  assert.equal(timeContextLine(at, "America/New_York"), "Now: Friday 2026-10-23, around 09:00 (America/New_York).");
  for (const bad of [undefined, null, "", "   ", "Not/AZone", "Mars/Olympus_Mons", 42, {}, "x".repeat(65)]) {
    assert.equal(timeContextLine(at, bad), "Now: Friday 2026-10-23, around 21:00 (Asia/Shanghai).", `fallback for ${JSON.stringify(bad)}`);
  }
  assert.equal(timeContextLine(at), "Now: Friday 2026-10-23, around 21:00 (Asia/Shanghai).");
  assert.match(timeContextLine(at), SHANGHAI_LINE);
});

test("learnerTimeZone returns the trimmed valid zone, otherwise the default", () => {
  assert.equal(learnerTimeZone("America/New_York"), "America/New_York");
  assert.equal(learnerTimeZone("  Europe/London  "), "Europe/London");
  assert.equal(learnerTimeZone("nonsense"), "Asia/Shanghai");
  assert.equal(learnerTimeZone(undefined), "Asia/Shanghai");
  assert.equal(learnerTimeZone(123), "Asia/Shanghai");
});

test("minutes are rounded down to :00, so the text is identical inside one hour and changes with the next", () => {
  const first = timeContextLine(new Date("2026-10-23T13:00:00Z"), "Asia/Shanghai");
  assert.equal(timeContextLine(new Date("2026-10-23T13:59:59Z"), "Asia/Shanghai"), first);
  assert.equal(timeContextLine(new Date("2026-10-23T13:17:42Z"), "Asia/Shanghai"), first);
  assert.notEqual(timeContextLine(new Date("2026-10-23T14:00:00Z"), "Asia/Shanghai"), first);
  assert.equal(timeContextLine(new Date("2026-10-23T14:00:00Z"), "Asia/Shanghai"), "Now: Friday 2026-10-23, around 22:00 (Asia/Shanghai).");
});

test("the date rolls over with the learner's local midnight, not UTC's", () => {
  assert.equal(timeContextLine(new Date("2026-10-23T16:30:00Z"), "Asia/Shanghai"), "Now: Saturday 2026-10-24, around 00:00 (Asia/Shanghai).");
  assert.equal(timeContextLine(new Date("2026-10-23T15:59:59Z"), "Asia/Shanghai"), "Now: Friday 2026-10-23, around 23:00 (Asia/Shanghai).");
  assert.equal(timeContextLine(new Date("2026-10-23T16:30:00Z"), "America/Los_Angeles"), "Now: Friday 2026-10-23, around 09:00 (America/Los_Angeles).");
});

// ---------------------------------------------------------------------------
// Request field: shared/studyTurn.ts

const ENTRY: StudyTurnEntry = { subjects: ["math"], modes: ["solve", "chat"], phases: ["default", "question_extraction"] };
const parse = (extra: Record<string, unknown>) => parseStudyTurnRequest({ subject: "math", mode: "solve", messages: [], ...extra }, ENTRY);

test("timeZone is a registered turn field", () => {
  assert.ok((STUDY_TURN_BODY_FIELDS as readonly string[]).includes("timeZone"));
  assert.equal(STUDY_TURN_BODY_FIELDS.at(-1), "timeZone");
});

test("parseStudyTurnRequest keeps a valid timeZone (trimmed) and omits it when absent", () => {
  const kept = parse({ timeZone: "America/New_York" });
  assert.ok(kept.ok);
  assert.equal(kept.ok && kept.turn.timeZone, "America/New_York");
  const trimmed = parse({ timeZone: "  Asia/Tokyo " });
  assert.equal(trimmed.ok && trimmed.turn.timeZone, "Asia/Tokyo");
  const absent = parse({});
  assert.ok(absent.ok);
  assert.equal(absent.ok && "timeZone" in absent.turn, false);
});

test("an invalid timeZone is ignored and never turns the request into a 400", () => {
  const invalid: unknown[] = ["Not/AZone", "", "   ", "x".repeat(65), "Asia/Shanghai".padEnd(70, " x"), 42, true, null, {}, ["Asia/Shanghai"]];
  for (const timeZone of invalid) {
    const result = parse({ timeZone });
    assert.ok(result.ok, `timeZone ${JSON.stringify(timeZone)} must not fail the request`);
    assert.equal(result.ok && "timeZone" in result.turn, false, `timeZone ${JSON.stringify(timeZone)} must be dropped`);
  }
  assert.equal(validTimeZone("UTC"), "UTC");
  assert.equal(validTimeZone("a".repeat(64)), undefined);
});

const baseBody = { subject: "math", mode: "solve", messages: [], modelKey: "default" };

test("buildStudyTurnBody puts timeZone last (image jobs hash the body) and omits it when not sent", () => {
  const full = buildStudyTurnBody({
    ...baseBody, phase: "question_extraction", thinking: true, memoryTools: false, webSearch: true, diagramForbid: ["(1, 2)"],
    notebookContext: { notebookId: "nb", studyMode: "learn", l1: "x" }, timeZone: "Asia/Shanghai",
  }, { requestKey: "k", stream: true, durable: true });
  assert.equal(Object.keys(full).at(-1), "timeZone");
  assert.equal(full.timeZone, "Asia/Shanghai");

  const plain = buildStudyTurnBody({ ...baseBody, timeZone: "Asia/Shanghai" });
  assert.deepEqual(Object.keys(plain), ["subject", "mode", "messages", "modelKey", "timeZone"]);

  for (const missing of [undefined, ""]) {
    const without = buildStudyTurnBody({ ...baseBody, timeZone: missing });
    assert.deepEqual(Object.keys(without), ["subject", "mode", "messages", "modelKey"]);
  }
  assert.deepEqual(Object.keys(buildStudyTurnBody(baseBody)), ["subject", "mode", "messages", "modelKey"]);
});

// ---------------------------------------------------------------------------
// Handler wiring

const OWNER = "22222222-2222-4222-8222-222222222222";
const USAGE = { prompt_tokens: 40, completion_tokens: 20 };
const MEMORY_TEXT = "## Learning memory\n- prefers diagrams";
// 2026-10-23 13:10 UTC is Friday 21:10 in Shanghai and Friday 09:10 in New York.
const FIXED_NOW = Date.parse("2026-10-23T13:10:00Z");

async function systemPromptFor(body: Record<string, unknown>, options: { memory?: boolean } = {}) {
  const requests: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
  const handler = createAskClaudeHandler({
    env: { DEEPSEEK_API_KEY: "time-context-offline-key", DIAGRAM_ENABLED: "false" },
    getClient: () => ({}),
    requireUser: async () => ({ id: OWNER, app_metadata: {}, user_metadata: { learning_stage: "high" } }),
    unlimitedMode: true,
    now: () => FIXED_NOW,
    getProductMode: async () => "subscriptions",
    assertModeFeature: async () => {},
    loadPromptMemories: async () => options.memory === false ? null : { text: MEMORY_TEXT, contextText: MEMORY_TEXT, tools: null, markUsed() {} },
    tokenPricingForModel: () => ({
      provider: "deepseek", model: "deepseek-flash",
      rates: { inputPerToken: 1 / 24000, cachedInputPerToken: 1 / 24000, outputPerToken: 1 / 24000, reasoningPerToken: 1 / 24000, imagePerToken: 1 / 24000 },
      imageTokenReservePerImage: 4096, maxCompletionTokens: 384000,
    }),
    fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "time-context-provider", choices: [{ message: { content: "Look at the first step." }, finish_reason: "stop" }], usage: USAGE });
    }) as typeof fetch,
  } as any);
  const response = await handler({
    httpMethod: "POST", headers: {},
    body: JSON.stringify({ subject: "math", mode: "solve", modelKey: "default", messages: [{ role: "user", content: "Compare x+1 at x=1." }], ...body }),
  });
  assert.equal(response.statusCode, 200, String(response.body));
  assert.equal(requests.length, 1, "exactly one provider call");
  return String(requests[0].messages.find(message => message.role === "system")?.content);
}

test("an answer turn ends its system prompt with the clock line, after the memory text", async () => {
  const system = await systemPromptFor({ timeZone: "America/New_York" });
  const line = "Now: Friday 2026-10-23, around 09:00 (America/New_York).";
  assert.ok(system.endsWith(`\n\n${line}`), `the clock must be the last paragraph, got ...${system.slice(-120)}`);
  assert.ok(system.includes(MEMORY_TEXT), "the memory text is still injected");
  assert.ok(system.indexOf(MEMORY_TEXT) < system.lastIndexOf(line), "the clock comes after the memory text");
  assert.equal(system.split("Now: ").length - 1, 1, "exactly one clock line");
});

test("without a usable timeZone the clock uses Asia/Shanghai, and a bad value still answers", async () => {
  const missing = await systemPromptFor({});
  assert.ok(missing.endsWith("\n\nNow: Friday 2026-10-23, around 21:00 (Asia/Shanghai)."));
  for (const timeZone of ["Not/AZone", 42, "x".repeat(200)]) {
    const system = await systemPromptFor({ timeZone });
    assert.ok(system.endsWith("\n\nNow: Friday 2026-10-23, around 21:00 (Asia/Shanghai)."), `fallback for ${JSON.stringify(timeZone).slice(0, 20)}`);
  }
});

test("the clock is also the last paragraph when there is no memory text", async () => {
  const system = await systemPromptFor({ timeZone: "Asia/Shanghai" }, { memory: false });
  assert.ok(system.endsWith("\n\nNow: Friday 2026-10-23, around 21:00 (Asia/Shanghai)."));
  assert.equal(system.includes(MEMORY_TEXT), false);
});

test("the teacher and classmates both see the clock", async () => {
  for (const id of ["teacher", "mate-0000a001"]) {
    const system = await systemPromptFor({ mode: "chat", teammate: { version: 1, id }, timeZone: "America/New_York" });
    assert.ok(system.endsWith("\n\nNow: Friday 2026-10-23, around 09:00 (America/New_York)."), `teammate ${id}`);
  }
});

test("question extraction (a non-default phase) has no clock line", async () => {
  const system = await systemPromptFor({ phase: "question_extraction", timeZone: "America/New_York" });
  assert.equal(system.includes("Now: "), false);
  assert.doesNotMatch(system, /around \d{2}:00/);
});

// ---------------------------------------------------------------------------
// Client

async function clientBody(options: Record<string, unknown> = {}, mode = "solve") {
  const bodies: Array<Record<string, unknown>> = [];
  const fetchImpl = async (_path: RequestInfo | URL, init?: RequestInit) => {
    if (init?.body) bodies.push(JSON.parse(String(init.body)));
    return Response.json({ content: [{ type: "text", text: "Inspect the point." }], usage: USAGE });
  };
  await askClaude([{ role: "user", content: "Compare x+1 at x=1." }] as any, "math", mode as any, "time-context-token", "default", { fetchImpl: fetchImpl as any, ...options });
  assert.equal(bodies.length, 1, "exactly one request");
  return bodies[0];
}

test("the client sends the device time zone on answer turns only", async () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.ok(zone && validTimeZone(zone), "the test runtime has a usable time zone");
  const answer = await clientBody();
  assert.equal(answer.timeZone, zone);
  assert.equal(Object.keys(answer).at(-1), "timeZone", "timeZone stays the last key");

  const extraction = await clientBody({ phase: "question_extraction" });
  assert.equal("timeZone" in extraction, false, "extraction turns never carry a clock");
});

test("the client omits timeZone when the runtime cannot report one", async () => {
  const original = Intl.DateTimeFormat;
  const broken = function () { throw new Error("no Intl time zone"); } as unknown as typeof Intl.DateTimeFormat;
  (Intl as { DateTimeFormat: typeof Intl.DateTimeFormat }).DateTimeFormat = broken;
  try {
    const body = await clientBody();
    assert.equal("timeZone" in body, false);
  } finally {
    (Intl as { DateTimeFormat: typeof Intl.DateTimeFormat }).DateTimeFormat = original;
  }
});
