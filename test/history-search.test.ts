import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createTestD1 } from "./support-d1.ts";
import { createHistoryToolLoader, createHistoryToolSession, deleteUserHistory, deleteConversationHistory, HISTORY_SEARCHES_PER_ANSWER, HISTORY_SQL,
  HISTORY_TEXT_LIMIT, historySearchEnabled, historyTerms, indexableConversation, indexableTeammatesDocument, indexConversation, indexRoomMessage, searchHistory } from "../cloudflare/api/history/index.ts";
import { createConversationHandler } from "../cloudflare/api/handlers/conversations.ts";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { contentHash, conversationOperationId, stableJson } from "../shared/conversationCloud.ts";

// 老师搜索历史对话（docs/TEACHER_HISTORY_PLAN.md H2）：索引写入、搜索、工具上限、开关、删号清理、两处接线。

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

async function db() {
  const d1 = createTestD1();
  d1.sqlite.exec(await readFile(new URL("../d1/0010_conversation_text_index.sql", import.meta.url), "utf8"));
  d1.sqlite.exec(await readFile(new URL("../d1/0010_conversation_text_index.sql", import.meta.url), "utf8")); // repeatable
  d1.sqlite.exec(await readFile(new URL("../d1/0011_conversation_text_index_folded.sql", import.meta.url), "utf8"));
  return d1;
}
const session = (id: string, updatedAt: string, texts: string[], extra: Record<string, unknown> = {}) => ({ session: {
  id, historyType: "chat", updatedAt, ...extra,
  messages: texts.map((text, i) => ({ id: `${id}-m${i}`, role: i % 2 ? "assistant" : "user", displayText: text })) } });

test("indexable conversation: titles, kinds, empty messages skipped, long text clipped", () => {
  const long = "长".repeat(HISTORY_TEXT_LIMIT + 50);
  const doc = indexableConversation(session("c1", "2026-10-01T00:00:00.000Z", ["  解方程 x+2=5  ", "", long], { historyType: "solve", problem: "解方程 x+2=5" }))!;
  assert.equal(doc.kind, "solve");
  assert.equal(doc.title, "解方程 x+2=5");
  assert.deepEqual(doc.messages.map((m) => m.id), ["c1-m0", "c1-m2"]);
  assert.equal(Array.from(doc.messages[1].text).length, HISTORY_TEXT_LIMIT);
  assert.equal(indexableConversation(session("c2", "bad date", ["Hi there"]))!.title, "Hi there");
  assert.equal(indexableConversation({}), null);
});

test("teammate helper indexes only segment text with a bounded title and normalized date", () => {
  const doc: any = { kind: "teammates-segment", messages: [
    { id: "u", role: "user", text: "  素数 ".repeat(50), at: "2026-10-20T08:00:00+08:00", images: 1 },
    { id: "a", role: "assistant", text: "  因数分解  ", at: "2026-10-20T09:00:00+08:00" },
    { id: "empty", role: "user", text: " ", at: "2026-10-20T10:00:00+08:00" },
  ], assets: [{ hash: "secret" }] };
  const result = indexableTeammatesDocument(doc)!;
  assert.equal(result.kind, "teammates");
  assert.equal(Array.from(result.title).length, 60);
  assert.equal(result.at, "2026-10-20T01:00:00.000Z");
  assert.deepEqual(result.messages.map(m => m.id), ["u", "a"]);
  assert.equal(result.messages[1].text, "因数分解");
  assert.equal(indexableTeammatesDocument({ kind: "teammates-head" } as any), null);
  assert.equal(indexableTeammatesDocument({ kind: "teammates-roster", roster: { private: "secret" } } as any), null);
});

