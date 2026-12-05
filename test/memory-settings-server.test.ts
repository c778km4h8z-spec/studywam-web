import test from "node:test";
import assert from "node:assert/strict";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";

const owner = "22222222-2222-4222-8222-222222222222";
const tool = (name: string) => ({ type: "function", function: { name, parameters: {} } });
const toolNames = (request: any) => (request.tools || []).map((item: any) => item.function.name);
const token = (sub: string) => `h.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.s`;

/** One study turn for an account with the given user_metadata; returns the provider request and what the memory loader saw. */
async function turn(metadata: Record<string, unknown>, body: Record<string, unknown>, options: { prefetch?: boolean } = {}) {
  const requests: any[] = [], loads: unknown[] = [], used: string[] = [];
  const handler = createAskClaudeHandler({ env: { DEEPSEEK_API_KEY: "offline" }, getClient: () => ({}),
    requireUser: async () => ({ id: owner, user_metadata: metadata }), unlimitedMode: true,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    loadPromptMemories: async (input: unknown) => { loads.push(input); return { text: "MEMORY WITH TOOL RULES", contextText: "MEMORY ONLY", searchText: "MEMORY SEARCH TEXT", toolRules: "WRITE RULES", markUsed() { used.push("used"); },
      tools: { definitions: [tool("memory_search"), tool("memory_add")], execute: async () => ({ forModel: {} }) },
      searchTools: { definitions: [tool("memory_search")], execute: async () => ({ forModel: {} }) } }; },
    loadSearchTools: async () => null,
    fetchImpl: async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body)); requests.push(request);
      const usage = { prompt_tokens: 20, completion_tokens: 10 };
      return request.stream
        ? new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "One step." }, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } })
        : Response.json({ choices: [{ message: { content: "One step." }, finish_reason: "stop" }], usage });
    } } as any);
  const headers = options.prefetch ? { authorization: `Bearer ${token(owner)}` } : {};
  const response: any = await handler({ httpMethod: "POST", headers, body: JSON.stringify({ subject: "general", mode: "chat", messages: [{ role: "user", content: "Check x+2=5" }], ...body }) });
  assert.equal(response.statusCode, 200, String(response.body));
  return { request: requests[0], loads, used };
}
const userText = (request: any) => JSON.stringify(request.messages.filter((message: any) => message.role !== "system"));
const system = (request: any) => String(request.messages[0].content);

test("没有设置的账号：行为和以前完全一样（老师有读写工具和写入规则）", async () => {
  for (const metadata of [{}, { memory_settings: { reference: true, generate: true } }, { memory_settings: "garbage" }]) {
    const { request } = await turn(metadata, {});
    assert.deepEqual(toolNames(request), ["memory_search", "memory_add"]);
    assert.match(system(request), /WRITE RULES/); assert.match(system(request), /MEMORY ONLY|MEMORY SEARCH TEXT/);
  }
});

test("参考记忆关闭：没有注入、没有任何记忆工具，老师、队友、预取都一样", async () => {
  const off = { memory_settings: { reference: false, generate: true } };
  for (const body of [{}, { mode: "chat", teammate: { version: 1, id: "teacher" } }, { mode: "chat", teammate: { version: 1, id: "mate-0000a002" } }]) {
    for (const prefetch of [false, true]) {
      const { request, used } = await turn(off, body, { prefetch });
      assert.deepEqual(toolNames(request), [], JSON.stringify([body, prefetch]));
      assert.doesNotMatch(system(request), /MEMORY ONLY|MEMORY WITH TOOL RULES|MEMORY SEARCH TEXT|WRITE RULES/);
      assert.deepEqual(used, [], "没有读记忆，也就没有「最近使用」的写入");
    }
  }
  const { loads } = await turn(off, {});
  assert.deepEqual(loads, [], "这一轮不读取记忆");
});

test("预取不绕过设置：开关打开时预取仍然采用，关闭时丢弃", async () => {
  const on = await turn({}, {}, { prefetch: true });
  assert.deepEqual(toolNames(on.request), ["memory_search", "memory_add"]);
  const off = await turn({ memory_settings: { reference: false, generate: false } }, {}, { prefetch: true });
  assert.deepEqual(toolNames(off.request), []);
  assert.doesNotMatch(system(off.request), /MEMORY/);
});

test("记下新内容关闭：老师只有只读搜索，记忆正文不带写入规则", async () => {
  const quiet = { memory_settings: { reference: true, generate: false } };
  for (const body of [{}, { subject: "general" }, { mode: "chat", teammate: { version: 1, id: "teacher" } }]) {
    const { request, used } = await turn(quiet, body);
    assert.deepEqual(toolNames(request), ["memory_search"], JSON.stringify(body));
    assert.doesNotMatch(system(request), /WRITE RULES|MEMORY WITH TOOL RULES/);
    assert.match(system(request), /MEMORY SEARCH TEXT/);
    assert.deepEqual(used, ["used"], "仍然参考记忆");
  }
  const teacherChat = system((await turn(quiet, { mode: "chat", teammate: { version: 1, id: "teacher" } })).request);
  assert.match(teacherChat, /can only read it/); assert.doesNotMatch(teacherChat, /note lasting facts/);
  assert.match(system((await turn(quiet, { mode: "chat", teammate: { version: 1, id: "mate-0000a002" } })).request), /never include "remember"/);
  assert.doesNotMatch(system((await turn({}, { mode: "chat", teammate: { version: 1, id: "mate-0000a002" } })).request), /never include "remember"/);
});

test("队友回合：参考记忆关闭时请求里的 ownState.memory 被去掉，level、learner、focus 保留", async () => {
  const input = JSON.stringify({ ownState: { focus: "geometry", level: "knows angles", learner: "careful", memory: ["PRIVATE IMPRESSION"] }, teacherMemory: ["OLD TEACHER NOTE"], question: "Check x+2=5" });
  const body = { mode: "chat", teammate: { version: 1, id: "mate-0000a002" }, messages: [{ role: "user", content: input }] };
  const withMemory = userText((await turn({}, body)).request);
  assert.match(withMemory, /PRIVATE IMPRESSION/); assert.match(withMemory, /OLD TEACHER NOTE/);
  const stripped = userText((await turn({ memory_settings: { reference: false, generate: true } }, body)).request);
  assert.doesNotMatch(stripped, /PRIVATE IMPRESSION|OLD TEACHER NOTE/);
  for (const kept of ["geometry", "knows angles", "careful", "Check x+2=5"]) assert.match(stripped, new RegExp(kept.replace(/[+]/g, "\\+")));
  // 只关闭「记下新内容」时，参考仍开着：印象照常带上。
  assert.match(userText((await turn({ memory_settings: { reference: true, generate: false } }, body)).request), /PRIVATE IMPRESSION/);
});
