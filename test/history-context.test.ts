import test from "node:test";
import assert from "node:assert/strict";
import { messageTokens, planHistoryRequest, stateAfterSummary, summaryMessages, withoutOldImages, type ApiMessage, type HistorySummaryState } from "../src/ai/historyContext.ts";
import { HISTORY_SUMMARY_TRIGGER_TOKENS, PINNED_FIRST_MESSAGE_MAX_TOKENS, RECENT_HISTORY_TOKEN_BUDGET } from "../shared/historySummary.ts";
import { APP_NOTE_OPEN } from "../shared/appNote.ts";

const turnText = (round: number, role: string) => `${role} turn ${round}: ` + "word ".repeat(900);
const FIRST = "Problem: a ball is thrown at 20 m/s at 30 degrees from a 15 m cliff. Find the time of flight.";

function conversation(rounds: number): { messages: ApiMessage[]; ids: string[] } {
  const messages: ApiMessage[] = [{ role: "user", content: FIRST }, { role: "assistant", content: turnText(0, "assistant") }];
  for (let round = 1; round < rounds; round++) messages.push({ role: "user", content: turnText(round, "user") }, { role: "assistant", content: turnText(round, "assistant") });
  messages.push({ role: "user", content: "What were the conditions of the very first problem?" });
  return { messages, ids: messages.map((_, index) => `m${index}`) };
}
const tokens = (messages: ApiMessage[]) => messages.reduce((total, message) => total + messageTokens(message), 0);

test("100 轮长对话：每轮输入稳定在上限附近，不随轮数一直增长；最开始的题目原文一直在", () => {
  let state: HistorySummaryState | null = null;
  let summaries = 0;
  const sizes: number[] = [];
  for (let rounds = 1; rounds <= 100; rounds++) {
    const { messages, ids } = conversation(rounds);
    let plan = planHistoryRequest(messages, ids, state);
    if (plan.summarize) {
      summaries++;
      state = stateAfterSummary(ids, plan.summarize.to, `summary #${summaries}: the cliff problem, 20 m/s at 30 degrees, 15 m`);
      plan = planHistoryRequest(messages, ids, state);
      assert.equal(plan.summarize, null, "One summary per threshold, not every turn");
    }
    sizes.push(tokens(plan.request));
    assert.equal(plan.request[0].content, FIRST, "The first question is always sent word for word");
    assert.equal(plan.request.at(-1)!.content, messages.at(-1)!.content, "The current message is always sent");
  }
  const ceiling = PINNED_FIRST_MESSAGE_MAX_TOKENS + 1_500 + RECENT_HISTORY_TOKEN_BUDGET + HISTORY_SUMMARY_TRIGGER_TOKENS + 2_000;
  assert.ok(Math.max(...sizes) <= ceiling, `max ${Math.max(...sizes)} <= ${ceiling}`);
  assert.ok(sizes.at(-1)! < sizes[60] * 1.6 && sizes.at(-1)! <= ceiling, "Flat, not growing");
  assert.ok(summaries >= 3 && summaries <= 12, `summaries ${summaries}`);
});

test("摘要不变时，请求开头（题目 + 摘要）逐字不变，前缀缓存可以命中", () => {
  const first = conversation(60), second = conversation(61);
  const plan = planHistoryRequest(first.messages, first.ids, null);
  assert.ok(plan.summarize);
  const state = stateAfterSummary(first.ids, plan.summarize!.to, "summary text");
  const a = planHistoryRequest(first.messages, first.ids, state).request, b = planHistoryRequest(second.messages, second.ids, state).request;
  assert.deepEqual(a.slice(0, 3), b.slice(0, 3));
  assert.match(String(a[1].content), new RegExp(APP_NOTE_OPEN), "The summary is an app note, not the student's words");
});

test("摘要覆盖的消息变了（删改过）就不用旧摘要，回到原文", () => {
  const { messages, ids } = conversation(60);
  const plan = planHistoryRequest(messages, ids, null);
  const state = stateAfterSummary(ids, plan.summarize!.to, "summary text");
  const edited = [...ids]; edited[state.coveredCount - 1] = "other";
  const replanned = planHistoryRequest(messages, edited, state);
  assert.equal(replanned.request.some(message => String(message.content).includes("summary text")), false);
  assert.ok(replanned.summarize, "Asks for a fresh summary instead");
});

test("短对话不摘要、不变；旧图片只保留最近两条，第一题的图片保留", () => {
  const image = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "x" } };
  const messages: ApiMessage[] = [
    { role: "user", content: [image, { type: "text", text: "Q" }] }, { role: "assistant", content: "a" },
    { role: "user", content: [image] }, { role: "assistant", content: "b" },
    { role: "user", content: [image] }, { role: "assistant", content: "c" },
    { role: "user", content: [image, { type: "text", text: "now" }] },
  ];
  const plan = planHistoryRequest(messages, messages.map((_, i) => `m${i}`), null);
  assert.equal(plan.summarize, null);
  const images = plan.request.map(message => Array.isArray(message.content) ? (message.content as { type: string }[]).filter(block => block.type === "image").length : 0);
  assert.deepEqual(images, [1, 0, 0, 0, 1, 0, 1]);
  assert.match(JSON.stringify(plan.request[2].content), /not attached again/);
  assert.deepEqual(withoutOldImages([{ role: "user", content: "text" }]), [{ role: "user", content: "text" }]);
});

test("送去摘要的内容：图片变成占位文字，超过总长时只摘要放得下的部分，其余仍按原文", () => {
  const { items, consumed } = summaryMessages([
    { role: "user", content: [{ type: "image" }, { type: "text", text: "see picture" }] },
    { role: "assistant", content: "x".repeat(59_000) }, { role: "user", content: "y".repeat(59_000) },
    { role: "assistant", content: "z".repeat(59_000) }, { role: "user", content: "w".repeat(59_000) },
    { role: "assistant", content: "v".repeat(59_000) }, { role: "user", content: "last" },
  ], "");
  assert.match(items[0].text, /image placeholder/);
  assert.equal(consumed, 5);
  assert.equal(items.length, 5);
});