test("search: keywords in Chinese and English, all terms must match, newest first, with the lines around a hit", async () => {
  const d1 = await db();
  await indexConversation(d1, A, "old", 1, indexableConversation(session("old", "2026-09-01T00:00:00.000Z",
    ["二次函数的顶点怎么求", "配方，写成 a(x-h)^2+k", "懂了"], { title: "二次函数" }))!);
  await indexConversation(d1, A, "new", 1, indexableConversation(session("new", "2026-10-10T00:00:00.000Z",
    ["Quadratic vertex again?", "Complete the square: a(x-h)^2+k", "thanks"], { title: "Vertex form" }))!);
  await indexConversation(d1, B, "bob", 1, indexableConversation(session("bob", "2026-10-15T00:00:00.000Z", ["顶点 vertex 二次函数"]))!);

  const vertex = await searchHistory(d1, A, "Vertex");
  assert.deepEqual(vertex.map((hit) => hit.title), ["Vertex form"]);
  assert.deepEqual(vertex[0].lines.map((line) => line.role), ["user", "assistant"]);
  assert.equal(vertex[0].date, "2026-10-10");
  assert.deepEqual((await searchHistory(d1, A, "二次函数 顶点")).map((hit) => hit.title), ["二次函数"]);
  assert.deepEqual((await searchHistory(d1, A, "a(x-h)^2+k")).map((hit) => hit.title), ["Vertex form", "二次函数"], "newest first");
  assert.deepEqual(await searchHistory(d1, A, "二次函数 thanks"), [], "every term must match one message");
  assert.deepEqual(await searchHistory(d1, A, "  ，。 "), []);
  assert.equal((await searchHistory(d1, B, "二次函数")).length, 1, "each account only sees its own");
  assert.deepEqual(historyTerms("A, b；C d e f"), ["a", "b", "c", "d"]);
});

test("search: non-ASCII letters match any case through text_folded (d1/0011); rows from before the column fall back to lower(text)", async () => {
  const d1 = await db();
  await indexConversation(d1, A, "greek", 1, indexableConversation(session("greek", "2026-10-05T00:00:00.000Z", ["求 Δ 的值", "判别式 Δx=b^2-4ac"], { title: "判别式" }))!);
  await indexConversation(d1, A, "lower", 1, indexableConversation(session("lower", "2026-10-04T00:00:00.000Z", ["角 θ 和 σ 的关系"], { title: "小写希腊" }))!);
  await indexConversation(d1, A, "accent", 1, indexableConversation(session("accent", "2026-10-03T00:00:00.000Z", ["ÉCOLE exercise"], { title: "Accent" }))!);
  await indexConversation(d1, A, "mixed", 1, indexableConversation(session("mixed", "2026-10-02T00:00:00.000Z", ["记号 Δδ 表示二阶差分"], { title: "混合" }))!);
  assert.deepEqual((await searchHistory(d1, A, "δ")).map((hit) => hit.title), ["判别式", "混合"], "lowercase query finds uppercase Δ");
  assert.deepEqual((await searchHistory(d1, A, "Θ")).map((hit) => hit.title), ["小写希腊"], "uppercase query finds lowercase θ");
  assert.deepEqual((await searchHistory(d1, A, "δX")).map((hit) => hit.title), ["判别式"], "mixed Greek + ASCII in one term");
  assert.deepEqual((await searchHistory(d1, A, "δδ")).map((hit) => hit.title), ["混合"], "Δδ found by δδ");
  assert.deepEqual((await searchHistory(d1, A, "ΔΔ")).map((hit) => hit.title), ["混合"]);
  assert.deepEqual((await searchHistory(d1, A, "école")).map((hit) => hit.title), ["Accent"], "é finds É");
  assert.deepEqual((await searchHistory(d1, A, "e\u0301cole")).map((hit) => hit.title), ["Accent"], "decomposed é is normalized");
  assert.deepEqual((await searchHistory(d1, A, "EXERCISE")).map((hit) => hit.title), ["Accent"], "ASCII still case-insensitive");
  assert.deepEqual(await searchHistory(d1, A, "λ"), []);
  // A row written by the code deployed before this change: no text_folded.
  d1.sqlite.prepare(`INSERT INTO conversation_text_index (user_id, conversation_id, revision, message_id, ordinal, role, kind, title, at, text)
    VALUES (?, 'legacy', 1, 'legacy-m0', 0, 'user', 'chat', 'Legacy', '2026-10-01T00:00:00.000Z', 'Old Vertex Δ note')`).run(A);
  assert.deepEqual((await searchHistory(d1, A, "vertex")).map((hit) => hit.title), ["Legacy"], "NULL text_folded falls back to lower(text) for ASCII");
  assert.deepEqual((await searchHistory(d1, A, "Δ")).map((hit) => hit.title), ["判别式", "混合"], "legacy rows fold ASCII only until their next sync");
  assert.equal(d1.sqlite.prepare("select text_folded from conversation_text_index where message_id = 'greek-m0'").get()!.text_folded, "求 δ 的值");
});

test("d1/0011 adds a nullable column; running it again changes nothing", async () => {
  const d1 = await db();
  const columns = d1.sqlite.prepare("pragma table_info(conversation_text_index)").all().map((row: any) => row.name);
  assert.deepEqual(columns.slice(-2), ["text", "text_folded"]);
  await assert.rejects(async () => d1.sqlite.exec(await readFile(new URL("../d1/0011_conversation_text_index_folded.sql", import.meta.url), "utf8")), /duplicate column name: text_folded/);
  assert.equal(d1.sqlite.prepare("pragma table_info(conversation_text_index)").all().length, columns.length);
});

