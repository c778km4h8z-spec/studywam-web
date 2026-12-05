import type { TeammateIdentity } from "../shared/teammates.ts";
import type { TeacherBotProfile } from "../shared/botProfiles.ts";
// 学习回合回归矩阵（docs/HARNESS_PLAN.md §3.3、第 1 批）。
//
// 同一个学习回合有四种投递方式：纯文字 JSON、纯文字 SSE、带图排队、带图流式。
// 这里用字段清单驱动：TURN_FIELDS 里每个字段、每个取值都要走完四种投递方式，
// 发给模型的请求和学生最终看到的文字必须与纯文字 JSON 完全一致，并且换个取值
// 确实会改变结果（证明字段真的送到了）。新加的请求字段如果没登记进清单，
// 守卫测试会失败；登记了却漏接某条路径，矩阵测试会失败。
//
// 全部离线：模型、数据库、队列都是本地替身，不读真实凭证、不发真实请求。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { askClaude } from "../src/ai/studyApi.ts";
import { createAskClaudeHandler as createNativeAnswer } from "../cloudflare/api/ai/study-answer.js";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { extractDiagram } from "../shared/diagramSpec.ts";
import { LOCALE_HEADER, type Locale } from "../shared/i18n.ts";
import { encodeSseEvent, SseParser, type SseEvent } from "../shared/sse.ts";
import { createStudyAnswerText, visibleStudyAnswer } from "../shared/studyAnswerText.ts";
import { STUDY_TURN_BODY_FIELDS } from "../shared/studyTurn.ts";
import type { NotebookStudyContextRequest } from "../shared/notebookStudyContext.ts";
import { createNotebookStudyContextLoader } from "../cloudflare/api/notebookStudy/context.ts";
import { studyJobDatabase } from "./support-study-job-db.ts";

const DELIVERIES = ["json", "sse", "image-queue", "image-stream"] as const;
type Delivery = typeof DELIVERIES[number];

const owner = "22222222-2222-4222-8222-222222222222";
const jobId = "11111111-1111-4111-8111-111111111111";
const workerSecret = "turn-matrix-offline-secret";
const usage = { prompt_tokens: 40, completion_tokens: 20 };
const image = { type: "image", source: { type: "base64", media_type: "image/png", data: btoa("turn-matrix-offline-image") } };

const diagramSpec = {
  schemaVersion: 1, type: "plot", title: "Compare", alt: "Compare the marked point with the line.",
  x: [0, 3], y: [0, 4],
  fns: [{ expr: "x+1", label: "Given line", role: "given" }],
  points: [{ x: 1, y: 2, label: "Vertex (1, 2)", role: "given" }],
};
const nodeMarker = '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"stuck","stuckPoint":"Compare the heights"}</node-evaluation>';
// 模型回复里同时带节点评价和示意图，用来检查内部数据不会出现在学生看到的文字里。
const providerReply = `${nodeMarker}Inspect this point.\n<diagram>\n${JSON.stringify(diagramSpec, null, 2)}\n</diagram>\nWhat changed?`;

// ---------------------------------------------------------------------------
// 字段清单

type Turn = {
  subject: string;
  mode: string;
  studentText: string;
  phase?: string;
  thinking?: boolean;
  socraticTutor?: boolean;
  memoryTools?: boolean;
  diagramForbid?: string[];
  notebookContext?: NotebookStudyContextRequest;
  teammate?: TeammateIdentity;
  teacherProfile?: TeacherBotProfile;
  timeZone?: string;
};
type TurnContext = { locale: Locale; learningStage: string; diagramsEnabled: "true" | "false" };
type FieldCase = {
  /** 请求体字段（body）还是服务端上下文（context：请求头、账号资料、环境变量）。 */
  source: "body" | "context";
  variants: readonly [unknown, unknown];
  apply: (turn: Turn, context: TurnContext, value: unknown) => [Turn, TurnContext];
  /** provider：改变发给模型的请求；display：不进模型请求，只改变学生看到的回答。 */
  effect: "provider" | "display";
};

