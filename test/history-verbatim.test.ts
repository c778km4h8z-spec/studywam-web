import test from "node:test";
import assert from "node:assert/strict";
import { HISTORY_VERBATIM_MESSAGE_TOKENS, HISTORY_VERBATIM_TOKEN_BUDGET, selectHistoryVerbatim } from "../shared/historyVerbatim.ts";
import { HISTORY_SUMMARY_MESSAGE_MAX_CHARS } from "../shared/historySummary.ts";
import { estimateTextTokens } from "../shared/textTokenEstimate.ts";
import { messageTokens, planHistoryRequest, stateAfterSummary, summaryMessages, type ApiMessage } from "../src/ai/historyContext.ts";
import { historyRequestMessages } from "../src/ai/historyRequest.ts";
import { archiveInput } from "../src/teammates/discussionArchive.ts";
import { emptyClassroom, teammateInput, TEAMMATE_LIMITS, type TeammateMessage } from "../shared/teammates.ts";

const idsOf = (messages: readonly ApiMessage[]) => messages.map((_, index) => `m${index}`);
const totalTokens = (messages: readonly ApiMessage[]) => messages.reduce((total, message) => total + messageTokens(message), 0);

test("原话按完整消息新近优先，输出时间有序，公式、代码、条件和表情不截断", () => {
  const entries = [
    { index: 1, text: "旧条件".repeat(300) },
    { index: 2, text: "不采用换元法，只给提示：$x \\ne 0$，保留条件😀\n```tex\n\\frac{1}{x}\n```" },
    { index: 3, text: "更正：$a=3$，上一条的2不对。" },
  ];
  const budget = entries.slice(1).reduce((sum, entry) => sum + estimateTextTokens(JSON.stringify(entry)), 0);
  const selected = selectHistoryVerbatim(entries, budget);
  assert.deepEqual(selected.kept, entries.slice(1));
  assert.equal(selected.omitted, 1);
  assert.ok(budget <= HISTORY_VERBATIM_TOKEN_BUDGET);
  assert.deepEqual(selectHistoryVerbatim([], 0), { kept: [], omitted: 0 });
});

test("超过单条预算的最新学生长条件整条跳过，还能装较旧的完整消息", () => {
  const entries = [{ index: 1, text: "仍需证明充分性。" }, { index: 2, text: `$$${"长条件".repeat(HISTORY_VERBATIM_MESSAGE_TOKENS)}$$` }];
  const result = selectHistoryVerbatim(entries);
  assert.deepEqual(result.kept, [entries[0]]);
  assert.equal(result.omitted, 1);
  assert.equal(selectHistoryVerbatim(entries, 0).kept.length, 0);
});

test("真实历史规划：第一题、被压缩学生原话、最近对话各一次，旧图不重传", () => {
  const image = { type: "image", source: { data: "private-picture" } };
  const condition = "更正：题目条件是 $x>0$；拒绝数值法，证明还没做完。";
  const messages: ApiMessage[] = [
    { role: "user", content: "第一题：证明充要条件" },
    { role: "assistant", content: "试用数值法。" },
    { role: "user", content: [image, { type: "text", text: condition }] },
    { role: "assistant", content: "已讲必要性，充分性待做。" },
    { role: "user", content: "接着讲充分性" },
    { role: "assistant", content: "先构造辅助函数。" },
    { role: "user", content: [image, { type: "text", text: "现在解释这个构造" }] },
  ];
  const ids = idsOf(messages);
  const plan = planHistoryRequest(messages, ids, stateAfterSummary(ids, 4, "旧摘要"));
  assert.equal(plan.request[0], messages[0]);
  assert.deepEqual(plan.request.slice(-3), messages.slice(4));
  assert.equal(plan.request.filter(message => message.content === condition).length, 1);
  assert.equal(JSON.stringify(plan.request).split("private-picture").length - 1, 1);
  assert.equal(plan.request.filter(message => message.content === messages[0].content).length, 1);
  assert.equal(plan.request.filter(message => message.content === "接着讲充分性").length, 1);
});

test("总预算包含头部、摘要、原话与说明；极长当前问题在请求前明确失败", () => {
  const messages: ApiMessage[] = [
    { role: "user", content: "首题" },
    ...Array.from({ length: 12 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: `旧轮${index}：${"条件".repeat(180)}` })),
    { role: "assistant", content: "最近分析".repeat(50) },
    { role: "user", content: "当前问题" },
  ];
  const ids = idsOf(messages), state = stateAfterSummary(ids, 13, "摘要：条件已纠正，充分性仍待证明。");
  for (const budget of [300, 800, 1600, 3000]) {
    const { request } = planHistoryRequest(messages, ids, state, budget);
    assert.ok(totalTokens(request) <= budget, `${totalTokens(request)} <= ${budget}`);
    assert.equal(request[0], messages[0]);
    assert.equal(request.at(-1), messages.at(-1));
  }
  const tight = planHistoryRequest(messages, ids, state, 300).request;
  assert.deepEqual(tight.slice(-2), messages.slice(-2), "Optional older originals cannot evict recent turns");
  assert.throws(() => planHistoryRequest([{ role: "user", content: "长".repeat(101) }], ["m0"], null, 100), /conversation_context_large/);
});