test("index rewrites: a newer revision replaces the rows, an older one never overwrites it", async () => {
  const d1 = await db();
  await indexConversation(d1, A, "c", 2, indexableConversation(session("c", "2026-10-02T00:00:00.000Z", ["second version", "reply"]))!);
  await indexConversation(d1, A, "c", 1, indexableConversation(session("c", "2026-10-01T00:00:00.000Z", ["first version"]))!);
  assert.deepEqual((await searchHistory(d1, A, "version")).flatMap((hit) => hit.lines.map((line) => line.text)), ["second version", "reply"]);
  await indexConversation(d1, A, "c", 3, indexableConversation(session("c", "2026-10-03T00:00:00.000Z", ["third"]))!);
  assert.deepEqual(await searchHistory(d1, A, "second"), [], "messages gone from the new version leave the index");
  // A conversation of more than one insert batch.
  const many = Array.from({ length: 23 }, (_, i) => `step ${i} of the proof`);
  await indexConversation(d1, A, "long", 1, indexableConversation(session("long", "2026-10-04T00:00:00.000Z", many))!);
  assert.equal(Number(d1.sqlite.prepare("select count(*) n from conversation_text_index where conversation_id = 'long'").get()!.n), 23);
});

test("room messages append for current members without replacing rows or indexing pictures", async () => {
  const d1 = await db();
  const cast: any = { title: "Fractions room", members: [{ userId: A }, { userId: B }, { userId: A }] };
  const first: any = { seq: 1, id: "m1", at: "2026-10-20T10:00:00.000Z", kind: "human", text: "  a common denominator  " };
  await indexRoomMessage(d1, "r1", cast, first);
  await indexRoomMessage(d1, "r1", { ...cast, title: "Changed title", members: [{ userId: A }] }, { ...first, text: "overwritten", at: "2026-10-21T10:00:00.000Z" });
  await indexRoomMessage(d1, "r1", { ...cast, members: [{ userId: A }] }, { seq: 2, id: "m2", at: "2026-10-20T10:01:00.000Z", kind: "ai", text: "multiply both sides" } as any);
  await indexRoomMessage(d1, "r1", cast, { seq: 3, id: "m3", at: "2026-10-20T10:02:00.000Z", kind: "human", text: " ", images: [{ id: "picture" }] } as any);
  await indexConversation(d1, A, "elsewhere", 1, indexableConversation(session("elsewhere", "2026-10-01T00:00:00.000Z", ["keep me"]))!);
  const rows = d1.sqlite.prepare("select user_id, conversation_id, message_id, ordinal, role, kind, title, text from conversation_text_index order by user_id, conversation_id, ordinal").all() as any[];
  assert.deepEqual(rows.filter(row => row.conversation_id === "room:r1").map(row => [row.user_id, row.message_id, row.ordinal, row.role, row.kind, row.title, row.text]), [
    [A, "m1", 1, "user", "room", "Fractions room", "a common denominator"],
    [A, "m2", 2, "assistant", "room", "Fractions room", "multiply both sides"],
    [B, "m1", 1, "user", "room", "Fractions room", "a common denominator"],
  ]);
  assert.equal(rows.filter(row => row.conversation_id === "elsewhere").length, 1);
  assert.deepEqual((await searchHistory(d1, B, "multiply")).map(hit => hit.title), []);
  await indexRoomMessage(d1, "r1", cast, { seq: 4, id: "m4", at: "2026-10-20T10:03:00.000Z", kind: "human", text: "É 和 Δ" } as any);
  assert.deepEqual((await searchHistory(d1, A, "é δ")).map(hit => hit.title), ["Fractions room"]);
  assert.deepEqual((await searchHistory(d1, B, "e\u0301 δ")).map(hit => hit.title), ["Fractions room"]);
  assert.equal(d1.sqlite.prepare("select text_folded from conversation_text_index where user_id = ? and message_id = 'm4'").get(A)!.text_folded, "é 和 δ");
});