const BASE_TURN: Turn = { subject: "math", mode: "solve", studentText: "Compare x+1 at x=1.", thinking: true };
const BASE_CONTEXT: TurnContext = { locale: "zh", learningStage: "high", diagramsEnabled: "false" };

const bodyField = (key: keyof Turn, variants: readonly [unknown, unknown], effect: FieldCase["effect"] = "provider"): FieldCase => ({
  source: "body", variants, effect,
  apply: (turn, context, value) => {
    const next = { ...turn } as Record<string, unknown>;
    if (value === undefined) delete next[key];
    else next[key] = value;
    return [next as Turn, context];
  },
});
const contextField = (key: keyof TurnContext, variants: readonly [unknown, unknown]): FieldCase => ({
  source: "context", variants, effect: "provider",
  apply: (turn, context, value) => [turn, { ...context, [key]: value } as TurnContext],
});

export const TURN_FIELDS: Record<string, FieldCase> = {
  teammate: { source: "body", variants: [{ version: 1, id: "mate-0000a001" }, { version: 1, id: "teacher" }], effect: "provider",
    apply: (turn, context, value) => [{ ...turn, mode: "chat", teammate: value as TeammateIdentity }, context] },
  subject: bodyField("subject", ["math", "physics"]),
  mode: bodyField("mode", ["solve", "explain"]),
  messages: bodyField("studentText", ["Compare x+1 at x=1.", "Compare x+2 at x=0."]),
  phase: bodyField("phase", [undefined, "question_extraction"]),
  thinking: bodyField("thinking", [true, false]),
  socraticTutor: bodyField("socraticTutor", [undefined, true]),
  memoryTools: bodyField("memoryTools", [undefined, false]),
  teacherProfile: bodyField("teacherProfile", [undefined, { id: "teacher", role: "teacher", name: "Ms Lin", personality: "Patient", speakingStyle: "Short sentences", teachingStyle: "Socratic" }]),
  // The clock line is the last prompt paragraph; undefined falls back to the server default zone (Asia/Shanghai).
  timeZone: bodyField("timeZone", [undefined, "America/New_York"]),
  diagramForbid: bodyField("diagramForbid", [undefined, ["(1, 2)"]], "display"),
  notebookContext: bodyField("notebookContext", [undefined, { notebookId: "nb-matrix", studyMode: "learn", l1: "Due review count: 2", l2: "Card front and back" }]),
  locale: contextField("locale", ["zh", "en"]),
  learningStage: contextField("learningStage", ["high", "primary"]),
  diagramsEnabled: contextField("diagramsEnabled", ["false", "true"]),
};

/** 服务端会读、但不进字段矩阵的请求体字段，每个都写明原因和由哪里覆盖。 */
export const NOT_IN_MATRIX: Record<string, string> = {
  webSearch: "opt-in tool eligibility; all four deliveries and off equivalence covered by web-search-integration.test.ts",
  modelKey: "only \"default\" is accepted; the rejection parity test below pins other values",
  stream: "selects the delivery (SSE / image stream); it is not a turn parameter",
  requestKey: "text-only E11 receipt key; duplicate submission is covered by text-receipt-integration.test.ts",
  durable: "selects durable Queue execution; text/chat/image replay and cancellation are covered by study-background-jobs.test.ts",
  toolConsent: "signed offer token for the solo teacher on the text stream only (D-3); it adds a tool result to the prompt rather than changing the turn, and queue/image deliveries ignore it; covered by teacher-insight-tools.test.ts and teacher-offer.test.ts",
  explainRequested: "\"I'll explain it\" for the solo teacher on the text stream only (F18 U5); it makes the teacher run one explanation check before answering rather than changing the turn, and queue/image deliveries and accounts without the ability ignore it; covered by teacher-explain-skill.test.ts",
  dueReviewCount: "number of review items due on the device (F19 R1); data for the solo teacher's solve and chat turns, appended to the prompt as a short section and never changing the turn itself; covered by review-chat-protocol.test.ts",
  reviewItem: "the review item in progress (F19 R1); same turns and same treatment as dueReviewCount; covered by review-chat-protocol.test.ts",
  jobId: "image job identity derived from generationKey; covered by the client test below and study-reply-jobs.test.js",
  recoveryProtocol: "image job resume handshake; covered by practice-forbid-transport.test.ts",
};