test("超过摘要单条上限不硬截公式，覆盖游标停在前一条", () => {
  const huge = `$$${"条件".repeat(HISTORY_SUMMARY_MESSAGE_MAX_CHARS)}$$`;
  assert.deepEqual(summaryMessages([{ role: "assistant", content: "已完成必要性。" }, { role: "user", content: huge }], ""), {
    items: [{ role: "assistant", text: "已完成必要性。" }], consumed: 1,
  });
  const messages: TeammateMessage[] = [{ id: "m1", role: "user", text: huge, at: "2026-10-30T00:00:00Z" }];
  assert.deepEqual(archiveInput(messages, "", id => id), { items: [], consumed: 0 });
});

test("historyRequest 真正接线：摘要一次，成功后及缓存重用时保留原话，失败回退可回答", async () => {
  const storage = new Map<string, string>();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const originalFetch = globalThis.fetch;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } });
  try {
    const messages: ApiMessage[] = [{ role: "user", content: "首题" }, ...Array.from({ length: 70 }, (_, index) => ({
      role: index % 2 ? "assistant" : "user", content: `完整原话${index}：${"word ".repeat(900)}`,
    })), { role: "user", content: "现在继续" }];
    const ids = idsOf(messages);
    const initial = planHistoryRequest(messages, ids, null);
    const covered = initial.summarize!.to;
    const lastArchivedStudent = messages.slice(1, covered).reverse().find(message => message.role === "user")!;
    let calls = 0;
    globalThis.fetch = async () => { calls++; return Response.json({ ok: true, summary: "已给必要性；拒绝数值法；充分性未完成。" }); };
    const args = { messages, ids, ownerId: "learner", sessionId: "room", mode: "solve" as const, auth: { accessToken: "test" } };
    const success = await historyRequestMessages(args);
    assert.equal(calls, 1);
    assert.ok(success.some(message => message.content === lastArchivedStudent.content));
    assert.deepEqual(await historyRequestMessages(args), success);
    assert.equal(calls, 1, "Reusing the summary does not add a model call");
    globalThis.fetch = async () => { calls++; return Response.json({ ok: false }, { status: 503 }); };
    const fallback = await historyRequestMessages({ ...args, sessionId: "failed-room" });
    assert.deepEqual(fallback, initial.request);
    assert.equal(fallback.at(-1)!.content, "现在继续");
    assert.equal(calls, 2, "Failure makes no additional summary attempts");
  } finally {
    globalThis.fetch = originalFetch;
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("群聊原话来自当前房间、只选学生且不重复第一题/最近消息，不泄漏私聊提问", () => {
  const at = "2026-10-30T00:00:00Z";
  const messages: TeammateMessage[] = [
    { id: "m0", role: "user", text: "第一题", at },
    { id: "m1", role: "user", text: "仅本群条件 $x>0$", at },
    { id: "m2", role: "user", from: "teacher", text: "私聊参与者的提问不当成学生原话", at },
    { id: "m3", role: "assistant", speaker: "teacher", text: "老师的旧分析", at },
    { id: "m4", role: "user", text: "当前追问", at },
  ];
  const room = { ...emptyClassroom(), messages };
  const archive = { text: "归档", covered: 4, untilId: "m3" };
  const parsed = JSON.parse(teammateInput("第一题", [], room, "当前追问", undefined, "teacher", { archive }));
  assert.deepEqual(parsed.archivedStudentVerbatim.messages, [{ index: 1, text: messages[1].text }]);
  assert.equal(parsed.discussion[0].text, "当前追问");
  assert.equal(JSON.stringify(parsed).includes(messages[2].text), false);
  assert.ok(JSON.stringify(parsed).length <= TEAMMATE_LIMITS.context);
  assert.equal(JSON.parse(teammateInput("第一题", [], room, "当前追问", undefined, "teacher", { archive: { ...archive, untilId: "other-room-id" } })).archivedStudentVerbatim, undefined);
});

test("群聊接近总字符预算时先省旧原话，最近对话不为原话让位", () => {
  const at = "2026-10-30T00:00:00Z";
  const messages: TeammateMessage[] = [
    { id: "m0", role: "user", text: "old-a" + "x".repeat(1900), at },
    { id: "m1", role: "user", text: "old-b" + "y".repeat(1900), at },
    { id: "m2", role: "assistant", speaker: "teacher", text: "已说明必要性，充分性待做。", at },
    { id: "m3", role: "user", text: "当前条件 $x>0$，继续", at },
  ];
  const room = { ...emptyClassroom(), messages };
  const archive = { text: "历史摘要", covered: 2, untilId: "m1" };
  const parsed = JSON.parse(teammateInput("问题", [], room, "继续", undefined, "teacher", { archive, groupNotes: "x".repeat(497_000) }));
  assert.ok(JSON.stringify(parsed).length <= TEAMMATE_LIMITS.context);
  assert.ok(parsed.archivedStudentVerbatim.messages.length < 2);
  assert.deepEqual(parsed.discussion.map((message: { text: string }) => message.text), messages.slice(2).map(message => message.text));
});
