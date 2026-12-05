import test from "node:test";
import assert from "node:assert/strict";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { parseStudyTurnRequest } from "../shared/studyTurn.ts";
import { teacherPersonaPrompt, teammatePrompt } from "../cloudflare/api/teammates/prompt.ts";
import { liveStates } from "../src/teammates/liveRound.ts";
import type { TeacherBotProfile } from "../shared/botProfiles.ts";

const owner = "22222222-2222-4222-8222-222222222222";
const teacher: TeacherBotProfile = { id: "teacher", role: "teacher", name: "Ms Lin", personality: "Patient", speakingStyle: "Short sentences", teachingStyle: "Socratic" };
const tool = (name: string) => ({ type: "function", function: { name, parameters: {} } });

function turn(body: Record<string, unknown>) {
  const requests: any[] = [];
  const handler = createAskClaudeHandler({ env: { DEEPSEEK_API_KEY: "offline" }, getClient: () => ({}),
    requireUser: async () => ({ id: owner, user_metadata: {} }), unlimitedMode: true,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    loadPromptMemories: async () => ({ text: "MEMORY WITH TOOL RULES", contextText: "MEMORY ONLY", markUsed() {},
      tools: { definitions: [tool("memory_search"), tool("memory_add")], execute: async () => ({ forModel: {} }) },
      searchTools: { definitions: [tool("memory_search")], execute: async () => ({ forModel: {} }) } }),
    loadSearchTools: async () => null,
    fetchImpl: async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body)); requests.push(request);
      const usage = { prompt_tokens: 20, completion_tokens: 10 };
      return request.stream
        ? new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "One step." }, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } })
        : Response.json({ choices: [{ message: { content: "One step." }, finish_reason: "stop" }], usage });
    } } as any);
  return handler({ httpMethod: "POST", body: JSON.stringify({ subject: "math", messages: [{ role: "user", content: "Check x+2=5" }], ...body }) })
    .then((response: any) => { assert.equal(response.statusCode, 200, String(response.body)); return requests[0]; });
}
const toolNames = (request: any) => (request.tools || []).map((item: any) => item.function.name);

test("the teacher on the teammates page has the same memory and tools as the solve and chat pages; a classmate may only search", async () => {
  const mate = { version: 1, id: "mate-0000a002" }, teach = { version: 1, id: "teacher" };
  assert.equal(Object.hasOwn((parseStudyTurnRequest({ subject: "math", mode: "chat", messages: [], teammate: mate },
    { subjects: ["math"], modes: ["chat"], phases: ["default"] }) as any).turn, "memoryTools"), false, "The parser no longer switches memory off for teammates");
  const chat = await turn({ subject: "general", mode: "chat" });
  const teacherTurn = await turn({ mode: "chat", teammate: teach });
  const classmateTurn = await turn({ mode: "chat", teammate: mate });
  assert.deepEqual(toolNames(chat), ["memory_search", "memory_add"]);
  assert.deepEqual(toolNames(teacherTurn), toolNames(chat), "One teacher, one memory");
  for (const request of [teacherTurn, classmateTurn]) assert.ok(request.max_tokens <= 2048, "The teammate output budget holds with tools");
  assert.match(teacherTurn.messages[0].content, /MEMORY WITH TOOL RULES/); assert.match(teacherTurn.messages[0].content, /MEMORY: you are the learner's one teacher/);
  assert.deepEqual(toolNames(classmateTurn), ["memory_search"]);
  assert.match(classmateTurn.messages[0].content, /MEMORY ONLY/); assert.doesNotMatch(classmateTurn.messages[0].content, /MEMORY WITH TOOL RULES/);
  assert.match(classmateTurn.messages[0].content, /you can only read it/);
  assert.deepEqual(toolNames(await turn({ mode: "chat", teammate: mate, memoryTools: false })), [], "memoryTools: false still switches them off");
});

test("solve, chat and explain answer as the learner's teacher; the persona is data and cannot ride a teammate turn", async () => {
  const solved = await turn({ mode: "solve", teacherProfile: teacher });
  assert.match(solved.messages[0].content, /TEACHER PERSONA/); assert.match(solved.messages[0].content, /"name":"Ms Lin"/);
  assert.doesNotMatch((await turn({ mode: "solve" })).messages[0].content, /TEACHER PERSONA/);
  const entry = { subjects: ["math"], modes: ["chat", "solve"], phases: ["default"] };
  for (const bad of [{ ...teacher, name: "" }, { ...teacher, extra: 1 }, { ...teacher, id: "mate-0000a001" }])
    assert.equal((parseStudyTurnRequest({ subject: "math", mode: "solve", messages: [], teacherProfile: bad }, entry) as any).reason, "invalid_teacher_profile");
  assert.equal((parseStudyTurnRequest({ subject: "math", mode: "chat", messages: [], teacherProfile: teacher, teammate: { version: 1, id: "teacher" } }, entry) as any).reason,
    "invalid_teacher_profile", "On the teammates page the persona travels in botProfile");
  assert.equal(teacherPersonaPrompt({ ...teacher, name: "" }), "");
});

test("prompts say who holds which memory, and the live strip shows a speaker recalling", () => {
  assert.doesNotMatch(teammatePrompt({ version: 1, id: "teacher" }), /MEMORY:/, "Without tools, no memory instructions");
  assert.match(teammatePrompt({ version: 1, id: "teacher" }, { memory: true }), /one teacher across the whole app/);
  assert.match(teammatePrompt({ version: 1, id: "mate-0000a001" }, { memory: true }), /memory_search looks up what the teacher has noted/);
  const round = { order: ["teacher", "mate-0000a001"], active: 0, previewing: false, pictures: true };
  assert.deepEqual(liveStates({ ...round, recalling: true }).map(item => item.state), ["recalling", "waiting"]);
  assert.deepEqual(liveStates({ ...round, recalling: true, previewing: true }).map(item => item.state), ["writing", "waiting"]);
});