// ---------------------------------------------------------------------------
// 离线替身

type ProviderBody = { max_tokens?: number; model?: string; messages: Array<{ role: string; content: unknown }>; thinking?: { type?: string }; reasoning_effort?: string; tools?: Array<{ function?: { name?: string } }> };

function providerWire(text: string): string {
  const frames: string[] = [];
  for (let start = 0; start < text.length; start += 7) {
    frames.push(`data: ${JSON.stringify({ id: "turn-matrix-provider", choices: [{ delta: { content: text.slice(start, start + 7) }, finish_reason: null }] })}\n\n`);
  }
  frames.push(`data: ${JSON.stringify({ id: "turn-matrix-provider", choices: [{ delta: {}, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`);
  return frames.join("");
}

function providerDouble(requests: ProviderBody[]): typeof fetch {
  return (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as ProviderBody & { stream?: boolean };
    requests.push(body);
    return body.stream
      ? new Response(providerWire(providerReply), { headers: { "Content-Type": "text/event-stream" } })
      : Response.json({ id: "turn-matrix-provider", choices: [{ message: { content: providerReply }, finish_reason: "stop" }], usage });
  }) as typeof fetch;
}

// memoryTools=false 时处理器只追加 contextText；其余情况追加 text。两段文字不同，
// 所以这个字段有没有送到，会直接反映在系统提示词里。
const promptMemories = {
  text: "## Learning memory\n- prefers diagrams\n(memory tools available)",
  contextText: "## Learning memory\n- prefers diagrams",
  tools: null,
  markUsed() {},
};

// The prompt ends with a clock line rounded to the hour. Pin the clock (still advancing, so time budgets work)
// at 13:10 UTC, so the four deliveries cannot straddle an hour boundary and differ by accident.
const CLOCK_START = Date.parse("2026-10-23T13:10:00Z");
const CLOCK_REAL_START = Date.now();
const pinnedNow = () => CLOCK_START + (Date.now() - CLOCK_REAL_START);

function answerOptions(context: TurnContext, requests: ProviderBody[]) {
  return {
    now: pinnedNow,
    env: { DEEPSEEK_API_KEY: "turn-matrix-offline-key", DIAGRAM_ENABLED: context.diagramsEnabled, NOTEBOOK_STUDY_ENABLED: "true" },
    loadNotebookStudyContext: createNotebookStudyContextLoader({ env: { NOTEBOOK_STUDY_ENABLED: "true" },
      access: async () => ({ writable: true }), owned: async () => {},
      settings: async (_client, _userId, notebookId) => ({ notebookId, brief: `Server brief for ${notebookId}`, updatedAt: "2026-10-13" }), log() {} }),
    getProductMode: async () => "subscriptions",
    assertModeFeature: async () => {},
    loadPromptMemories: async () => promptMemories,
    tokenPricingForModel: () => ({
      provider: "deepseek", model: "deepseek-flash",
      rates: { inputPerToken: 1 / 24000, cachedInputPerToken: 1 / 24000, outputPerToken: 1 / 24000, reasoningPerToken: 1 / 24000, imagePerToken: 1 / 24000 },
      imageTokenReservePerImage: 4096, maxCompletionTokens: 384000,
    }),
    fetchImpl: providerDouble(requests),
  };
}

const offlineUser = (context: TurnContext) => ({ id: owner, app_metadata: {}, user_metadata: { learning_stage: context.learningStage } });

function requestFields(turn: Turn, withImage: boolean): Record<string, unknown> {
  const { studentText, ...fields } = turn;
  return {
    ...fields,
    modelKey: "default",
    messages: [{ role: "user", content: withImage ? [image, { type: "text", text: studentText }] : studentText }],
  };
}

