import test from "node:test";
import assert from "node:assert/strict";
import { A, RESOURCE_URL, TOKEN_KEY, fakeNotion, notionD1, tokenBody } from "./support-notion.ts";
import { NOTION_TOOLS, openNotionMcp, type NotionToolCaller } from "../cloudflare/api/notion/client.ts";
import { clearNotionMetadataCache, createNotionOAuth } from "../cloudflare/api/notion/oauth.ts";
import { createNotionStore } from "../cloudflare/api/notion/store.ts";

// Notion MCP 客户端包装（F22 N1）：白名单工具、15 秒超时、401 刷新一次重试。

const HOUR = 3_600_000;

async function setup(fake = fakeNotion({ tokenResponses: [tokenBody(), tokenBody({ access_token: "access-2", refresh_token: "refresh-2" })] })) {
  clearNotionMetadataCache();
  const d1 = await notionD1();
  let clock = 1_000_000;
  const store = createNotionStore(d1, { tokenKey: TOKEN_KEY, now: () => clock });
  const oauth = createNotionOAuth({ store, fetch: fake.fetch, now: () => clock, resourceMetadataUrl: RESOURCE_URL, sleep: async () => undefined });
  const state = new URL(await oauth.beginAuthorization(A, { origin: "https://app.test" })).searchParams.get("state")!;
  assert.equal((await oauth.completeAuthorization({ state, code: "c" })).ok, true);
  return { store, oauth, fake, tick: (ms: number) => { clock += ms; } };
}

test("only the four whitelisted tools exist and arguments pass through", async () => {
  const { oauth } = await setup();
  const seen: Array<[string, string, Record<string, unknown>]> = [];
  const callTool: NotionToolCaller = async (token, tool, args) => { seen.push([token, tool, args]); return { text: `result of ${tool}`, isError: false }; };
  const notion = openNotionMcp({ oauth, callTool }, A);
  assert.deepEqual(Object.keys(notion).sort(), ["createPage", "fetchPage", "search", "updatePage"]);
  assert.equal(await notion.search("fractions"), "result of notion-search");
  await notion.search({ query: "plans", query_type: "internal" });
  await notion.fetchPage("page-1");
  await notion.createPage({ pages: [{ properties: { title: "T" }, content: "body" }] });
  await notion.updatePage({ page_id: "page-1", command: "replace_content", new_str: "x" });
  assert.deepEqual(seen.map(([, tool]) => tool), [NOTION_TOOLS.search, NOTION_TOOLS.search, NOTION_TOOLS.fetchPage, NOTION_TOOLS.createPage, NOTION_TOOLS.updatePage]);
  assert.deepEqual(NOTION_TOOLS, { search: "notion-search", fetchPage: "notion-fetch", createPage: "notion-create-pages", updatePage: "notion-update-page" });
  assert.deepEqual(seen[0], ["access-1", "notion-search", { query: "fractions" }]);
  assert.deepEqual(seen[1][2], { query: "plans", query_type: "internal" });
  assert.deepEqual(seen[2][2], { id: "page-1" });
  assert.deepEqual(seen[4][2], { page_id: "page-1", command: "replace_content", new_str: "x" });
});

test("the result is cut to the caller's length limit and tool errors become NotionError", async () => {
  const { oauth } = await setup();
  const notion = openNotionMcp({ oauth, callTool: async (_t, tool) => (tool === NOTION_TOOLS.search ? { text: "x".repeat(50), isError: false } : { text: "secret detail", isError: true }) }, A);
  assert.equal((await notion.search("q", { maxChars: 10 })).length, 10);
  assert.equal((await notion.search("q")).length, 50);
  await assert.rejects(notion.fetchPage("p"), (error: any) => error.code === "notion_tool_failed");
});

test("a 401 refreshes the token once and retries once", async () => {
  const { oauth, fake } = await setup();
  const tokens: string[] = [];
  const callTool: NotionToolCaller = async (token) => {
    tokens.push(token);
    if (token === "access-1") throw Object.assign(new Error("HTTP 401"), { code: 401 });
    return { text: "ok", isError: false };
  };
  assert.equal(await openNotionMcp({ oauth, callTool }, A).search("q"), "ok");
  assert.deepEqual(tokens, ["access-1", "access-2"]);
  assert.equal(fake.tokenCalls().length, 2);
});

test("a second 401 means the authorization is no longer good and is not retried again", async () => {
  const { oauth } = await setup();
  let attempts = 0;
  const callTool: NotionToolCaller = async () => { attempts += 1; throw Object.assign(new Error("Unauthorized"), { code: 401 }); };
  await assert.rejects(openNotionMcp({ oauth, callTool }, A).search("q"), (error: any) => error.code === "notion_needs_reconnect");
  assert.equal(attempts, 2);
});

test("an expired token is refreshed before the call", async () => {
  const { oauth, tick } = await setup();
  tick(9 * HOUR);
  const tokens: string[] = [];
  await openNotionMcp({ oauth, callTool: async (token) => { tokens.push(token); return { text: "", isError: false }; } }, A).search("q");
  assert.deepEqual(tokens, ["access-2"]);
});

test("a call that does not finish within the timeout fails with notion_timeout", async () => {
  const { oauth } = await setup();
  const callTool: NotionToolCaller = (_t, _n, _a, signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
  await assert.rejects(openNotionMcp({ oauth, callTool, timeoutMs: 20 }, A).search("q"), (error: any) => error.code === "notion_timeout");
  const ignoresSignal: NotionToolCaller = () => new Promise(() => undefined);
  await assert.rejects(openNotionMcp({ oauth, callTool: ignoresSignal, timeoutMs: 20 }, A).search("q"), (error: any) => error.code === "notion_timeout");
});

test("an unconnected account cannot call any tool", async () => {
  const { oauth } = await setup();
  let called = false;
  const notion = openNotionMcp({ oauth, callTool: async () => { called = true; return { text: "", isError: false }; } }, "33333333-3333-4333-8333-333333333333");
  await assert.rejects(notion.search("q"), (error: any) => error.code === "notion_not_connected");
  assert.equal(called, false);
});

test("the real SDK transport sends the Bearer token to the Notion MCP endpoint and reads the tool text", async () => {
  const { oauth } = await setup();
  const requests: Array<{ method: string; auth: string | null; rpc?: any }> = [];
  const mcpFetch: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    assert.equal(url, "https://mcp.notion.com/mcp");
    const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
    const method = (input instanceof Request ? input.method : init?.method) ?? "GET";
    const raw = input instanceof Request ? await input.text() : String(init?.body ?? "");
    const rpc = raw ? JSON.parse(raw) : undefined;
    requests.push({ method, auth: headers.get("authorization"), rpc });
    if (method !== "POST") return new Response(null, { status: 405 });
    const reply = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (rpc.method === "initialize") return reply({ protocolVersion: rpc.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake-notion", version: "1" } });
    if (rpc.method === "tools/call") return reply({ content: [{ type: "text", text: `found ${rpc.params.arguments.query}` }, { type: "image", data: "", mimeType: "image/png" }, { type: "text", text: "second" }] });
    return new Response(null, { status: 202 });
  };
  const notion = openNotionMcp({ oauth, fetch: mcpFetch }, A);
  assert.equal(await notion.search("fractions"), "found fractions\nsecond");
  const call = requests.find(item => item.rpc?.method === "tools/call")!;
  assert.deepEqual([call.auth, call.rpc.params.name, call.rpc.params.arguments], ["Bearer access-1", "notion-search", { query: "fractions" }]);
  assert.ok(requests.filter(item => item.method === "POST").every(item => item.auth === "Bearer access-1"));
});
