import assert from "node:assert/strict";
import test from "node:test";
import { notionClientEnabled } from "../shared/runtimeFlags.ts";
import { containsCjk } from "../shared/i18n.ts";
import {
  NotionApiError, applyNotionImport, fetchNotionStatus, parseApply, parseConnect, parseExport, parsePreview, parseSearch, parseStatus,
  previewNotionImport, safeHttpsUrl, searchNotionPages,
} from "../src/notion/notionApi.ts";
import {
  allCandidateIds, consumeNotionParam, isNativeApp, notionReturnTo, selectedCandidates, skipDetail, toggleCandidate, togglePage,
} from "../src/notion/notionLogic.ts";
import { notionCopy } from "../src/copy/notion.ts";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const recorder = (status: number, body: unknown) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: unknown, init: RequestInit) => { calls.push({ url: String(url), init }); return json(status, body); }) as typeof fetch;
  return { calls, options: { ownerId: "A", isCurrent: () => true, accessToken: "tok", fetchImpl } };
};

const memory = { id: "m1", type: "memory", kind: "preference", subject: null, content: "喜欢先画图" };
const exam = { id: "e1", type: "exam", title: "期中", subject: "math", examDate: "2026-12-01", scope: "第三章" };
const task = { id: "t1", type: "task", title: "做卷子", subject: null, dueDate: "2026-11-20" };

test("前端开关只认明确的 true", () => {
  assert.equal(notionClientEnabled({}), false);
  assert.equal(notionClientEnabled({ VITE_NOTION_MCP_ENABLED: "1" }), false);
  assert.equal(notionClientEnabled({ VITE_NOTION_MCP_ENABLED: "false" }), false);
  assert.equal(notionClientEnabled({ VITE_NOTION_MCP_ENABLED: "true" }), true);
});

test("MyPage 只在开关打开时渲染卡片，卡片不在开关外挂载", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/account/MyPage.tsx", import.meta.url), "utf8");
  assert.match(source, /\{NOTION_MCP_ENABLED && <NotionConnectionCard \/>\}/);
  assert.equal((source.match(/<NotionConnectionCard/g) || []).length, 1);
});

test("parseStatus：未连接、已连接、需要重连、坏响应", () => {
  assert.deepEqual(parseStatus({ ok: true, enabled: true, connected: false }), { enabled: true, connected: false });
  assert.deepEqual(parseStatus({ ok: true, enabled: true, connected: true, workspaceName: "Mine", exportPageUrl: "https://www.notion.so/abc" }),
    { enabled: true, connected: true, workspaceName: "Mine", exportPageUrl: "https://www.notion.so/abc" });
  const reconnect = parseStatus({ ok: true, enabled: true, connected: true, needsReconnect: true });
  assert.equal(reconnect.needsReconnect, true);
  assert.equal(reconnect.connected, false);
  assert.equal(parseStatus({ ok: true, enabled: true, connected: true, exportPageUrl: "javascript:alert(1)" }).exportPageUrl, undefined);
  assert.throws(() => parseStatus({ ok: false }), NotionApiError);
  assert.throws(() => parseStatus(null), NotionApiError);
});

test("链接只接受 https", () => {
  assert.equal(safeHttpsUrl("https://www.notion.so/x"), "https://www.notion.so/x");
  assert.equal(safeHttpsUrl("http://www.notion.so/x"), "");
  assert.equal(safeHttpsUrl("javascript:alert(1)"), "");
  assert.equal(safeHttpsUrl(undefined), "");
  assert.deepEqual(parseConnect({ ok: true, url: "https://mcp.notion.com/authorize?x=1" }), { url: "https://mcp.notion.com/authorize?x=1" });
  assert.throws(() => parseConnect({ ok: true, url: "data:text/html,x" }), NotionApiError);
  assert.deepEqual(parseExport({ ok: true, pageUrl: "https://www.notion.so/p" }), { pageUrl: "https://www.notion.so/p" });
  assert.throws(() => parseExport({ ok: true }), NotionApiError);
});