async function readSse(body: unknown): Promise<SseEvent[]> {
  assert.ok(body instanceof ReadableStream, "expected a streamed body");
  const parser = new SseParser();
  const wire = await new Response(body).text();
  return [...parser.push(wire), ...parser.end()];
}

const deltaText = (events: SseEvent[]) => events.filter(event => event.event === "delta").map(event => JSON.parse(event.data).text as string);
const contentText = (body: string) => JSON.parse(body).content[0].text as string;

type TurnResult = { status: number; requests: ProviderBody[]; finalText: string; deltas: string[] | null; reason?: string };

async function runTurn(delivery: Delivery, turn: Turn, context: TurnContext): Promise<TurnResult> {
  const requests: ProviderBody[] = [];
  const headers = { [LOCALE_HEADER.toLowerCase()]: context.locale };
  if (delivery === "json" || delivery === "sse") {
    const handler = createNativeAnswer({
      ...answerOptions(context, requests),
      getClient: () => ({}),
      requireUser: async () => offlineUser(context),
      unlimitedMode: true,
    } as any);
    const body = { ...requestFields(turn, false), ...(delivery === "sse" ? { stream: true } : {}) };
    const response = await handler({ httpMethod: "POST", headers, body: JSON.stringify(body) });
    if (response.statusCode !== 200) return { status: response.statusCode, requests, finalText: "", deltas: null, reason: JSON.parse(String(response.body)).reason };
    if (typeof response.body === "string") return { status: 200, requests, finalText: contentText(response.body), deltas: null };
    const events = await readSse(response.body);
    assert.equal(events.at(-1)?.event, "done", JSON.stringify(events.at(-1)));
    const deltas = deltaText(events);
    return { status: 200, requests, finalText: deltas.join(""), deltas };
  }

  const db = studyJobDatabase();
  const nativeOptions = answerOptions(context, requests);
  const handlers = createStudyJobHandlers({
    getClient: () => db.client,
    requireUser: async () => offlineUser(context),
    env: { URL: "https://turn-matrix.invalid", STUDY_WORKER_SECRET: workerSecret, STUDY_TIMING_RUNTIME: "cloudflare", STUDY_IMAGE_STREAM_ENABLED: "1", NOTEBOOK_STUDY_ENABLED: "true" },
    loadNotebookStudyContext: nativeOptions.loadNotebookStudyContext,
    getProductMode: async () => "subscriptions",
    assertModeFeature: async () => {},
    assertActive: async () => {},
    fetchImpl: async () => new Response(null, { status: 202 }),
    makeAnswer: (options: Record<string, unknown>) => {
      assert.equal(options.loadNotebookStudyContext, nativeOptions.loadNotebookStudyContext, "worker preserves the checked notebook loader");
      return createNativeAnswer({ ...options, ...nativeOptions, loadNotebookStudyContext: options.loadNotebookStudyContext } as any);
    },
  } as any);
  const stream = delivery === "image-stream";
  const submitted = await handlers.submit({ httpMethod: "POST", headers, body: JSON.stringify({ ...requestFields(turn, true), jobId, recoveryProtocol: 1, stream }) });
  if (submitted.statusCode !== 202) return { status: submitted.statusCode, requests, finalText: "", deltas: null, reason: JSON.parse(submitted.body).reason };
  if (stream) {
    const response = await handlers.stream({ httpMethod: "GET", headers: {}, queryStringParameters: { jobId } });
    assert.equal(response.statusCode, 200, String(response.body));
    const events = await readSse(response.body);
    const done = events.at(-1);
    assert.equal(done?.event, "done", JSON.stringify(done));
    return { status: 200, requests, finalText: contentText(JSON.stringify(JSON.parse(done!.data).result)), deltas: deltaText(events) };
  }
  const worker = await handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": workerSecret }, body: JSON.stringify({ jobId }) });
  assert.equal(worker.statusCode, 202, String(worker.body));
  const row = db.rows.get(jobId);
  assert.equal(row.status, "succeeded", JSON.stringify(row.error_reason));
  return { status: 200, requests, finalText: contentText(row.response.body), deltas: null };
}

