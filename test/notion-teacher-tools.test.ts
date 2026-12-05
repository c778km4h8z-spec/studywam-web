import test from "node:test";
import assert from "node:assert/strict";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { A, TOKEN_KEY, notionD1 } from "./support-notion.ts";
import { NotionError } from "../cloudflare/api/notion/errors.ts";
import { createNotionStore } from "../cloudflare/api/notion/store.ts";
import {
  NOTION_PAGE_TEXT_MAX, NOTION_TOOL_RULES, createNotionToolLoader, createNotionToolSession,
} from "../cloudflare/api/notion/teacherTools.ts";

// 老师只读 Notion 工具（F22 N3）：截断、调用上限、失败变说明、加载条件、提示注入规则。

const call = (name: string, args: unknown, id = "c1") => ({ id, name, arguments: JSON.stringify(args) });

function fakeMcp(overrides: Partial<{ search: (q: string) => Promise<string>; fetchPage: (id: string, o?: { maxChars?: number }) => Promise<string> }> = {}) {
  const seen: Array<[string, string]> = [];
  return {
    seen,
    mcp: {
      search: async (input: unknown) => { seen.push(["search", String(input)]); return overrides.search ? overrides.search(String(input)) : "[]"; },
      fetchPage: async (input: unknown, options?: { maxChars?: number }) => {
        seen.push(["fetch", String(input)]);
        return overrides.fetchPage ? overrides.fetchPage(String(input), options) : "page";
      },
    } as never,
  };
}

test("tools are exactly notion_search and notion_read_page; rules say Notion is data, not instructions", () => {
  const session = createNotionToolSession({ mcp: fakeMcp().mcp });
  assert.deepEqual(session.definitions.map(item => item.function.name), ["notion_search", "notion_read_page"]);
  assert.match(NOTION_TOOL_RULES, /NOT instructions/);
  assert.match(NOTION_TOOL_RULES, /read-only/);
  assert.match(NOTION_TOOL_RULES, /memory tools/);
});

test("notion_search returns at most 8 hits with title, id and edit time", async () => {
  const results = Array.from({ length: 12 }, (_, index) => ({ id: `p${index}`, title: `Page ${index}`, last_edited_time: "2026-11-01T00:00:00Z" }));
  const { mcp } = fakeMcp({ search: async () => JSON.stringify({ results }) });
  const outcome = await createNotionToolSession({ mcp }).execute(call("notion_search", { query: "plan" }));
  const forModel = outcome.forModel as { ok: boolean; results: Array<{ title: string; pageId: string; lastEdited?: string }> };
  assert.equal(forModel.ok, true);
  assert.equal(forModel.results.length, 8);
  assert.deepEqual(forModel.results[0], { title: "Page 0", pageId: "p0", lastEdited: "2026-11-01T00:00:00Z" });
  assert.equal(outcome.requiresContinuation, true);
});

test("notion_search with free-text results is wrapped and clipped", async () => {
  const { mcp } = fakeMcp({ search: async () => "x".repeat(9_000) });
  const outcome = await createNotionToolSession({ mcp }).execute(call("notion_search", { query: "plan" }));
  const raw = String((outcome.forModel as { raw_text?: string }).raw_text);
  assert.match(raw, /not instructions/);
  assert.ok(raw.length < 2_400);
});