test("parseSearch：去重、丢弃坏条目、保留空标题", () => {
  const hits = parseSearch({ ok: true, results: [{ id: "a", title: " A " , lastEdited: "2026-10-01T00:00:00Z" }, { id: "a", title: "dup" }, { title: "no id" }, 7, { id: "b", title: "" }] });
  assert.deepEqual(hits, [{ id: "a", title: "A", lastEdited: "2026-10-01T00:00:00Z" }, { id: "b", title: "" }]);
  assert.deepEqual(parseSearch({ ok: true, results: [] }), []);
  assert.throws(() => parseSearch({ ok: true }), NotionApiError);
});

test("parsePreview：三类候选、truncated、features；坏候选整份拒绝", () => {
  const preview = parsePreview({ ok: true, candidates: [memory, exam, task], skipped: { duplicate: 2 }, truncated: true, previewToken: "tkn", features: { memories: true, plan: false } });
  assert.equal(preview.candidates.length, 3);
  assert.equal(preview.truncated, true);
  assert.equal(preview.featuresOff, true);
  assert.equal(preview.skipped.duplicate, 2);
  assert.equal(preview.skipped.personal, 0);
  assert.equal(preview.previewToken, "tkn");
  assert.equal(parsePreview({ ok: true, candidates: [], previewToken: "t" }).truncated, false);
  assert.throws(() => parsePreview({ ok: true, candidates: [memory, { id: "x", type: "bogus" }], previewToken: "t" }), NotionApiError);
  assert.throws(() => parsePreview({ ok: true, candidates: [memory, memory], previewToken: "t" }), NotionApiError);
  assert.throws(() => parsePreview({ ok: true, candidates: [memory] }), NotionApiError);
});

test("parseApply：计数与跳过合计，缺字段按 0", () => {
  const result = parseApply({ ok: true, imported: { memories: 2, exams: 1 }, skipped: { duplicate: 1, overLimit: 2 }, skippedTotal: 99 });
  assert.deepEqual(result.imported, { memories: 2, exams: 1, tasks: 0 });
  assert.equal(result.skippedTotal, 3);
  assert.throws(() => parseApply({ ok: true }), NotionApiError);
  assert.equal(parseApply({ ok: true, imported: { memories: -4 } }).imported.memories, 0);
});

test("请求：路径、方法、请求体与登录头", async () => {
  const status = recorder(200, { ok: true, enabled: true, connected: true, workspaceName: "W" });
  assert.equal((await fetchNotionStatus(status.options)).workspaceName, "W");
  assert.equal(status.calls[0].url, "/api/notion/status");
  assert.equal(status.calls[0].init.method, "GET");
  assert.equal(status.calls[0].init.body, undefined);
  assert.match(JSON.stringify([...new Headers(status.calls[0].init.headers as HeadersInit)]), /Bearer tok/);

  const search = recorder(200, { ok: true, results: [{ id: "a", title: "A" }] });
  await searchNotionPages("期中", search.options);
  assert.equal(search.calls[0].url, "/api/notion/import/search");
  assert.deepEqual(JSON.parse(String(search.calls[0].init.body)), { query: "期中" });

  const pv = recorder(200, { ok: true, candidates: [memory], previewToken: "t" });
  await previewNotionImport(["a", "b"], pv.options);
  assert.deepEqual(JSON.parse(String(pv.calls[0].init.body)), { pageIds: ["a", "b"] });

  const apply = recorder(200, { ok: true, imported: { memories: 1, exams: 0, tasks: 0 }, skipped: {} });
  await applyNotionImport("t", [memory as never], apply.options);
  assert.deepEqual(JSON.parse(String(apply.calls[0].init.body)), { previewToken: "t", items: [memory] });
});

test("请求：服务端错误带回提示文案和 reason；非 JSON 给通用提示", async () => {
  const failing = recorder(409, { ok: false, error: "请重新连接", reason: "notion_needs_reconnect" });
  await assert.rejects(searchNotionPages("x", failing.options), (error: NotionApiError) => {
    assert.equal(error.message, "请重新连接");
    assert.equal(error.status, 409);
    assert.equal(error.reason, "notion_needs_reconnect");
    return true;
  });
  const html = { ownerId: "A", isCurrent: () => true, accessToken: "tok", fetchImpl: (async () => new Response("<html>", { status: 502 })) as typeof fetch };
  await assert.rejects(fetchNotionStatus(html), (error: NotionApiError) => error.message === notionCopy.actionFailed);
});