// 只取与投递方式无关的部分：图片块本身、stream 参数和 max_tokens 预算本来就因投递方式不同。
function providerView(body: ProviderBody) {
  const system = body.messages.find(message => message.role === "system")?.content;
  const lastUser = [...body.messages].reverse().find(message => message.role === "user");
  const content = lastUser?.content;
  const userText = typeof content === "string"
    ? content
    : (content as Array<{ type: string; text?: string }>).filter(block => block.type === "text").map(block => block.text).join("\n");
  return {
    system,
    userText,
    thinking: body.thinking?.type ?? null,
    reasoningEffort: body.reasoning_effort ?? null,
    tools: (body.tools ?? []).map(tool => tool.function?.name ?? null),
  };
}

function shownLabel(text: string): string | null {
  const fragment = extractDiagram(text).find(item => item.kind === "diagram");
  if (fragment?.kind !== "diagram") return null;
  return JSON.parse(fragment.json).points?.[0]?.label ?? null;
}

function observe(result: TurnResult) {
  assert.equal(result.status, 200, `turn failed: ${result.reason}`);
  assert.equal(result.requests.length, 1, "exactly one provider call per turn");
  if (String(result.requests[0].messages[0]?.content).includes("AI CLASSROOM SIMULATION")) {
    assert.ok(Number(result.requests[0].max_tokens) <= 2048, "teammate output budget survives all transports");
    assert.deepEqual(result.requests[0].tools || [], [], "the offline memory double has no tools, so teammates have no tool loops");
  }
  return { provider: providerView(result.requests[0]), shownLabel: shownLabel(result.finalText) };
}

// ---------------------------------------------------------------------------
// 守卫：服务端解析的每个请求字段都必须登记

/** 图片任务提交可以直接读取的传输字段；学习回合字段一律经 parseStudyTurnRequest。 */
const IMAGE_TRANSPORT_FIELDS = ["jobId", "recoveryProtocol"] as const;

function serverParsedBodyFields(): Set<string> {
  return new Set<string>([...STUDY_TURN_BODY_FIELDS, ...IMAGE_TRANSPORT_FIELDS]);
}

test("the image job submit reads turn fields only through parseStudyTurnRequest", () => {
  const jobs = readFileSync(new URL("../cloudflare/compat/_lib/study-jobs.ts", import.meta.url), "utf8");
  const direct = new Set([...jobs.matchAll(/\bbody\.(\w+)/g)].map(match => match[1]));
  assert.deepEqual([...direct].sort(), [...IMAGE_TRANSPORT_FIELDS].sort(), "read new turn fields through shared/studyTurn.ts");
  assert.match(jobs, /parseStudyTurnRequest\(body, STUDY_TURN_IMAGE_ENTRY\)/);
});

test("the answer handler reads turn fields only through parseStudyTurnRequest", () => {
  const answer = readFileSync(new URL("../cloudflare/api/ai/study-answer.js", import.meta.url), "utf8");
  assert.deepEqual([...answer.matchAll(/\bbody\.(\w+)/g)].map(match => match[0]), [], "read new fields through shared/studyTurn.ts");
  assert.doesNotMatch(answer, /\}\s*=\s*body\b/, "do not destructure the raw request body next to the parser");
  assert.match(answer, /parseStudyTurnRequest\(body, STUDY_TURN_ANSWER_ENTRY\)/);
});

test("every request field the server parses is registered in the turn matrix or explicitly excluded", () => {
  const parsed = serverParsedBodyFields();
  const registered = new Set([
    ...Object.entries(TURN_FIELDS).filter(([, field]) => field.source === "body").map(([name]) => name),
    ...Object.keys(NOT_IN_MATRIX),
  ]);
  const missing = [...parsed].filter(name => !registered.has(name));
  assert.deepEqual(missing, [], "register new request fields in TURN_FIELDS (or NOT_IN_MATRIX with a reason) so every delivery is checked");
  const stale = [...registered].filter(name => !parsed.has(name));
  assert.deepEqual(stale, [], "a registered field is no longer parsed by the server; remove it from the matrix");
});