test("the tool: at most three searches per answer, bad arguments refused, results come from this learner only", async () => {
  const d1 = await db();
  await indexConversation(d1, A, "c", 1, indexableConversation(session("c", "2026-10-01T00:00:00.000Z", ["勾股定理的证明"]))!);
  const tool = createHistoryToolSession(d1, A);
  assert.deepEqual(tool.definitions.map((d) => d.function.name), ["history_search"]);
  const call = (args: string) => tool.execute({ id: "1", name: "history_search", arguments: args });
  assert.equal((await call(JSON.stringify({ query: "勾股定理" }))).forModel.ok, true);
  assert.deepEqual((await call("{oops")).forModel, { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual((await call(JSON.stringify({ query: " " }))).forModel, { ok: false, rejected: "empty_query" });
  assert.equal(HISTORY_SEARCHES_PER_ANSWER, 3);
  assert.deepEqual((await call(JSON.stringify({ query: "勾股" }))).forModel, { ok: false, rejected: "search_limit_reached" });
  assert.deepEqual((await tool.execute({ id: "2", name: "memory_add", arguments: "{}" })).forModel, { ok: false, rejected: "unknown_tool" });
  const other = createHistoryToolSession(d1, B);
  assert.deepEqual((await other.execute({ id: "3", name: "history_search", arguments: JSON.stringify({ query: "勾股定理" }) })).forModel, { ok: true, results: [] });
});

test("switch: off unless HISTORY_SEARCH_ENABLED is \"true\" and STUDY_DB is bound", async () => {
  const d1 = await db();
  assert.equal(historySearchEnabled({ HISTORY_SEARCH_ENABLED: "true", STUDY_DB: d1 }), true);
  assert.equal(historySearchEnabled({ HISTORY_SEARCH_ENABLED: "1", STUDY_DB: d1 }), false);
  assert.equal(historySearchEnabled({ HISTORY_SEARCH_ENABLED: "true" }), false);
  assert.equal(createHistoryToolLoader({ env: {} })({ userId: A }), null);
  assert.notEqual(createHistoryToolLoader({ env: { HISTORY_SEARCH_ENABLED: "true", STUDY_DB: d1 } })({ userId: A }), null);
});

test("account deletion and the banned purge remove every indexed message of the account", async () => {
  const d1 = await db();
  await indexConversation(d1, A, "c", 1, indexableConversation(session("c", "2026-10-01T00:00:00.000Z", ["mine"]))!);
  await indexConversation(d1, B, "c", 1, indexableConversation(session("c", "2026-10-01T00:00:00.000Z", ["theirs"]))!);
  await deleteUserHistory(d1, A);
  assert.deepEqual(d1.sqlite.prepare("select user_id from conversation_text_index").all().map((row: any) => row.user_id), [B]);
  // Before the index table is migrated (STUDY_DB already bound for memories), deletion must not be blocked.
  await deleteUserHistory(createTestD1(), A);
});

test("every history statement is scoped by user_id", () => {
  for (const [name, statement] of Object.entries(HISTORY_SQL)) {
    const text = typeof statement === "function" ? statement(2) : statement;
    assert.match(text, /user_id = \?1|SELECT \?1|VALUES \(\?1/, name);
    for (const from of text.matchAll(/FROM conversation_text_index\b([^)]*)/g)) assert.match(from[1], /user_id = \?1/, `${name}: ${from[0]}`);
  }
});

test("a confirmed conversation commit indexes its text when enabled; disabled or failing indexes never fail the sync", async () => {
  const objects = new Map<string, any>();
  const r2: any = {
    put: async (key: string, bytes: Uint8Array, metadata: any) => { objects.set(key, { bytes: new Uint8Array(bytes), ...metadata }); return { key }; },
    head: async (key: string) => { const obj = objects.get(key); return obj ? { size: obj.bytes.length, ...obj } : null; },
    get: async (key: string) => { const obj = objects.get(key); return obj ? { ...obj, body: new Blob([obj.bytes]).stream() } : null; },
  };
  const builder: any = { select: () => builder, eq: () => builder, maybeSingle: async () => ({ data: null, error: null }) };
  const client: any = { from: () => builder, rpc: async (_name: string, p: any) => ({ data: { ok: true, revision: p.p_expected_revision + 1, contentHash: p.p_content_hash }, error: null }) };
  const handler = createConversationHandler({ getClient: () => client, requireUser: async () => ({ id: A } as any), access: async () => ({ writable: true, images: false }) });
  const document = { schemaVersion: 1, imageMode: "text", assets: [], session: { id: "sync-1", historyType: "solve", subject: "math", problem: "因式分解 x^2-1",
    createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
    messages: [{ id: "u1", role: "user", displayText: "因式分解 x^2-1" }, { id: "a1", role: "assistant", displayText: "平方差：(x+1)(x-1)" }] } };
  const put = async (env: any) => {
    const hash = await contentHash(stableJson(document));
    const response = await handler(new Request("https://app.test/api/conversations", { method: "POST", body: JSON.stringify({
      action: "put", conversationId: "sync-1", expectedRevision: 0, operationId: await conversationOperationId("sync-1", 0, hash), document }) }), { R2_CONVERSATIONS: r2, ...env });
    return response.status;
  };
  const d1 = await db();
  assert.equal(await put({ STUDY_DB: d1 }), 200);
  assert.equal(Number(d1.sqlite.prepare("select count(*) n from conversation_text_index").get()!.n), 0, "switch off: nothing indexed");
  assert.equal(await put({ STUDY_DB: d1, HISTORY_SEARCH_ENABLED: "true" }), 200);
  assert.deepEqual((await searchHistory(d1, A, "平方差")).map((hit) => hit.title), ["因式分解 x^2-1"]);
  const broken = createTestD1(); // no table: the index write fails, the sync still succeeds
  assert.equal(await put({ STUDY_DB: broken, HISTORY_SEARCH_ENABLED: "true" }), 200);
});

// ---- the answer handler: who gets history_search ----

const owner = "33333333-3333-4333-8333-333333333333";
const tool = (name: string) => ({ type: "function", function: { name, parameters: {} } });
async function answerTools(metadata: Record<string, unknown>, body: Record<string, unknown>, history = true) {
  const requests: any[] = [];
  const handler = createAskClaudeHandler({ env: { DEEPSEEK_API_KEY: "offline" }, getClient: () => ({}),
    requireUser: async () => ({ id: owner, user_metadata: metadata }), unlimitedMode: true,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    loadPromptMemories: async () => ({ text: "M", contextText: "M", searchText: "M", toolRules: "W", markUsed() {},
      tools: { definitions: [tool("memory_search"), tool("memory_add")], execute: async () => ({ forModel: {} }) },
      searchTools: { definitions: [tool("memory_search")], execute: async () => ({ forModel: {} }) } }),
    loadSearchTools: async () => null,
    loadHistoryTools: () => history ? { definitions: [tool("history_search")], execute: async () => ({ forModel: { ok: true, results: [] } }) } : null,
    fetchImpl: async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body)); requests.push(request);
      const usage = { prompt_tokens: 20, completion_tokens: 10 };
      return request.stream
        ? new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "One step." }, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } })
        : Response.json({ choices: [{ message: { content: "One step." }, finish_reason: "stop" }], usage });
    } } as any);
  const response: any = await handler({ httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "general", mode: "chat", messages: [{ role: "user", content: "Like last time?" }], ...body }) });
  assert.equal(response.statusCode, 200, String(response.body));
  const request = requests[0];
  return { names: (request.tools || []).map((item: any) => item.function.name), system: String(request.messages[0].content) };
}