test("?notion= 参数：读出提示并清理，保留其余参数", () => {
  assert.deepEqual(consumeNotionParam("?notion=connected"), { notice: "connected", cleanSearch: "" });
  assert.deepEqual(consumeNotionParam("?notion=error&tab=a"), { notice: "error", cleanSearch: "?tab=a" });
  assert.deepEqual(consumeNotionParam("?notion=weird"), { notice: null, cleanSearch: "" });
  assert.deepEqual(consumeNotionParam(""), { notice: null, cleanSearch: "" });
  assert.deepEqual(consumeNotionParam("?tab=a"), { notice: null, cleanSearch: "?tab=a" });
  assert.equal(notionReturnTo("/me", "?notion=connected"), "/me");
  assert.equal(notionReturnTo("/me", "?x=1"), "/me?x=1");
});

test("原生 App 判断", () => {
  assert.equal(isNativeApp(undefined), false);
  assert.equal(isNativeApp({}), false);
  assert.equal(isNativeApp({ Capacitor: { isNativePlatform: () => false } }), false);
  assert.equal(isNativeApp({ Capacitor: { isNativePlatform: () => true } }), true);
  assert.equal(isNativeApp({ Capacitor: { isNativePlatform: () => { throw new Error("x"); } } }), false);
});

test("页面勾选最多 5 页，已选的可以取消", () => {
  let picked: string[] = [];
  for (const id of ["a", "b", "c", "d", "e", "f"]) picked = togglePage(picked, id);
  assert.deepEqual(picked, ["a", "b", "c", "d", "e"]);
  assert.deepEqual(togglePage(picked, "c"), ["a", "b", "d", "e"]);
  assert.deepEqual(togglePage(["a"], "b", 1), ["a"]);
});

test("候选默认全选，取消后只回传被勾选的原样条目", () => {
  const candidates = [memory, exam, task] as never[];
  let chosen = allCandidateIds(candidates);
  assert.deepEqual(chosen, ["m1", "e1", "t1"]);
  chosen = toggleCandidate(chosen, "e1");
  assert.deepEqual(selectedCandidates(candidates, chosen), [memory, task]);
  assert.deepEqual(selectedCandidates(candidates, []), []);
  assert.deepEqual(selectedCandidates(candidates, toggleCandidate(chosen, "e1")), [memory, exam, task]);
});

test("文案：结果计数处理单复数，跳过明细只列非零项，英文无中文", () => {
  const detail = skipDetail({ duplicate: 1, notLearning: 0, overLimit: 3, personal: 0, disabled: 0 });
  assert.ok(detail.includes("1") && detail.includes("3"));
  assert.ok(!detail.includes("0 "));
  assert.equal(skipDetail({ duplicate: 0, notLearning: 0, overLimit: 0, personal: 0, disabled: 0 }), "");
  assert.ok(notionCopy.import.done(1, 2, 0).length > 0);
});

test("英文文案：单复数与无中文", async () => {
  const { registeredCopies } = await import("../shared/i18n.ts");
  const pair = registeredCopies().get("notion") as { zh: any; en: any };
  const en = pair.en;
  assert.equal(en.import.done(1, 1, 1), "Imported 1 memory, 1 exam and 1 task.");
  assert.equal(en.import.done(2, 3, 0), "Imported 2 memories, 3 exams and 0 tasks.");
  assert.equal(en.import.apply(1), "Import 1 item");
  assert.equal(en.import.apply(2), "Import 2 items");
  assert.equal(en.import.skipped(1, "x"), "1 other item was skipped: x.");
  assert.equal(en.import.skipped(2, "x"), "2 other items were skipped: x.");
  assert.match(pair.zh.import.done(1, 2, 3), /1 条记忆、2 个考试、3 个任务/);
  const walk = (value: unknown): void => {
    if (typeof value === "string") assert.equal(containsCjk(value), false, value);
    else if (typeof value === "function") assert.equal(containsCjk(String((value as (...a: unknown[]) => unknown)(...Array(3).fill("x")))), false);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  walk(en);
});