// ---------------------------------------------------------------------------
// 参数穿透：每个字段、每个取值，四种投递方式结果一致

for (const [name, field] of Object.entries(TURN_FIELDS)) {
  test(`turn field ${name} reaches the model the same way through every delivery`, async () => {
    const byVariant = [];
    for (const value of field.variants) {
      const [turn, context] = field.apply(BASE_TURN, BASE_CONTEXT, value);
      const views = new Map<Delivery, ReturnType<typeof observe>>();
      for (const delivery of DELIVERIES) views.set(delivery, observe(await runTurn(delivery, turn, context)));
      for (const delivery of DELIVERIES) {
        assert.deepEqual(views.get(delivery), views.get("json"), `${name}=${JSON.stringify(value)} differs between ${delivery} and json`);
      }
      byVariant.push(views.get("json")!);
    }
    const [first, second] = byVariant;
    if (field.effect === "provider") {
      assert.notDeepEqual(first.provider, second.provider, `${name} must change the provider request, otherwise this check proves nothing`);
    } else {
      assert.deepEqual(first.provider, second.provider, `${name} must stay out of the provider request`);
      assert.notEqual(first.shownLabel, second.shownLabel, `${name} must change what the student sees`);
    }
  });
}

// ---------------------------------------------------------------------------
// 内部数据不进正文：四种投递方式经同一展示投影后，学生看到的文字一致且没有内部标记

test("each notebook context member reaches JSON, SSE, image queue and image stream", async () => {
  const base: NotebookStudyContextRequest = { notebookId: "nb-matrix", studyMode: "learn", l1: "Baseline state" };
  const variants: NotebookStudyContextRequest[] = [base,
    { ...base, notebookId: "nb-matrix-other" }, { ...base, studyMode: "review" },
    { ...base, l1: "Different state" }, { ...base, l2: "Selected card text" }];
  const baseline = observe(await runTurn("json", { ...BASE_TURN, notebookContext: base }, BASE_CONTEXT));
  for (const notebookContext of variants) {
    const turn = { ...BASE_TURN, notebookContext };
    const expected = observe(await runTurn("json", turn, BASE_CONTEXT));
    if (notebookContext !== base) assert.notDeepEqual(expected.provider, baseline.provider);
    for (const delivery of DELIVERIES) assert.deepEqual(observe(await runTurn(delivery, turn, BASE_CONTEXT)), expected, delivery);
  }
});

test("internal metadata never reaches the visible answer in any delivery", async () => {
  const visible = new Map<Delivery, string>();
  for (const delivery of DELIVERIES) {
    const result = await runTurn(delivery, BASE_TURN, BASE_CONTEXT);
    assert.equal(result.status, 200);
    const finalVisible = visibleStudyAnswer(result.finalText);
    assert.doesNotMatch(finalVisible, /node-evaluation/i, `${delivery} final answer`);
    if (result.deltas) {
      const filter = createStudyAnswerText();
      let streamed = "";
      for (const delta of result.deltas) {
        streamed += filter.push(delta);
        assert.doesNotMatch(streamed, /<node|node-evaluation/i, `${delivery} streamed prefix`);
      }
      streamed += filter.finish();
      assert.equal(streamed, finalVisible, `${delivery} streamed text matches its final answer`);
    }
    visible.set(delivery, finalVisible);
  }
  for (const delivery of DELIVERIES) assert.equal(visible.get(delivery), visible.get("json"), `${delivery} shows a different answer`);
});

// ---------------------------------------------------------------------------
// 非法参数：两条路径拒绝的结果一致（附录 B-1 的差异按 D4 保留并在此固定）