test("the teacher gets history_search in chat and on the teammates page; classmates, opted-out turns and memory-off accounts do not", async () => {
  const plain = await answerTools({}, {});
  assert.deepEqual(plain.names, ["memory_search", "memory_add", "history_search"]);
  assert.match(plain.system, /history_search/);
  assert.match(plain.system, /one continuous conversation/);
  assert.ok((await answerTools({}, { teammate: { version: 1, id: "teacher" } })).names.includes("history_search"));
  assert.ok(!(await answerTools({}, { teammate: { version: 1, id: "mate-0000a002" } })).names.includes("history_search"));
  assert.deepEqual((await answerTools({}, { memoryTools: false })).names, []);
  assert.deepEqual((await answerTools({ memory_settings: { reference: false, generate: true } }, {})).names, []);
  const off = await answerTools({}, {}, false);
  assert.deepEqual(off.names, ["memory_search", "memory_add"]);
  assert.doesNotMatch(off.system, /history_search/);
});


test("explicit single history deletion removes only that account/id from teacher search", async () => {
  const d1 = await db();
  const value = indexableConversation(session("deleted", "2026-10-01T00:00:00Z", ["unique deletion keyword"]))!;
  await indexConversation(d1, A, "deleted", 1, value);
  await indexConversation(d1, A, "kept", 1, value);
  await indexConversation(d1, B, "deleted", 1, value);
  await deleteConversationHistory(d1, A, "deleted");
  assert.equal((await searchHistory(d1, A, "deletion")).length, 1);
  assert.equal((await searchHistory(d1, B, "deletion")).length, 1);
  assert.equal(Number(d1.sqlite.prepare("select count(*) n from conversation_text_index where user_id=? and conversation_id=?").get(A, "deleted")!.n), 0);
});