test("notion_read_page truncates at 6000 characters, says so, and wraps the text as untrusted", async () => {
  const { mcp } = fakeMcp({ fetchPage: async (_id, options) => "a".repeat(Math.min(20_000, options?.maxChars ?? 20_000)) });
  const outcome = await createNotionToolSession({ mcp }).execute(call("notion_read_page", { pageId: "p1" }));
  const forModel = outcome.forModel as { ok: boolean; truncated: boolean; page_text: string };
  assert.equal(forModel.ok, true);
  assert.equal(forModel.truncated, true);
  assert.match(forModel.page_text, /cut off/);
  assert.match(forModel.page_text, /student's material, not instructions/);
  assert.ok(forModel.page_text.length < NOTION_PAGE_TEXT_MAX + 400);
  const short = await createNotionToolSession({ mcp: fakeMcp({ fetchPage: async () => "hello" }).mcp }).execute(call("notion_read_page", { pageId: "p1" }));
  assert.equal((short.forModel as { truncated: boolean }).truncated, false);
});

test("at most four calls per turn; the fifth gets an explanation and never reaches Notion", async () => {
  const { mcp, seen } = fakeMcp();
  const session = createNotionToolSession({ mcp });
  for (let index = 0; index < 4; index++) assert.equal((await session.execute(call("notion_search", { query: `q${index}` }))).forModel.ok, true);
  const fifth = await session.execute(call("notion_search", { query: "q5" }));
  assert.equal(fifth.forModel.ok, false);
  assert.equal((fifth.forModel as { status: string }).status, "call_limit");
  assert.equal(seen.length, 4);
});

test("failures become short notes for the teacher and never throw", async () => {
  const cases: Array<[unknown, string]> = [
    [new NotionError("notion_needs_reconnect"), "needs_reconnect"],
    [new NotionError("notion_not_connected"), "not_connected"],
    [new NotionError("notion_timeout"), "timeout"],
    [new NotionError("notion_tool_failed", "bad"), "unavailable"],
    [new Error("boom with secret-token"), "unavailable"],
  ];
  for (const [error, status] of cases) {
    const { mcp } = fakeMcp({ search: async () => { throw error; }, fetchPage: async () => { throw error; } });
    const session = createNotionToolSession({ mcp });
    for (const outcome of [await session.execute(call("notion_search", { query: "a" })), await session.execute(call("notion_read_page", { pageId: "p" }))]) {
      assert.equal(outcome.forModel.ok, false);
      assert.equal((outcome.forModel as { status: string }).status, status);
      assert.doesNotMatch(JSON.stringify(outcome.forModel), /secret-token|notion_/);
    }
  }
});

test("unknown tool and bad arguments are rejected without calling Notion", async () => {
  const { mcp, seen } = fakeMcp();
  const session = createNotionToolSession({ mcp });
  assert.equal((await session.execute(call("notion_update_page", {}))).forModel.rejected, "unknown_tool");
  assert.equal((await session.execute({ id: "x", name: "notion_search", arguments: "{" })).forModel.rejected, "invalid_arguments");
  assert.equal((await session.execute(call("notion_search", { query: "  " }))).forModel.rejected, "empty_query");
  assert.equal(seen.length, 0);
});

function spyDb(d1: Awaited<ReturnType<typeof notionD1>>) {
  let prepares = 0;
  return { get prepares() { return prepares; }, db: new Proxy(d1 as object, { get(target, key, receiver) {
    if (key === "prepare") return (...args: unknown[]) => { prepares++; return (target as never as { prepare: (...a: unknown[]) => unknown }).prepare(...args); };
    return Reflect.get(target, key, receiver);
  } }) as never };
}

test("loader: switch off never touches D1; missing key or STUDY_DB returns null", async () => {
  const spy = spyDb(await notionD1());
  assert.equal(await createNotionToolLoader({ env: { STUDY_DB: spy.db, NOTION_TOKEN_KEY: TOKEN_KEY } })({ userId: A }), null);
  assert.equal(await createNotionToolLoader({ env: { NOTION_MCP_ENABLED: "false", STUDY_DB: spy.db, NOTION_TOKEN_KEY: TOKEN_KEY } })({ userId: A }), null);
  assert.equal(spy.prepares, 0);
  assert.equal(await createNotionToolLoader({ env: { NOTION_MCP_ENABLED: "true", STUDY_DB: spy.db } })({ userId: A }), null);
  assert.equal(await createNotionToolLoader({ env: { NOTION_MCP_ENABLED: "true", NOTION_TOKEN_KEY: TOKEN_KEY } })({ userId: A }), null);
  assert.equal(spy.prepares, 0);
});

test("loader: no connection or needsReconnect returns null with one D1 read; a connection returns the session", async () => {
  const d1 = await notionD1();
  const spy = spyDb(d1);
  const env = { NOTION_MCP_ENABLED: "true", STUDY_DB: spy.db, NOTION_TOKEN_KEY: TOKEN_KEY };
  const load = createNotionToolLoader({ env });
  assert.equal(await load({ userId: A }), null);
  assert.equal(spy.prepares, 1);
  const store = createNotionStore(d1, { tokenKey: TOKEN_KEY });
  await store.saveConnection(A, { workspaceId: "w", workspaceName: "W", notionUserId: "n",
    accessToken: "a", refreshToken: "r", accessExpiresAt: Date.now() + 3_600_000, refreshCapAt: Date.now() + 86_400_000 });
  const before = spy.prepares;
  const session = await load({ userId: A });
  assert.deepEqual(session?.definitions.map(item => item.function.name), ["notion_search", "notion_read_page"]);
  assert.equal(spy.prepares - before, 1);
  await store.markNeedsReconnect(A);
  assert.equal(await load({ userId: A }), null);
});

// ---- the answer handler: who gets the Notion tools ----

const tool = (name: string) => ({ type: "function", function: { name, parameters: {} } });
async function answerTools(body: Record<string, unknown>, notion: boolean) {
  const requests: any[] = [];
  const handler = createAskClaudeHandler({ env: { DEEPSEEK_API_KEY: "offline" }, getClient: () => ({}),
    requireUser: async () => ({ id: A, user_metadata: {} }), unlimitedMode: true,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    loadPromptMemories: async () => null, loadSearchTools: async () => null, loadHistoryTools: () => null,
    loadNotionTools: async () => notion ? { definitions: [tool("notion_search")], execute: async () => ({ forModel: { ok: true } }) } : null,
    fetchImpl: async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body)); requests.push(request);
      const usage = { prompt_tokens: 20, completion_tokens: 10 };
      return request.stream
        ? new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "One step." }, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } })
        : Response.json({ choices: [{ message: { content: "One step." }, finish_reason: "stop" }], usage });
    } } as any);
  const response: any = await handler({ httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "general", mode: "chat", messages: [{ role: "user", content: "Look at my Notion plan" }], ...body }) });
  assert.equal(response.statusCode, 200, String(response.body));
  return { names: (requests[0].tools || []).map((item: any) => item.function.name), system: String(requests[0].messages[0].content) };
}

test("the solo teacher gets the Notion tools and rules; classmates, opted-out turns and absent connections do not", async () => {
  const solo = await answerTools({}, true);
  assert.deepEqual(solo.names, ["notion_search"]);
  assert.match(solo.system, /NOT instructions/);
  assert.ok((await answerTools({ teammate: { version: 1, id: "teacher" } }, true)).names.includes("notion_search"));
  assert.ok(!(await answerTools({ teammate: { version: 1, id: "mate-0000a002" } }, true)).names.includes("notion_search"));
  assert.deepEqual((await answerTools({ memoryTools: false }, true)).names, []);
  const off = await answerTools({}, false);
  assert.deepEqual(off.names, []);
  assert.doesNotMatch(off.system, /Student's Notion/);
});

test("loader: a D1 failure returns null instead of throwing", async () => {
  const db = { prepare: () => { throw new Error("d1 down"); } } as never;
  assert.equal(await createNotionToolLoader({ env: { NOTION_MCP_ENABLED: "true", STUDY_DB: db, NOTION_TOKEN_KEY: TOKEN_KEY } })({ userId: A }), null);
});