const invalidCases: Array<{ name: string; patch: Partial<Turn> & Record<string, unknown>; text: [number, string]; image: [number, string] }> = [
  { name: "oversized teammate context", patch: { mode: "chat", teammate: { version: 1, id: "mate-0000a001" }, studentText: "x".repeat(500_001) }, text: [400, "teammate_context_too_large"], image: [400, "teammate_context_too_large"] },
  { name: "oversized notebook L1", patch: { notebookContext: { notebookId: "nb-matrix", studyMode: "learn", l1: "x".repeat(4_001) } }, text: [400, "notebook_context_too_large"], image: [400, "notebook_context_too_large"] },
  { name: "oversized notebook L2", patch: { notebookContext: { notebookId: "nb-matrix", studyMode: "learn", l1: "State", l2: "x".repeat(12_001) } }, text: [400, "notebook_context_too_large"], image: [400, "notebook_context_too_large"] },
  { name: "notebook context in extraction", patch: { phase: "question_extraction", notebookContext: { notebookId: "nb-matrix", studyMode: "learn", l1: "State" } }, text: [400, "invalid_notebook_context_phase"], image: [400, "invalid_notebook_context_phase"] },
  { name: "thinking must be boolean", patch: { thinking: "yes" as unknown as boolean }, text: [400, "invalid_thinking"], image: [400, "invalid_thinking"] },
  { name: "memoryTools must be boolean", patch: { memoryTools: "no" as unknown as boolean }, text: [400, "invalid_memory_tools"], image: [400, "invalid_memory_tools"] },
  { name: "unknown subject", patch: { subject: "astrology" }, text: [400, "invalid_subject"], image: [400, "invalid_subject"] },
  { name: "unknown mode", patch: { mode: "dream" }, text: [400, "invalid_mode"], image: [400, "invalid_mode"] },
  { name: "extraction phase outside solve", patch: { mode: "explain", phase: "question_extraction" }, text: [400, "invalid_phase"], image: [400, "invalid_phase"] },
  // B-1：文字入口提示改走批量找错题（409），图片入口按模式不合法拒绝（400）。前端不会这样发。
  { name: "batch_check on the turn endpoints", patch: { mode: "batch_check" }, text: [409, "batch_check_async_required"], image: [400, "invalid_mode"] },
];

for (const item of invalidCases) {
  test(`invalid turn is rejected consistently: ${item.name}`, async () => {
    const turn = { ...BASE_TURN, ...item.patch } as Turn;
    for (const delivery of DELIVERIES) {
      const result = await runTurn(delivery, turn, BASE_CONTEXT);
      const [status, reason] = delivery.startsWith("image") ? item.image : item.text;
      assert.equal(result.status, status, `${delivery}: ${result.reason}`);
      assert.equal(result.reason, reason, delivery);
      assert.equal(result.requests.length, 0, `${delivery} must not call the provider`);
    }
  });
}

// ---------------------------------------------------------------------------
// 前端：四种投递方式发出的请求体带着同一组字段

const CLIENT_OPTIONS = { thinking: false, memoryTools: false, diagramForbid: ["(1, 2)"], generationKey: "session-1:message-1",
  notebookContext: { notebookId: "nb-matrix", studyMode: "practice", l1: "Weak chapter: algebra", l2: "Solve x+2=4" } } as const;
const CLIENT_TURN_FIELDS = ["subject", "mode", "messages", "modelKey", "thinking", "socraticTutor", "memoryTools", "diagramForbid", "notebookContext", "timeZone"] as const;

async function clientRequests(delivery: Delivery, generationKey: string = CLIENT_OPTIONS.generationKey) {
  const calls: Array<{ path: string; method: string; headers: Headers; body: Record<string, any> | null }> = [];
  let submittedJobId = "";
  const answer = { content: [{ type: "text", text: "Inspect the point." }], usage };
  const fetchImpl = async (path: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ path: String(path), method: init?.method || "GET", headers: new Headers(init?.headers), body });
    if (String(path).endsWith("study-reply-submit")) {
      submittedJobId = body.jobId;
      return Response.json({ jobId: submittedJobId, status: "queued", ...(delivery === "image-stream" ? { transport: "stream" } : {}) });
    }
    if (String(path).includes("study-reply-stream")) {
      return new Response(encodeSseEvent("start", { requestId: submittedJobId })
        + encodeSseEvent("delta", { text: "Inspect the point." })
        + encodeSseEvent("done", { finishReason: "stop", result: answer }), { headers: { "Content-Type": "text/event-stream" } });
    }
    if (String(path).includes("study-reply-status")) {
      return Response.json({ jobId: submittedJobId, status: "succeeded", response: { statusCode: 200, body: JSON.stringify(answer) } });
    }
    if (delivery === "sse") {
      return new Response(encodeSseEvent("start", { requestId: "client-matrix" })
        + encodeSseEvent("delta", { text: "Inspect the point." })
        + encodeSseEvent("done", { finishReason: "stop" }), { headers: { "Content-Type": "text/event-stream" } });
    }
    return Response.json(answer);
  };
  const withImage = delivery.startsWith("image");
  const messages = [{ role: "user", content: withImage ? [image, { type: "text", text: BASE_TURN.studentText }] : BASE_TURN.studentText }];
  const streaming = delivery === "sse" || delivery === "image-stream";
  const result = await askClaude(messages, "math", "solve", "client-matrix-token", "default", {
    fetchImpl: fetchImpl as any,
    ...CLIENT_OPTIONS,
    diagramForbid: [...CLIENT_OPTIONS.diagramForbid],
    generationKey,
    ...(streaming ? { onReply: () => {} } : {}),
  });
  assert.equal(result.text, "Inspect the point.", delivery);
  return { calls, messages };
}

for (const delivery of DELIVERIES) {
  test(`client ${delivery} sends every turn field and the locale header`, async () => {
    const { calls, messages } = await clientRequests(delivery);
    const posts = calls.filter(call => call.method === "POST");
    assert.equal(posts.length, 1, "exactly one submission");
    const body = posts[0].body!;
    const expected: Record<string, unknown> = {
      subject: "math", mode: "solve", messages, modelKey: "default",
      thinking: CLIENT_OPTIONS.thinking, memoryTools: CLIENT_OPTIONS.memoryTools, diagramForbid: CLIENT_OPTIONS.diagramForbid,
      notebookContext: CLIENT_OPTIONS.notebookContext,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    for (const field of CLIENT_TURN_FIELDS) assert.deepEqual(body[field], expected[field], `${delivery} body.${field}`);
    if (delivery === "json" || delivery === "sse") {
      assert.equal(body.requestKey, CLIENT_OPTIONS.generationKey, "text turns carry the receipt key");
      assert.equal(body.stream === true, delivery === "sse");
    } else {
      assert.match(body.jobId, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i, "image turns carry a job id derived from the generation key");
      assert.equal(body.stream === true, delivery === "image-stream");
    }
    // 不在字段清单里的键必须是已知的传输字段，防止前端悄悄多出一个服务端没登记的参数。
    const transportKeys = new Set(["requestKey", "stream", "jobId", "recoveryProtocol"]);
    for (const key of Object.keys(body)) {
      assert.ok((CLIENT_TURN_FIELDS as readonly string[]).includes(key) || transportKeys.has(key) || key in TURN_FIELDS,
        `client sends unregistered field ${key}`);
    }
    for (const call of calls) assert.ok(call.headers.get(LOCALE_HEADER), `${call.method} ${call.path} carries the locale header`);
  });
}

test("client image job ids are stable per generation key and differ between turns", async () => {
  const submittedJobId = async (generationKey: string) =>
    (await clientRequests("image-queue", generationKey)).calls.find(call => call.method === "POST")!.body!.jobId;
  const first = await submittedJobId("session-1:message-1");
  assert.equal(await submittedJobId("session-1:message-1"), first, "a retried turn reuses its job and is never generated or charged twice");
  assert.notEqual(await submittedJobId("session-1:message-2"), first, "the next turn gets its own job");
});
